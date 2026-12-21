# Perspective: memory

How the languages in [languages/](../languages/) manage memory, compared section by section along the outline every `memory.md` page follows. There are forty-two language folders and this page integrates all of them: the original thirteen (TypeScript + effect, Lean 4, Rattle, Bend 2, Vine, Blood, Unison, Ship, Zig, Scala 3, Python, C#/F#, Wing), Batch A (Rust, Swift, Hylo, Vale, Koka, OxCaml, ATS, Move, SPARK, Effekt), Batch B (Idris 2, Agda, Rocq, F*, Dafny, Cedar, TLA+/Quint, P, Haskell, Racket) and Batch C (Ur/Web, Links, PureScript, Elixir, Julia, Terra, Nix, CUE, Flix). The batches were integrated one after another, so many sections add a "Batch A", "Batch B" or "Batch C" paragraph or table to what came before; "Changed with …" marks a conclusion that a later language moved. This page goes deeper than, and supersedes, the short summary in [runtime.md §2](./runtime.md#2-memory-models). Techniques are explained once in the primer [memory-concepts.md](../memory-concepts.md) and only linked from here; most of the primer's reference languages (Rust, Koka, Vale, Hylo, Swift, OxCaml, ATS, Idris 2, Linear Haskell) now have their own pages, and the primer is still the only source for Austral, Cyclone, Mojo, Clean and Granule. The primer has since been corrected from the "Corrections" sections of all forty-two folders ([§9.3](#93-each-pages-corrections-to-other-pages-consolidated)). **Nothing here is a decision**: options and trade-offs are laid out, not chosen.

What this page is read against ([design.md](../design.md)):

| Source | What it asks of memory |
| --- | --- |
| [§1.1](../design.md#11-javascripts-value-model) | Immutable values, no observable identity, one canonical form per value |
| [§1.6](../design.md#16-additional-requirements-from-the-design-discussion) items 4, 5, 7–10 | Typed JSX, typed dataframes with slicing, effects and Layers in the runtime, LLVM native **and** JS, total runtime reflection, closure serialization |
| [§5.1](../design.md#51-three-kinds-of-runtime-thing) | Three kinds: `data` (canonical), `code` (body hash + captures), `cap` (never serialized, linear) |
| [§8](../design.md#8-stages) | Three stages (comptime / deploy / runtime); a shipped closure is `(body hash, captures)` |
| [§12](../design.md#12-memory-model) | Memory model open; floated: Perceus RC + optional Ship-style modes |
| [OQ 1](../design.md#open-question-1-interaction-nets), [OQ 11](../design.md#open-question-11-continuations), [OQ 21](../design.md#open-question-21-linearity), [OQ 22](../design.md#open-question-22-purely-functional) | Nets; one-shot vs multi-shot continuations; which values are linear; purely functional or imperative over values |

**Labels.** Snippets keep the label their language page gave them: **(real)** = copied or lightly abridged from a cited source; **(sketch)** = written by the page author, never compiled. Blood (Anomaly's language) uses its own labels: **Real** (published by Anomaly, including standard-library source extracted from the released toolchain), **Verified** (observed by the page author in a released artifact, e.g. a string in the compiler binary), **Claimed**, **Inferred** (with a confidence: high, medium, low), **Sketch**, **Unknown**. **(analysis)** marks reasoning that is this page's own, not a claim from an input. "Blood" on this page always means Anomaly's language ([§9](#9-contradictions-and-gaps-noticed-while-reducing) explains why). Batch A pages add their own status labels, kept wherever their snippets or claims are quoted: Hylo marks features **Implemented** (current compiler `hylo-new` v0.0.11), **Implemented (old)** (the retired compiler), **Specified** (tour, spec or papers only) or **Planned**; Vale marks **Implemented**, **Prototype** or **Design only**; OxCaml tags **[OCaml 5]** (upstream) or **[OxCaml · Stable / Beta / Alpha]** (the compiler's own maturity, Alpha meaning experimental); Swift's quoted compiler messages are "templates" (the diagnostic table strings with placeholders filled by hand). No Batch A compiler was run for its page. Batch B pages use only **(real)** and **(sketch)**, plus "unverified" on individual claims (P's page was written without installing P; Racket's Rosetta sketches were not run; one Haskell error text is "from memory of GHC's format"). Batch B splits in two: five languages with real memory stories (Idris 2, F*, Dafny, Haskell, Racket) and five that run on a host or have no heap at all (Agda and Rocq compile to GC'd hosts; Cedar, TLA+/Quint and P are policy, specification and modelling languages), which get table rows rather than sections. Batch C pages also use only **(real)** and **(sketch)** with "unverified" on single claims; none of their snippets were compiled or run (Terra, Nix and CUE say so explicitly). Batch C splits the same way: five languages with a memory story of their own (Ur/Web's request heaps, Elixir's process heaps, Julia's inline layout under a GC, Terra's manual memory under a collected meta-language, Flix's regions over the JVM) and four whose values live on a host's collector (Links, PureScript, CUE, and the Nix *evaluator*), which get table rows. Nix's *store* is the exception inside the exception: it is memory management applied to deployments and gets its own section ([§3.22](#322-memory-across-stages-and-deployments)).

---

## 1. At a glance

| Language | Mechanism | Decided at | GC? | RC? | What the programmer writes | What can still go wrong at run time | Evidence quality |
| --- | --- | --- | --- | --- | --- | --- | --- |
| [TypeScript + effect](../languages/typescript-effect/memory.md) | Engine's tracing GC (V8 generational; JSC non-moving); effect `Scope`/Layers release *resources* only | Run time | Yes | No (library: `RcRef`, Layer observer counts) | Nothing for memory; `using`, `Scope`, `acquireRelease` for resources | Leaks through reachability, OOM (128 MB per Worker isolate), use-after-dispose, detached-buffer `TypeError`, stack overflow | Vendor numbers (v8.dev, WebKit); no measurement of effect's overhead found |
| [Lean 4](../languages/lean4/memory.md) | Compiler-inserted RC + `reset`/`reuse` in place when count = 1 | Insertion: compile time. Uniqueness: run time, per update | None, no cycle collector | Yes; non-atomic until an object is marked thread-shared | Nothing required; optional `@&`, `Array.markLinear` | Silent O(n) copies, `IO.Ref` cycles leak, stack overflow, OOM abort | 2019 paper, measured on the old compiler; release-note claims |
| [Rattle](../languages/rattle/memory.md) | Ownership + borrows (Rust-style), **linear by default**; borrow checker untrusted, re-checked by a proved checker | Compile time (generic layouts at run time) | No | Only library `Rc`/`Arc` | Lifetimes, `&`/`&mut`, `#[derive(Drop)]`, contracts, separation-logic proofs for raw pointers | Stack overflow (unprovable), `type_overflow`/`table_overflow` aborts, leaks (`Rc` cycles, statics), OOM unless banned; unproved builds can corrupt memory | No memory benchmarks; proofs are the evidence |
| [Bend 2](../languages/bend2/memory.md) | Affine values; a `match` frees what it opens; RC only for "hot" `Data` types (share inference) | Compile time (kinds, share + borrow inference); counts at run time | No on native; host GC on JS | Yes, hot types only, atomic, 24-bit cap | `+x`, `-x`, plain `x`, `~f`, `@unsafe` | OOM fatal, count past 2^24−1, stack overflow, leaked handles, share-inference bugs that corrupted memory | Self-reported, one M4 Max; paper AI-written from notes |
| [Vine](../languages/vine/memory.md) | Interaction nets on the IVM: erasers free, duplicators copy lazily | Fork/drop placement: compile time. Freeing: run time, per rewrite | No | No | Flexibility marks `T T? T+ T*`, `fn*`, `&`, `~` | Vicious circle (deadlock + leak, detected after the run), OOM (fixed heap), `unsafe` misuse, strict divergent work | Deterministic interaction counts (high); speed figure old, hardware unstated |
| [Blood](../languages/blood/memory.md) (Anomaly) | Owned values with read-borrow / `mut` / `move` parameters; views returnable only with a named lender (`-> view T from { p }`); implicit drops; `linear` must-consume; checked lexical arenas (`provide { std.mem.Arena }`) | Compile time, re-checked by a second ownership verifier on the compiler's IR (Verified) | No (Claimed; no collector found, Verified by absence) | Narrow (Real/Verified): atomic counts on compiler-made cells (recursive enums, `fn` environments) and on the linear `std.sync.Shared<T>` handle; none on `str`/`Vec`/`buf` | `mut`/`move` at signature and call site, `view T`, `from { p }`, `.clone()`, `@derive(Copy)`, `linear`, `defer`/`errdefer`, `provide { std.mem.Arena }`, `share`/`release` | Bounds/overflow/budget traps; `use_after_free`/`double_free` traps in library handles and allocator checks; stack overflow; leaks (arena growth, ids, FFI); OOM | Compiler source private, but a prebuilt Blood 0.0.4 compiler and full std source are public (statically inspected, not run); census of ~1,439 public `.blood` files; vendor RSS claims; one authors' timing |
| [Unison](../languages/unison/memory.md) | GHC RTS tracing GC (copying, generational; `-xn` non-moving old gen), same heap for interpreter and JIT | Run time | Yes | No | Nothing; `Ref {IO}` / `Ref {Scope s}` gate mutation | OOM, pauses, lost sharing after deserialization, UB after `freeze!`, FFI use-after-free, cleanup skipped when a continuation is dropped; no stack overflow | Team microbenchmarks, one machine |
| [Ship](../languages/ship/memory.md) | Tracing GC per domain + OxCaml-style modes (locality, linearity, uniqueness) | Reclamation: run time. Stack placement, in-place reuse, escape: compile time | Yes | No | Optional `@ local`, `@ unique`, `@ once`, `mode 'm`; mostly inferred; `Std.Share.share` | Pauses (undocumented), OOM, stack overflow outside `TailLoop`/`#tail`, leaks through live refs | Allocation tests in heap words (high for that input); no GC numbers |
| [Zig](../languages/zig/memory.md) | Manual: explicit `Allocator` values, `defer`/`errdefer` | Entirely in source; compiler inserts nothing | No | No | Allocator argument, `try` on every allocation, `defer`, pointer kinds | Leaks, use-after-free, double free, dangling stack pointers, data races, stack overflow; some caught only in debug | Author benchmarks, single workloads |
| [Scala 3](../languages/scala3/memory.md) | Host tracing GC (JVM collectors, JS GC, WasmGC, Scala Native Immix/Commix/Boehm/none) + opt-in capture/separation checking | Run time; capture checks compile time (opt-in, experimental) | Yes (unless `GC.none`) | No | Nothing; or `T^`, `A ->{c} B`, `consume`, `update def`, `fresh` | Retention leaks, `OutOfMemoryError`, `StackOverflowError`, pauses, closed-resource exceptions, races (memory-safe on JVM), UB through Native `Ptr` | JDK docs/JEP goals; Renaissance via summary |
| [Python](../languages/python/memory.md) | RC on every object + tracing cycle collector; immortal objects; biased RC in the free-threaded build | Run time | Only for cycles | Yes | Nothing; `with`, `weakref`, `__slots__` | Cycle/cache/traceback leaks, `BufferError`, read-only `ValueError`, aliasing through views, use-after-free in C extensions | Official pyperformance geomeans |
| [C# / F#](../languages/csharp/memory.md) | Generational compacting tracing GC + compile-time ref-safety for `ref`, `ref struct`, `Span<T>` | Heap: run time. Stack-only lifetimes: compile time. Some stack allocation: JIT time | Yes | No | Optional `struct`, `ref`/`in`/`out`, `ref struct`, `scoped`, `using` | Pauses, retention leaks, OOM, uncatchable stack overflow, silent use-after-return of pooled buffers, torn structs, races | Vendor docs; no pause bound documented |
| [Wing](../languages/wing/memory.md) | V8 GC in both phases (Node); the preflight→inflight boundary is a **copy** | Run time | Yes | No | `var` / `Mut*` types, `inflight` | Leaks through warm-instance module state, OOM (Lambda default 1024 MB), stack overflow, pauses; `extern` JS can mutate "immutable" values | None published |

Batch A, the languages the primer used as references for ownership, value semantics, generational references, Perceus, modes and linear proofs:

| Language | Mechanism | Decided at | GC? | RC? | What the programmer writes | What can still go wrong at run time | Evidence quality |
| --- | --- | --- | --- | --- | --- | --- | --- |
| [Rust](../languages/rust/memory.md) | Ownership + borrow checker; library `Rc`/`Arc` and run-time borrow flags (`RefCell`) | Frees and borrows: compile time. Counts, flags, locks: run time | No | Only where written (`Rc` non-atomic, `Arc` atomic) | Lifetimes (mostly elided), `&`/`&mut`/owned at every parameter, `move` on closures | Leaks (`Rc` cycles, safe `mem::forget`), `RefCell` panics, deadlocks, OOM abort, stack overflow; anything in `unsafe` | Language design (zero run-time cost); Polonius compile-time numbers; Android vulnerability statistics |
| [Swift](../languages/swift/memory.md) | ARC (atomic counts) + value types with copy-on-write + law of exclusivity + opt-in `~Copyable` / `~Escapable` | Count insertion/removal, local exclusivity, moves, escapes, data races: compile time. Frees, uniqueness tests, class/global exclusivity: run time | No | Yes, atomic on every native object; side table once a `weak` exists | Usually nothing; `weak`/`unowned`, `inout`, `borrowing`/`consuming`, `~Copyable`, `sending` | Cycle leaks, `unowned` trap, dynamic exclusivity trap, silent O(n) CoW copies, deinit earlier than the closing brace | PACT 2018 (32% of time in RC, pre-OSSA); vendor claims |
| [Hylo](../languages/hylo/memory.md) | Mutable value semantics: no storable references; four parameter conventions; projections; destruction at last use | Compile time (definite (de)initialization, exclusivity by abstract interpretation over the IR) | No | None in the language or the current library (no CoW) | A convention per parameter (`let` default), `&` at each mutation, explicit `.copy()` | Traps (bounds, overflow), OOM, stack overflow; UB only through `Pointer`/FFI. Data-race freedom is a design claim (concurrency Specified) | No benchmark of Hylo programs; MVS evidence measured in Swift by the same authors |
| [Vale](../languages/vale/memory.md) | Single ownership frees; every non-owning reference is a **generational reference** checked on dereference; `pure` region borrowing (Prototype) | Freeing: compile time. Safety of non-owning access: run time unless elided | No | Only shared immutables over 32 bytes (non-atomic) | `&`, `&&` (weak), `weakable`, `imm`, `linear`, optional `pure`/`r'` | Halt on a dangling reference ("Tried dereferencing dangling reference! Exiting!"); a missed stale access with probability about 2^-32 (default 32-bit mode); no destructors on panic | Self-reported, Vale modes against each other, one program. Vale is archived; successor Valen (prototype) checks references at compile time by **group borrowing** |
| [Koka](../languages/koka/memory.md) | **Perceus**: precise compiler-inserted RC with drop specialisation and in-place reuse of unique cells | Where counts change and which cells may be reused: compile time. Uniqueness: run time, one compare | No, no cycle collector | Yes; 0 = unique; non-atomic until thread-shared (negative counts), sticky on overflow | Nothing; optional `^` borrow, `fip`/`fbip`/`tail` checks (warnings) | Silent spine copies when shared, `ref` cycle leaks, sticky counts, stack overflow on non-tail recursion, fatal error on a finalized resumption | Authors' allocation-heavy benchmarks (within 10% of C++ `std::map`); proofs of the scheme on paper |
| [OxCaml](../languages/oxcaml/memory.md) | OCaml 5 tracing GC **[OCaml 5]** + modes (locality, uniqueness, linearity, contention, portability, yielding…) + unboxed layouts + `[@zero_alloc]` **[OxCaml · Stable]** | Heap reclamation: run time. Locals, escapes, races, uniqueness: compile time | Yes, always | No | None required; `@ local`, `stack_`, `exclave_`, `@ unique`, `@ once`, `@ portable`, layouts; interfaces must state modes | GC pauses (minor GCs stop every domain), OOM, unresumed continuations leaking fibers, `Continuation_already_resumed`, `Obj.magic` | ICFP 2024 Table 1 (one program); papers' proofs of the calculi |
| [ATS](../languages/ats/memory.md) | Linear types + linear proofs of ownership (**views** such as `int @ l`), erased; manual `malloc`/`free` underneath; optional Boehm GC for non-linear values | Compile time for linear code; nothing at run time | Not built in (Boehm opt-in) | No (library `refcnt` over casts) | Sorts (`t@ype` vs `vt@ype`), `!T` / `!T >> U` per argument, proof arguments left of `\|`, `@`/`~`/`fold@` | Leaks of non-linear values without GC; anything behind `$UNSAFE`, `praxi` or C; stack overflow; exceptions (`longjmp`) skipping frames that hold linear values (unverified) | Arduino programs within 50 bytes of C; no GC'd-vs-linear comparison |
| [Move](../languages/move/memory.md) | **No heap in the language**: values are trees in frames, the operand stack and chain storage; second-class references; abilities (`copy`, `drop`, `store`, `key`) as the substructural system | Compile time, again on bytecode at publish time | No ("Move cannot utilize GC", because of gas metering) | Not in the language (the Rust VMs use `Rc<RefCell>` internally) | Abilities on every struct, `&`/`&mut`, `move`/`copy` | Aborts (rolled back), out of gas, storage never reclaimed (Sui orphans); verifier or VM bugs | Bytecode borrow analysis speed; no memory measurements |
| [SPARK](../languages/spark/memory.md) | Stack-first (runtime-sized arrays on the stack, results on a **secondary stack**); heap through access types with Rust-style move / borrow / observe; **leak freedom proved** | Ownership: compile time. Leaks, null, use after free: proof | No | No (SPARKlib `Auto_Reclaimed` is a library RC) | The kind of access type (named, anonymous, `constant`), `Unchecked_Deallocation`, `Needs_Reclamation` annotations | `Storage_Error` on stack/secondary-stack/heap exhaustion (not analysed); leaks only outside verified code, via access-to-constant allocations, or in RC cycles | Proof is the evidence; no memory benchmarks |
| [Effekt](../languages/effekt/memory.md) | Per backend: host GC on JS and Chez; on LLVM, precise non-atomic RC plus reference-counted **segmented stacks with stable prompts** | Count changes: compile time (LLVM codegen). Uniqueness of stacks and byte arrays: run time. Scope safety of capabilities and regions: compile time (capture sets) | JS/Chez yes; LLVM no | LLVM only; no reuse analysis | Nothing for memory; capture sets and regions are about scope | LLVM: `ref` cycle leaks, OOM (deep recursion grows heap stacks), "Continuation invoked itself" panic; use after close is `EBADF` | ICFP 2025 abstract; raw max-RSS plots |

Batch B, the provers, specification languages and language-oriented languages. Five have short memory stories (marked †): they run on a host's memory manager or have no heap at all.

| Language | Mechanism | Decided at | GC? | RC? | What the programmer writes | What can still go wrong at run time | Evidence quality |
| --- | --- | --- | --- | --- | --- | --- | --- |
| [Idris 2](../languages/idris2/memory.md) | Per backend: host tracing GC (Chez default, Racket, Gambit, JS); experimental **RefC**: compiler-inserted RC with eager drops and same-constructor reuse when the count is 1. Quantities erased before code generation on every backend | Erasure (quantity 0): compile time. Freeing: run time. RefC reuse: run time (`refCounter == 1`) at sites the compiler chose | Chez/JS yes; RefC no, and no cycle collector | RefC only: 16-bit, non-atomic, saturating ("immortal" at 65535) | Quantities `0`/`1` on binders (for erasure and protocols, not memory); `onCollect` finalizers | Chez: stop-the-world pauses. RefC: `IORef` cycles and saturated counts leak, no threads (`fork` exits). Erased value read at run time (#3367); `believe_me` "segfaults or worse" | Docs and changelog; no measurement of RefC after v0.8.0 |
| [Agda](../languages/agda/memory.md) † | Host tracing GC: GHC's (MAlonzo, agda2hs) or the JS engine's. Agda's own contribution is erasure (`@0`, irrelevance, `Prop`, forcing, erasable types) | Erasure: compile time. Everything else: the host, at run time | Yes (host) | No | `@0`/`@ω`, `.`; `primForce`/`--ghc-strict` for strictness | GHC space leaks from laziness, pauses, stack overflow (JS backend has no tail calls), O(n²) lists on JS | Manual examples, no numbers |
| [Rocq](../languages/rocq/memory.md) † | Gallina: none (terms have no location). Extracted OCaml: OCaml's GC. CertiRocq: a generational copying GC in C whose spec is a **hypothesis** of the compiler theorem. In proofs: Iris, RustBelt, VST, CompCert's memory model | Run time (GC); ownership in proofs at proof time | Yes (extracted, CertiRocq) | No | Nothing; `Extract Inductive` mappings (unchecked) | GC pauses, OOM (CertiRocq's theorem allows "runs out of memory"), unary `nat` as a million heap cells, unsound `Extract` mappings | GC spec found "too weak" by its clients (2025–2026) |
| [F*](../languages/fstar/memory.md) | **Three tiers**: ML-style F* on OCaml's GC or on **Cherry** (Lean-style RC with reuse; builds the F* compiler); **Low\*** (manual stack frames and `malloc`/`free` over a region model, proved); **Pulse** (concurrent separation logic, fractional permissions, manual `free`) | OCaml: run time. Cherry: counts at compile time, uniqueness at run time. Low*/Pulse: compile time, by SMT | OCaml tier only | Cherry only; atomic after publication | Nothing (ML tier); `live`, `disjoint`, `modifies`, `freeable` in every Low* spec; `pts_to`, `**`, permissions, `fold`/`unfold`, `share`/`gather` in Pulse | Cherry: cycles leak, silent copies. Low*/Pulse: leaks (affine logic), allocation failure unmodelled, stack overflow; unverified extractors | HACL* (Low*→C) as fast as the fastest portable C (2017); Cherry benchmarks against Lean and Koka (authors, December 2026) |
| [Dafny](../languages/dafny/memory.md) | None in the language: a **heap in the logic**, controlled by `reads`/`modifies` frames (dynamic frames); the target's GC (C#, Java, JS, Go, Python) or `Rc`/`shared_ptr` (Rust, C++) at run time | Aliasing and mutation rights: compile time (SMT). Freeing: run time (target) | Five targets yes; Rust/C++ no | Rust and C++ backends; cycles leak | `reads`, `modifies`, `fresh`, `old`, ghost `Repr` sets, `Valid()` predicates; no `free` exists | Leaks (cycles on RC targets), OOM, stack overflow, O(n) copies on every `seq`/`map` update; nothing memory-unsafe in verified code | Linear Dafny's VeriBetrKV numbers (OSDI 2020, OOPSLA 2022) |
| [Cedar](../languages/cedar/memory.md) † | None in the policy language: pure terminating expressions over host-supplied values; the Rust engine uses ownership and `Arc` | n/a for policies | No | `Arc` in the engine; Lean RC in the model | Nothing | Stack exhaustion on deep input (guarded by depth limits); memory exhaustion on large inputs ("place a bound on input sizes") | No memory measurements |
| [TLA+ / Quint](../languages/tla/memory.md) † | None in the spec: immutable mathematical values. The memory story is the **model checker's**: TLC stores 64-bit fingerprints of seen states, disk-spilling queues, a trace file | Checker memory configured at run time (`-fpmem`, `-fpbits`) | Checkers on the JVM | No | Nothing; `SYMMETRY`, `VIEW`, `CONSTRAINT` and abstraction to control checker memory | Checker OOM or disk full, state explosion, fingerprint collisions (states silently skipped, probability reported) | Vendor numbers (everystate 25–45 bytes per state); MongoDB state-count data |
| [P](../languages/p/memory.md) † | **Value semantics by eager deep copy**: every assignment, argument, return and `send` payload is cloned; only compiler temporaries are moved. Host GC (.NET, JVM) frees the copies; machines are halted, never freed | Copies: compile time (IR transformer). Freeing: run time (host GC) | Yes (host) | No | Nothing (old `move`/`swap` annotations removed) | Quadratic copying, unbounded queues, sends to halted machines silently dropped, a foreign shallow `Clone` breaking isolation | PEx 6.4 GB for 90,000 states; no measurement of copy cost |
| [Haskell](../languages/haskell/memory.md) | GHC tracing GC: generational copying, optional concurrent non-moving old generation; **laziness** (thunks updated in place); linear arrows (`%1 ->`) erased; compact regions; linear-base off-heap pools | Layout: compile time. Freeing: run time. Linearity: compile time, erased | Yes | No | Nothing required; optional strictness (`!`, `seq`, `StrictData`), `UNPACK`, unboxed types, `%1 ->`, compact regions | **Space leaks** (the characteristic failure), GC pauses ∝ live data, stack overflow on thunk chains (catchable), late or missing finalizers, cross-heap leaks on wasm/JS | Vendor guidance; Linear Haskell's 2017 prototype numbers |
| [Racket](../languages/racket/memory.md) | Chez Scheme's generational, mostly copying, parallel tracing GC; segmented stacks for cheap multi-shot continuations; **custodians** own resources in a tree and can carry memory limits | Run time | Yes | No | Nothing for memory; custodians, wills, ephemerons, FFI allocation modes | Leaks through reachable data and saved continuations; major-GC pauses; OOM (an exception under a custodian limit); corruption only via unsafe ops or FFI | Guide examples; one parallel-threads run; ICFP 2019 |

Batch C, the web, staging, infrastructure and data languages. Four have short memory stories (marked †): their values live on a host's collector and the language adds nothing for memory.

| Language | Mechanism | Decided at | GC? | RC? | What the programmer writes | What can still go wrong at run time | Evidence quality |
| --- | --- | --- | --- | --- | --- | --- | --- |
| [Ur/Web](../languages/urweb/memory.md) | Server: a per-thread **bump heap reset at the end of every request** (and before every retry), plus compiler-inserted nested regions around sub-expressions whose *type* has no pointers; no server-side mutable memory, long-lived state in SQL. Client: the browser's GC | Region boundaries: compile time, from types. Reset: run time, per request | Server no; browser yes | No | Nothing; indirectly, server code must be first-order after optimisation; FFI C follows `uw_malloc` rules | Heap exhaustion (`limit heap`), grow-and-restart redoes work, heaps never shrink, stack overflow, peak memory of a large request; FFI pointers kept past a request | ICFP 2015 design statement confirmed in `urweb.c`; one production RSS figure; TechEmpower (measures more than memory) |
| [Elixir](../languages/elixir/memory.md) | BEAM: **one heap and one generational copying collector per process**, no write barrier (terms are immutable); messages copied into the receiver; binaries > 64 bytes off-heap and reference counted; literal area and `persistent_term`; ETS tables | Run time (the compiler only sizes heap checks and, since OTP 27, proves some tuples unshared for in-place update) | Yes, per process; only that process pauses | Off-heap binaries only, decremented at the holder's next GC | Nothing; per-process `max_heap_size`, `hibernate`, `fullsweep_after` | Node-wide OOM from one process or mailbox, binary leaks through small slices, atom-table exhaustion, loss of sharing on send (22 → 4,094 words in the guide); no use-after-free in Erlang/Elixir code | ERTS internal docs; reproducible size figures; no pause distributions |
| [Julia](../languages/julia/memory.md) | Non-moving generational mark-sweep GC (parallel mark, optional concurrent sweep); **immutable pointer-free (`isbits`) values stored inline** in registers, arrays and structs; escape analysis moves some allocations to the stack | Layout and whether a call allocates: compile time, per specialization. Freeing: run time | Yes | No | Nothing for safety; `struct` vs `mutable struct`, concrete field types, `@views`, `!` functions, `GC.@preserve` | Pauses, unexpected allocation from type instability or reassigned captures (`Core.Box`), data races (undefined behaviour), use-after-free only through `unsafe_*` | Vendor GC numbers (1.13 highlights); StaticArrays README; OOPSLA 2018 |
| [Terra](../languages/terra/memory.md) | Manual, as C (`malloc`/`free`, `defer`); the meta-language (LuaJIT) collects Terra functions, types and quotes, and any value Lua allocates; JIT code is never freed | Entirely at run time, by the program | Not for Terra code; Lua's GC in the same process during JIT use, absent from `saveobj` binaries | No | Casts `[&T](C.malloc(…))`, `defer` | Everything C allows; plus Lua freeing memory a Terra pointer uses, process-specific pointers baked into saved code, unbounded JIT code growth | Authors' 2013–2015 numbers on one machine; nothing on allocation |
| [Nix](../languages/nix/memory.md) † (evaluator) | Boehm conservative mark-sweep GC with a large initial heap so most invocations never collect; thunks overwritten in place; Snix uses `Rc` | Run time | Yes (Boehm; `calloc` and never free without it) | No (Snix yes) | Nothing | OOM, `max-call-depth exceeded`, `infinite recursion encountered`, retention by conservative scanning | Release notes with workloads; no absolute peak figures |
| [Nix](../languages/nix/store.md) (store) | The same model on disk: hash-named immutable store objects, references found by a **conservative scan** of output bytes, profiles as roots, `nix-collect-garbage` as a tracing collector ([§3.22](#322-memory-across-stages-and-deployments)) | Run time (`nix-store --gc`) | Yes, for deployments | No | Nothing; `allowedReferences`, `unsafeDiscardReferences` | Hidden references (incomplete closures), disk full, deleting a path a running process uses | Dolstra thesis; NixOS JFP 2010 sharing figures |
| [Flix](../languages/flix/memory.md) | JVM tracing GC; **regions** type and confine mutation (`Read[r]`, `Write[r]`, no escape) and are erased before code generation, freeing nothing | Region escape and effects: compile time. Freeing: run time | Yes (JVM) | No | A region handle on every mutable allocation; `Read[r]`/`Write[r]` in signatures that touch a caller's region | GC pauses, OOM, stack overflow, `NullPointerException` at the Java boundary, races through `Global` or Java, resource leaks (no `finally`) | None published |
| [Links](../languages/links/memory.md) † | Host GCs: OCaml on the server, the JS engine on the client, Wasm GC on a branch; the 2006 server keeps no state between requests (it ships its continuation to the browser) | Run time; linearity of channels and of continuations at compile time | Yes | No | Nothing for memory; session types, `linfun`; `xlin`/`lindo`/`=@` only with an opt-in flag | Leaked mailboxes and callbacks when a browser vanishes, unbounded mailboxes, large serialised continuations, a channel duplicated by a multi-shot handler when the flag is off | No memory measurements |
| [PureScript](../languages/purescript/memory.md) † | The JS engine's GC (or the Erlang, Chez or Go backend's); immutable records copied on update; `ST` regions for local mutation | Run time; `ST` escape at compile time | Yes (host) | No | Nothing; optional `ST`, `Record.Builder` | OOM, stack overflow (strict, deep recursion), leaks through closures, `Ref`s and un-killed fibers | None |
| [CUE](../languages/cue/memory.md) † | None in the language; the evaluator runs on Go's GC with structure sharing of vertices and pooled scratch buffers | Run time (one evaluation) | Yes (Go) | No | Nothing | Exponential growth when references are not shared, leaks in long-lived Go hosts, evaluator stack overflow | Project's own counters (#2854); release-note claims |

---

## 2. The spectrum

### 2.1 Static ↔ runtime

The axis is "when is the decision to reuse a piece of memory made". Studied languages in plain text, the primer's remaining reference languages (no page of their own) in [brackets].

```
 decided in the source / at compile time ◄─────────────────────────────────────────────────► decided at run time

 Zig      Move        Rattle Rust     Blood Hylo     Bend 2      Vine          Lean Koka      Python  Ship OxCaml   Unison
 ATS      (no heap:   SPARK           [Mojo]         affine +    nets: fork/   Effekt-LLVM    Swift   C# Scala      TS Wing
 manual   values are [Austral]        Swift          hot-type RC drop static,  RC: inc/dec    RC +    GC + static   Effekt-JS
 frees,   trees,      [Cyclone]       ~Copyable      counts at   free at       static, free   cycle   modes / ref   plain GC
 proved   frames +    owner + borrow  MVS            run time    rewrite       when count     GC /    safety / caps
 by views storage)    drop inserted   owner drops                              hits 0         ARC
                                                                   Vale: owner frees; generational check traps at run time
```

Zig and ATS sit at the static end for different reasons: in both the source decides every free, but Zig checks nothing except in debug-mode allocators ([§3.3](#33-static-vs-runtime-checks)), while ATS requires a linear proof (`mfree_gc_v(l)` plus `a @ l`) before `free` may be called. Move is placed beside them because it has no heap to decide about: a value vanishes when its module unpacks it, when a `drop` value leaves scope, or when the transaction ends. Every other language left of Lean has a checker that proves no reuse happens too early. Blood is placed by its default: owners drop at scope end and arenas rewind at block exit, but it keeps a small run-time-counted corner (recursive-enum and closure-environment cells, `std.sync.Shared<T>`), so it is not purely static ([blood rule 11](../languages/blood/memory.md#the-model-as-best-we-can-reconstruct-it)). Swift appears twice: its `~Copyable` and `~Escapable` layer is static, its default (ARC + copy-on-write) is decided by counts. Effekt appears twice because its memory model is chosen per backend.

Batch B places as follows (not drawn, to keep the diagram readable). F* spans the whole axis by itself: Low\* and Pulse at the static end with Zig and ATS (the programmer frees, a proof checks it), Cherry beside Lean and Koka, the OCaml tier beside the GC languages. Idris 2 sits with Effekt, by backend: RefC beside Lean (counts, run-time reuse), Chez and JS with the GC languages. Dafny sits at the run-time end for freeing, but its *aliasing* decisions are static, made by the verifier from frames. Haskell, Racket, Agda, extracted Rocq and P sit with the tracing GC languages; P's copies are inserted at compile time, its frees decided by the host. Cedar, TLA+/Quint and Gallina have nothing to place.

Batch C places as follows. Terra sits with Zig at the static end: the source decides every free and nothing checks it. Ur/Web is a new point between Zig and Blood: region boundaries are placed by the compiler from types, and the outermost region is the request, reset at run time, so no free is ever decided per object. Julia, Flix, PureScript, Links, CUE and the Nix evaluator sit with the tracing-GC languages; Julia's *layout* is decided at compile time (inline or boxed, per specialization) and Flix's *mutation scopes* are too, but neither decides when memory is reused. Elixir sits at the run-time end, but per process: its collections are decided by each process's own heap, and a process that exits frees everything at once. Its large binaries are counted, like Python's objects.

### 2.2 Who pays

The same languages placed by what the model costs. Every model pays somewhere; the inputs show no free corner.

```
                              programmer annotations
                       Rattle  Rust  ATS (proof plumbing)  Move (abilities)  [Austral]
                                /                \
                     Zig (discipline,             Blood, Hylo, SPARK (access-type kinds), Swift ~Copyable,
                     defer on every line)         Scala capture checking (opt-in), Ship and OxCaml modes
                              /                    (opt-in), C# scoped/ref struct
                              /                                  \
   run-time cost ─── TS, Wing, Unison, C#, Scala, ─── Lean, Koka, Python, ─── loss of expressiveness
   (GC pauses,       Ship, OxCaml, Effekt-JS            Swift, Effekt-LLVM  Bend 2 (closures callable once),
    headroom)        (GC heap, barriers);               (count traffic,     Vine (no sharing: fork = copy),
                     Vale (a check per dereference)     silent copies)      Blood, Hylo, Move (no stored
                                                                             references); SPARK (no closures)
```

| Language | Annotation burden | Run-time cost | Expressiveness lost |
| --- | --- | --- | --- |
| TS, Wing | None | GC, barriers, headroom | Nothing (no value types, no layout) |
| Unison | None (`{Scope s}` for local mutation) | GC; capture copies stack segments | In-place update of immutable values |
| Scala, C# | None by default; opt-in `^`/`consume` or `scoped`/`ref struct` | GC | C#: spans can't be captured, boxed or cross `await` |
| Ship | Optional modes, mostly inferred | GC | In-place reuse silently falls back to a copy |
| Python | None | RC write per copy + cycle GC | Nothing in the language; ownership in C API conventions |
| Lean | None (optional `@&`) | RC traffic; silent copies when shared | Cycles in pure data; persistent arrays |
| Bend 2 | `+`/`-` per binder, kinds | Counts on every node of a hot type | Reusable closures, `map` with a capturing function, shared arrays |
| Vine | Flex mark per type and generic | Lazy node-by-node copies; ~50–100× per core *(Vine page estimate, unverified)* | Persistent data structures, parent pointers |
| Blood | `mut`/`move` at both ends, `.clone()`, `from { p }` on returned views, `share`/`release` on `Shared` | Clones (8,980 `.clone()` in 869 app files, about one per 47 lines, Verified); counts on closure-environment and recursive-enum cells | Reference values; views chosen by a conditional ("has no legal spelling yet"); stored closure *literals* (a `fn(T) -> R` value can be kept and copies its captures); views in long-lived structs |
| Rattle | Lifetimes, `derive(Drop)`, contracts, hand proofs for raw pointers | None for checking; generic tables at run time | ~200 safe-code forms have no generated proof |
| Zig | Allocator + `try` + `defer` everywhere | None | Closures; checking itself |
| Rust | Owned / `&` / `&mut` at every parameter; lifetimes on borrowing structs | None for ownership; counts only where `Rc`/`Arc` are written | Graphs, parent pointers, self-referential structs (`Pin`), callbacks mutating shared state; correct programs rejected until Polonius |
| Swift | Usually none; `weak` thinking for every stored closure; `borrowing`/`consuming` on every `~Copyable` parameter | Atomic count on every retain/release; CoW copies; dynamic exclusivity checks | Little for copyable code; consumed captures in escaping closures (until `@once`) |
| Hylo | A convention per parameter, `&` at each mutation, explicit `.copy()` | None (no RC, eager copies only where written) | Stored references: graphs, observers, caches become indices or `Pointer`; reseatable bindings |
| Vale | `&` and `&&`; `linear` where wanted | A header word per allocation and a check per non-owning dereference | Little; linear style to remove checks is "harder to use than borrow checking" (author) |
| Koka | None (optional `^`, `fip`) | Count traffic; spine copies when shared | Cycles in pure data; parent pointers become zippers |
| OxCaml | None until a value must be local, unique, portable; then modes in interfaces | GC; local stacks free on region exit | Tail calls end regions; no mode polymorphism (85 duplicated functions at Jane Street, 2024) |
| ATS | Proofs threaded through every pointer-using signature; `fold@` bookkeeping; two styles (GC'd vs linear) of each structure | None for linear code | Back pointers in `datavtype`s; fully proved complex structures (the library uses casts) |
| Move | Abilities on every struct; a destructor function per linear type | Gas per copied byte | Stored references, recursive types, graphs (ids instead) |
| SPARK | The kind of access type; `Close`/`Free` calls proved; prophecy annotations through borrows | None | Cycles and sharing with plain pointers; closures |
| Effekt | None for memory; capture sets show only when a closure escapes | LLVM: counts; a stack copy per shared resumption | In-place reuse of lists (no Perceus reuse); weak references |
| Idris 2 | Quantities on non-default binders (for erasure, not memory) | Chez: GC. RefC: counts, eager drops | In-place update outside linear-array libraries; threads on RefC and JS |
| Agda, extracted Rocq | `@0` and `Extract` mappings only | Host GC; laziness on GHC | All control: in-place update, layout, deterministic release |
| F* | Pulse/Low*: specifications on every stateful function (ownership, liveness, disjointness); Cherry and OCaml tiers: none | Pulse/Low*: none (no checks emitted). Cherry: counts. OCaml: GC and boxed integers | Pulse: closures carry no permissions; Low*: closures and recursive datatypes by value; OCaml tier: in-place update |
| Dafny | `reads`/`modifies` frames, ghost `Repr` and `Valid()`; every frame is an SMT obligation | Target GC or RC; an O(n) copy per value update | Deterministic freeing (no `free` statement exists); in-place update of values |
| Haskell | None required; strictness annotations to avoid leaks | GC; thunk allocation and updates; write barriers even for pure code | Predictable space; in-place update outside `ST`/`IO`/linear arrays |
| Racket | None | GC; boxed flonums unless unboxed by the compiler | In-place update of immutable data |
| P | None | Deep copy of every transferred value | Closures, recursive data, sharing between machines |
| Cedar, TLA+/Quint | None | Host engine (Cedar); checker memory grows with the state space (TLA+) | Everything memory-related is outside the language by design |
| Ur/Web | None | A bump and a bounds check per allocation; work redone when the heap grows | Closures and polymorphism at run time on the server; arrays and in-place update; any in-memory state that outlives a request |
| Elixir | None; data placement (which process, ETS, `persistent_term`) is the design work | A per-process GC; a copy per message | Shared mutable memory outside a closed list (ETS, atomics); in-place data structures |
| Julia | None for safety; concrete types and `let` rebinding for performance | GC with write barriers on pointer stores; boxes where inference fails | Nothing; mutation and aliasing are unrestricted |
| Terra | Every `malloc`/`free` and `defer` by hand | None | Closures (staged only); every safety check |
| Flix | A region handle per mutable allocation; exact `Read[r]`/`Write[r]` on helpers | JVM GC | Mutable data outliving its region; guaranteed cleanup (no `finally`) |
| PureScript, Links, CUE, Nix | None | Host GC; a copy per record update (PureScript), per tier crossing (Links) or per `//` (Nix) | In-place update of values; layout |

### 2.3 "Linear" vs "runtime", precisely

The reader's split, "static models (linear/affine, ownership, regions, MVS) vs runtime models (GC, RC, generational references)", is right as a first cut. The inputs show it is really two independent questions:

| Question | Static answer | Runtime answer |
| --- | --- | --- |
| **A. Who decides when memory is reused?** | The compiler places the free (Rattle and Rust drop at scope end, Hylo at last use, Bend's free in each `match`, Vine's `drop` calls, Blood's owners and arena rewinds, Vale's owners, OxCaml's region ends), or the programmer does and a proof checks it (ATS `free` needs a view; SPARK `Unchecked_Deallocation` with proved leak freedom), or nothing is freed inside the program (Move: the transaction ends); Batch B adds F*'s Low\* and Pulse, where the programmer frees and an SMT-discharged proof checks it; Batch C adds Terra (the programmer frees and nothing checks it) and Ur/Web (the compiler places region ends from types, and the request end frees the rest) | A count reaches zero (Lean, Koka, Swift, Python, Effekt-LLVM, Bend's hot types, Blood's cells and `Shared`, Rust's `Rc`; Batch B: F*'s Cherry, Idris 2's RefC, Dafny's Rust and C++ backends; Batch C: Elixir's off-heap binaries, the Snix evaluator) or a tracer finds it unreachable (TS, Unison, Ship, OxCaml, Scala, C#, Wing, Effekt-JS; Batch B: Haskell, Racket, Idris 2 on Chez, Agda, extracted Rocq, P's hosts, Dafny's other five targets; Batch C: Elixir per process, Julia, Flix, PureScript, Links, CUE, the Nix evaluator, and the Nix store for files on disk) |
| **B. Who rules out misuse (use-after-free, aliased mutation, escape)?** | Types, modes and proofs (Rattle, Rust, Hylo, Move, SPARK, ATS views, Swift `~Copyable`/`~Escapable`, Bend, Vine, Blood, Ship and OxCaml modes, C# ref safety, Scala capture checking, Effekt capture sets; Batch B: Pulse permissions and Low\* liveness proofs, Dafny frames, Haskell's rank-2 `ST` regions and linear arrows on library APIs; Batch C: Flix's region types and PureScript's `ST`, which confine mutable cells to a scope; Links' session types; and Ur/Web, where purity plus the absence of server mutation is the whole argument that no pointer escapes a region) | Construction (a GC or RC never frees something reachable), or a run-time check (Vale's generation check on every non-owning dereference, Rust's `RefCell` flags, Swift's dynamic exclusivity and `unowned` traps, Python's buffer export counter, Lean's `markLinear`, Blood's generation-checked library handles such as `std.rt.ReadView`, Effekt's generational I/O handles; Batch C: Julia's run-time `mightalias` test in broadcasting, Elixir's copy on every send, which makes cross-process misuse impossible by construction) |

Real languages mix the answers, which is why "linear vs runtime" is a spectrum and not a switch:

```lean
-- Lean 4 (real, manual "Reference Counting"): A is static (inc/dec placed by the compiler) …
let x_4 : obj := String.set x_1 x_2 x_3; -- no inc: x_1 is passed on, can be updated in place
-- … but whether String.set mutates or copies is decided at run time by the count
```

```ship
// Ship (real, uniqueness chapter): B is static (modes) but A stays with the GC
fn consume_buf(buf: Std.String.Buf @ unique): String @ global unique =
  Std.String.Buf.take(buf);       // hands over storage; the GC still frees it later
```

```c
// Bend 2 (real, comp.ts): static affinity for most types, a run-time count only where sharing was inferred
INLINE void rfc_bump(Env e, u64 r, u32 k) {
  u32 c = a32_add(a32_at(e.mem, r), k);           // atomic add on the low 32 bits
```

Three further facts from the inputs sharpen the picture:

| Fact | Evidence |
| --- | --- |
| **Linear types do not by themselves remove a GC.** | Scala's `consume` runs on the JVM GC ([scala3 §6](../languages/scala3/memory.md#6-linearity-affinity-uniqueness-in-the-types)); Linear Haskell keeps GHC's tracing GC ([haskell §6](../languages/haskell/memory.md#what-linearity-is-not)); Idris 2 erases quantities on **every** backend, so linearity reaches neither Chez's GC nor RefC's counts (corrected with Batch B: RefC is reference counting, not GC, but its reuse comes from run-time counts, not from quantity 1, [idris2 §3](../languages/idris2/memory.md#refc-compiler-inserted-counts-eager-drops-run-time-reuse)); Ship's and OxCaml's `@ once` and `@ unique` sit over a GC. Two Batch B results refine the half that remains: linearity can still *drive* manual memory outside the GC heap (linear-base's `Foreign.Marshal.Pure` pools, freed by `deconstruct`), and a GC can be removed without linear types at all (F*'s Pulse proves ownership per program in separation logic, [§3.13](#313-proofs-and-erasure)). ATS shows the other half: linear code runs with no GC at all, but ATS's non-linear values (ordinary datatypes, `ref`, `cloref` closures) still need one, and leak without Boehm ([ats §3](../languages/ats/memory.md#non-linear-values-gc-or-nothing)). Batch C adds Links: its linear session channels live on OCaml's and the browser's collectors, and its authors state the linearity "corresponds to usage, not alias freedom" ([links §6](../languages/links/memory.md#6-linearity-affinity-uniqueness-in-the-types)). Ur/Web shows the converse at server scale: a GC removed with no linear types, by purity and a request-scoped heap ([§3.19](#319-per-request-heaps-with-no-gc-and-no-rc)) |
| **Linear types do not prevent leaks, unless leak freedom is itself the obligation.** | Rattle: "Safe code can still lose one in a cycle of `Rc`s, a static, a `Slot` or `Slots`"; "Nothing rules out a leak" ([rattle §6](../languages/rattle/memory.md#6-linearity-affinity-uniqueness-in-the-types)); Rust made `mem::forget` safe in 2015 so that leaks cannot break safety ([rust §9](../languages/rust/memory.md#leaks-are-safe-the-leakpocalypse)). Changed with Batch A: SPARK makes "absence of resource or memory leak" a proof obligation at every assignment, end of scope and deallocation ([spark §3](../languages/spark/memory.md#3-who-frees-and-when)); ATS rejects a live linear value at scope end; Move rejects discarding a value without `drop` on source and on bytecode, and its Borrow Checker paper proves absence of leaked locations for a formalized subset ([§6.8](#68-safe-code-can-still-leak)) |
| **The word "linear" means different things across the inputs.** | Rattle: exactly once (default). Vine: exactly once unless `Fork`/`Drop` exist. Bend's `base.bend` calls handles "linear (Type)" but the checker treats them as affine. Scala's reference says "`consume` parameters enforce linear access", which is affine. Ship's and OxCaml's `@ once` are affine ("used at most once"; OxCaml's docs also say "affinity"); Ship's `uses = Must` is the closest to linear. Lean's `Array.markLinear` is a run-time check, not a type. Blood's `linear` is a real must-consume kind ("a `linear` value must be consumed exactly once", Verified; 6 declarations in app code, 64 in std and toolchain packages), on an affine default; it also has an `affine` modifier keyword with no uses. Batch A adds five more readings: Rust has no linear types (`#[must_use]` is a warning); Hylo's values are "linear in the IR" but the compiler inserts drops, so the source is affine, and a type without `Deinitializable` is must-consume; Swift's `~Copyable` is affine and SE-0571's `@once` closures (review ended 2026-12-17, decision not found) would be its first linear values; Vale's `linear` means "must eventually be explicitly destroyed"; Koka's `linear effect` constrains how often an operation resumes, not how often a value is used; Move and ATS mean exactly once, enforced. Batch B adds four: Idris 2's quantity `1` is exactly once and *must use* (dropping is an error), but a statement about the future, not uniqueness ("there is no requirement that it has not been shared in the past"); Agda's compiler has a `Quantity1` ("Linear use … Mostly TODO") with its `@1`/`@linear` syntax commented out; Haskell puts multiplicity on the function arrow, not the value; Pulse's logic is affine (`drop_` is a proved operation) but its checker demands exact accounting at every jump and scope end. Batch C adds two: Links' linearity is a subkind (`a::Any` may be instantiated with a linear type; an endpoint must be used exactly once and `End` closed), and its *control-flow* linearity puts a linearity on effect rows, saying whether an operation's continuation may run more than once; Terra's open RAII proposal adds moves (`__move__`) that leave the source zeroed rather than unusable, with "initialization tracking" listed as future work |

---

## 3. Across the outline

### 3.1 Where values live

The split that matters is boxed (behind a pointer, on a heap) vs unboxed (in a register, a frame, or inline in a container), and whether the programmer can choose.

```c
// Lean 4 (real, lean.h): one 8-byte header on every heap object; small values are tagged immediates
typedef struct {
    int      m_rc;          // > 0: single-threaded count; < 0: thread-shared count (negated); 0: persistent
    unsigned m_cs_sz:16;
    unsigned m_other:8;
    unsigned m_tag:8;
} lean_object;
static inline lean_object * lean_box(size_t n) { return (lean_object*)(((size_t)(n) << 1) | 1); }
```

```c
// Bend 2 (real, comp.ts): one 64-bit term word; small values packed in it, no header on nodes
// bit 63: RFC_BIT (this is a counted pointer to a redirect cell)
// bits 56..62: tag     bits 40..55: aux (constructor or function id)     bits 0..39: loc
```

```rust
// Vine (real, port.rs): a 64-bit port word; nilary agents (eraser, N32, IO) need no heap at all
/// - the top 16 bits are its *label*
/// - the next 45 bits are the non-alignment bits of its *address*
/// - the bottom 3 bits are its tag
```

```zig
// Zig (sketch): layout chosen per type, checked at comptime
const C = extern struct { a: u8, b: u32, c: u8 };      // C ABI order and padding
const Bits = packed struct(u16) { tag: u4, len: u12 }; // exactly the bits of a u16
```

```blood
// Blood (Real: std/rt_mem.blood, Blood 0.0.4 std-store): heap owners are 24-byte headers on the stack
/// A `str`'s `cap` field (word 2): `0` for static/empty/non-owning, `> 0` for owned heap bytes.
pub const std.rt.STR_CAP: u64 = 2;
/// Byte offset from a `buf<T>` allocation base to element 0 (zero-header 24-byte layout).
pub const std.rt.BUF_ITEMS_OFFSET: u64 = 0;
```

```csharp
// C# (sketch): value types inline, reference types behind a header
struct Vec3 { public float X, Y, Z; }       // 12 bytes, no header
Vec3[] particles = new Vec3[1_000_000];     // ONE heap object of ~12 MB, no per-element objects
```

```ship
// Ship (real, introduction): layout chosen by the compiler, pinned by tests
/// A 4-byte flat pixel record stored inline in contiguous untraced arrays with zero GC scans.
type Rgba = { r: Std.U8.t; g: Std.U8.t; b: Std.U8.t; a: Std.U8.t };
```

Two Batch A languages answer "where" by removing a place. Move has no heap at all, and Effekt-LLVM makes every value two words in registers:

```text
Move (real, Borrow Checker paper §2.1): "Move has no global variables, no heap, and cannot access the filesystem
or network." Values live in procedure-local variables, on a shared operand stack, or in global storage, and
"non-reference values and the global storage are always tree-shaped".
```

```llvm
; Effekt (real, libraries/llvm/rts.ll): a value is a tag (or vtable) plus an object pointer; Int and Double unboxed
%Pos = type {i64, %Object}
%Neg = type {ptr, %Object}
%Reference = type { %Prompt, i64 }   ; a mutable variable: (prompt, offset) into a stack segment
```

Batch B adds a smaller header than Lean's and the opposite of placement: Idris 2's RefC packs a 16-bit count that saturates instead of overflowing, and F*'s Low\* models a C pointer whose length exists only in proofs:

```c
// Idris 2 (real, support/refc/_datatypes.h, abridged): 4-byte header; a count at the maximum is "immortal"
#define IDRIS2_VP_REFCOUNTER_MAX UINT16_MAX
typedef struct { uint16_t refCounter; uint8_t tag; uint8_t reserved; } Idris2_header;
```

```fstar
// F* Low* (real, LowStar.Monotonic.Buffer.fst, abridged): compiled to a plain `t*`; the length is Ghost.erased
| Buffer: max_length:U32.t -> content:HST.mreference (Seq.lseq a (U32.v max_length)) … ->
          idx:U32.t -> length:Ghost.erased U32.t{…} -> mbuffer a rrel rel
```

Batch C's clearest answer is Julia's: under a GC, an immutable struct whose fields are all plain bits (`isbits`) has no header and no identity, so it lives in registers or inline in arrays and other objects, and only mutable, abstractly typed or pointer-holding values are heap objects ([julia §2](../languages/julia/memory.md#2-where-values-live)). Small unions get an inline tag byte, which is how a column of `Union{Float64, Missing}` stays dense:

```julia
# Julia (sketch, from julia memory §1): one 16 MB buffer of packed Points, no per-element objects
struct Point; x::Float64; y::Float64; end          # immutable, pointer-free: isbits, stored inline
mutable struct Particle; pos::Point; tag::String; end   # always a heap object with identity
pts = [Point(i, 0) for i in 1:10^6]                # Memory{Point}: contiguous 16-byte records
```

At the other end, Nix packs every value into 16 bytes with the type tag in spare alignment bits ([nix §2](../languages/nix/memory.md#2-where-values-live)), and Terra lays out every value as C does, with no hidden header, which is what lets its exotype libraries choose array-of-structs or struct-of-arrays by hand ([terra §2](../languages/terra/memory.md#2-where-values-live)).

| Language | Stack / registers | Heap | Value types | Layout control | Unboxed arrays |
| --- | --- | --- | --- | --- | --- |
| TS, Wing | Only via JIT escape analysis | Every object | None (Records & Tuples withdrawn) | Typed arrays only | Typed arrays |
| Lean | Unboxed scalars, pointers | Every boxed object; mimalloc since 4.35 | Trivial wrappers erased | None ("the compiler is free to select any layout") | `ByteArray`, `FloatArray` only |
| Rattle | MIR locals; `with_storage` for address-taken locals | Only through library `Allocator`s | All structs/enums | Declared field order; niches; no `repr(packed)` | Yes |
| Bend 2 | Registers + per-lane value stack | One flat corpus, per-lane free lists, power-of-two classes | All values immutable | None (≤ 247-word constructors) | `Array` of packed u32 cells |
| Vine | No stack (net) | One fixed IVM heap of 16-byte nodes | Inline extrinsic scalars | None | No (`Array` is a binary tree) |
| Blood | Scalars, `@derive(Copy)` structs, `simd`, the 24-byte headers of `str`/`buf`/`Vec` (Real) | Size-class slab allocator over `malloc`/`mmap` with per-thread caches; per-thread arena inside `provide { std.mem.Arena }`; `Box<T>` is a one-element `buf` (Real) | `@derive(Copy)` structs; `str` inline up to 23 bytes | Unknown | `buf<T>`/`Vec<T>` header-less; slices `[T]` |
| Unison | Two growable heap arrays (unboxed + boxed) | GHC heap | None | None; `PrimitiveArray` on trunk | `ByteArray`, `PrimitiveArray` |
| Ship | `@ local` values, 256-byte local builders | Per-domain heap | Records/variants chosen by compiler | Tests (`#expect.allocates`), `Repr` | Untraced scalar arrays |
| Zig | `var` in a function | Whatever allocator was passed | Everything unboxed | Full (`extern`, `packed`, `align`) | Yes |
| Scala | JVM primitives; Native `stackalloc` | Every object (headers 96–128 bits; 64 compact) | `AnyVal` (often allocates), `opaque` | None on JVM; Native `CStruct` | `Array[Int]` |
| Python | Interpreter frames only | Every `PyObject`; pymalloc / mimalloc | None | `__slots__`; NumPy `dtype` | NumPy, `array`, `bytes` |
| C# | Value-type locals, `stackalloc`, spans | SOH, LOH ≥ 85,000 B, POH | `struct`, `record struct` | `StructLayout`, `InlineArray` | `T[]` of structs |
| Rust | All sized values inline (locals, fields, elements) | `Box`, `Vec`, `String`, `Rc`/`Arc`; per-collection `Allocator` (1.100) | Everything not behind a pointer | Niches; `repr(C)`, `transparent`, `packed`, `align` | Yes |
| Swift | Structs, enums, tuples (loadable or address-only); non-escaping closure contexts may be promoted | Classes, actors, escaping contexts, captured `var` boxes, collection buffers | Structs, enums; `InlineArray`/`[n of T]` | `@frozen`, `BitwiseCopyable`; no `repr(C)` | `InlineArray`, `Array` of structs |
| Hylo | Everything inline; small `let`/`sink` arguments in registers | Only types holding a `Pointer` (old `Array`, `String`) | All types are values; no classes | None (compiler orders fields by alignment) | Fixed `T[n]` (Implemented); `Array` (old) |
| Vale | Immutables ≤ 32 bytes; inline data Design only | Every mutable struct, with a generation header | `imm` structs | None | No |
| Koka | Value types ≤ 3 words passed in registers; small ints and nullary constructors immediate | Every constructor with fields (8-byte header) | Non-recursive types ≤ 24 bytes; `value`/`reference` modifiers | `value`/`reference` only | `vector` (immutable, boxed elements) |
| OxCaml | Immediates, unboxed numbers and products **[Stable]**; `local` values on a per-fiber local stack | Minor heap per domain, shared major heap | Unboxed records `#{…}`, tuples `#(…)` | Layouts in kinds; mixed blocks | Packed unboxed arrays |
| ATS | Flat `t@ype` values, `var` stack variables, stack arrays and closures (`lam@`) | `ATS_MALLOC` for linear and non-linear values | `t@ype`, flat records and tuples | C's layout; `sizeof(a)` is a static term in views | `@[T][N]`, `array_v` over addresses |
| Move | Locals and operand stack (no heap) | None in the language; chain storage for `key` values | Every struct and vector is a value | None | `vector<T>` |
| SPARK | Stack, including runtime-sized arrays; secondary stack for unknown-size results | Access types, one pool each | Records and arrays are values | Representation clauses to the bit | Yes |
| Effekt | Two-word values in registers; `var`s in stack-segment frames | Constructors, boxed closures, `ref`, arrays (LLVM: `malloc`) | `Int`, `Double` unboxed | None (C FFI types only) | `Array`, `ByteArray` |
| Idris 2 | Host's; RefC unboxes small integers into the pointer (v0.8.0) | Everything else boxed ("Official backends represent primitive data types as boxed ones"); erased values live nowhere | None | None; the compiler picks representations by constructor shape | `IOArray`, `Buffer` (in `IO`) |
| Agda, Rocq (extracted) | Host's | GHC, JS or OCaml heap; erased fields removed (a one-field record becomes a `newtype`) | None | None (Rocq: `Extract Inductive` mappings, unchecked) | Rocq primitive persistent arrays (rerooting diffs) |
| F* | Low\*: `alloca` in pushed frames; Pulse: `let mut`, constant-size stack arrays | Low\*/Pulse: `malloc`/`Box`/`Vec`; Cherry: counted cells; OCaml: GC heap with boxed integers | Cherry: unboxed records, tuples, `option` returned by value | Custard: newtype collapse, proof fields removed | Low\* buffers, Pulse arrays (length ghost) |
| Dafny | None in the language | Classes and arrays; datatypes boxed on every target except Rust with `{:rust_rc false}` | Semantically all datatypes; physically boxed | `{:nativeType}` only | `array<T>` (heap) |
| Haskell | Unboxed `Int#`, unboxed tuples and sums; per-thread stacks are heap-allocated | Every lifted value, including thunks; pinned byte arrays; compact regions | Unboxed kinds (`TYPE IntRep`) only | `UNPACK` on strict fields | `ByteArray#`, `Data.Vector.Unboxed` |
| Racket | Immediates (fixnums, characters); flonums unboxed only where the compiler can; stack segments are heap-allocated | Everything else | None | `flvector`, `fxvector`, FFI `define-cstruct` | `flvector`, `fxvector`, byte strings |
| P | No placement exposed | Host heap; collections deep-copied | Every value is a value (copied) | None | `seq` (a host list) |
| Cedar, TLA+/Quint | Not exposed | Host engine / checker heap | All values | None | None |
| Ur/Web | C stack and registers for scalars, enum-like datatypes and records (C structs) | Per-thread request heap (bump); page buffers; start-up globals; everything long-lived in SQL | Records as named C structs | None (compiler picks: `option` of a pointer is a nullable pointer) | None (no arrays) |
| Elixir | Immediates in one word (small integers, atoms, pids) | Per-process heap and stack in one block; off-heap binaries > 64 bytes; literal area; ETS tables | None (OTP 29 native records are boxed) | None | Binaries only |
| Julia | `isbits` values in registers or inline; heap-to-stack conversion when escape analysis allows | Pool allocator for small objects, mimalloc or `malloc` for large | Immutable `struct` (inline when `isbits`); isbits unions with a tag byte | C field order and alignment; `primitive type` | `Memory{T}`/`Array{T,N}` of any inline type |
| Terra | Every `var` and parameter; aggregates passed by value per the C ABI | Whatever allocator is called; `terralib.new` objects on the Lua heap | Everything | C's, field by field; exotypes compute layouts | Yes, plus SIMD `vector` types |
| Flix | JVM primitives after monomorphization | Every other value (records as label chains, enums as tag objects) | Structs with unboxed fields (still one object) | None | `Array[Int32, r]` is `int[]` |
| PureScript, Links, CUE, Nix | Host's (small JS integers; OCaml immediates; Nix scalars inside the 16-byte `Value`) | Host heap; CUE vertices and decimals on Go's heap | None | None | None in Links, CUE, Nix; JS arrays in PureScript |

### 3.2 Who frees, and what the compiler inserts

The visible difference between models is what the compiler writes into every function on the programmer's behalf.

```
// Lean 4 (real, paper §2): tokens: an owned parameter must be consumed exactly once
mkPairOf x    = inc x ; let p = Pair x x ; ret p        -- needs two tokens
fst x y       = dec y ; ret x                           -- drops the unused one
```

```c
// Bend 2 (real, BendRT §3.2, abridged): the owner's match frees the node
Term l = e.mem[nd + 0];
Term r = e.mem[nd + 1];
heap_free(e, cls_fit(2), nd);      // owned: the match frees the node
```

```rust
// Vine (real, coerce.rs, abridged): an extra use becomes Fork::fork, a missing use Drop::drop
Inverted(false) => match flex.fork {
  Some(impl_) => { /* Step::Ref(value, space); Step::Call(fork_rel, [ref], out) */ }
  None => Port::error(ty, self.diags.error(Diag::CannotFork { span, ty })),
},
```

```zig
// Zig (real, reference "errdefer"): nothing is inserted; the programmer pairs every release
const foo = try tryToAllocateFoo();
errdefer deallocateFoo(foo);
const tmp_buf = allocateTmpBuffer() orelse return error.OutOfMemory;
defer deallocateTmpBuffer(tmp_buf);
```

```text
// Blood (Verified: IR template in the compiler binary, abridged): cells start counted; a budget can forbid allocation
noalias nonnull ptr @__blood_cell_alloc(i64 %size, i64 %align, ptr %site) {
  %count = load i64, ptr %tls_allocs ; %limit = load i64, ptr %tls_deadline
  %over = icmp uge i64 %count, %limit
  br i1 %over, label %budget, label %alloc       ; @budget(max_heap_allocs = N) traps here
  …
  store i64 1, ptr %p                            ; a cell starts with count 1
```

```text
(real, v8.dev "Maglev"; TypeScript page): a GC language inserts barriers, not frees
"if we just allocated an object, we know it's a new object and we can skip expensive write barriers entirely."
```

```koka
// Koka (real, Perceus TR Fig. 1 (g)): a reuse token: the matched cell is rewritten in place when unique
Cons(x,xx) { val ru = if (is-unique(xs)) then &xs
                      else dup(x); dup(xx); decref(xs); NULL
             Cons@ru( dup(f)(x), map(xx, f)) }
```

```ats
// ATS (real, book ch. 16): allocation returns memory plus a capability to free it; free needs both proofs back
fun malloc_gc {n:nat}(n: size_t n) : [l:agz] (b0ytes n @ l, mfree_gc_v (l) | ptr l)
fun mfree_gc {l:addr}{n:nat} (pfat: b0ytes(n) @ l, pfgc: mfree_gc_v (l) | p: ptr l): void
```

```text
SPARK (real, ug__access6 test.out): the programmer frees; the prover checks nothing was lost
 info: absence of resource or memory leak proved
 info: absence of resource or memory leak at end of scope proved
```

Batch B adds two more answers to "what does the compiler insert". P inserts **copies**, not frees, and moves only what it made itself; F*'s Low\* has the programmer push and pop stack frames as regions, and a proof that they match becomes the braces of a C function:

```csharp
// P (real, IRTransformer.cs, abridged): every visible right-hand side is cloned; compiler temporaries are moved
if (assignRV is VariableAccessExpr variableRef && variableRef.Variable.Role.HasFlag(VariableRole.Temp))
    assignment = new MoveAssignStmt(location, assignLV, variableRef.Variable);
else
    assignment = new AssignStmt(location, assignLV, new CloneExpr(assignRV));
```

```fstar
// F* Low* (real, KaRaMeL manual Core.rst): the Stack effect proves the frame is popped; KaRaMeL emits `uint64_t b[64U]`
let on_the_stack (): Stack UInt64.t (fun _ -> True) (fun _ _ _ -> True) =
  push_frame ();
  let b = B.alloca 0UL 64ul in
  b.(0ul) <- 32UL;
  let r = b.(0ul) in
  pop_frame ();
  r
```

Batch C adds the cheapest free in the set. Ur/Web's compiler wraps any sub-expression of pointer-free type in a region; ending one is two pointer writes, and ending a request resets the whole heap ([urweb §3](../languages/urweb/memory.md#3-who-frees-and-when), [§3.19](#319-per-request-heaps-with-no-gc-and-no-rc)):

```c
/* Ur/Web (real, ICFP'15 §3.6): rendering a sorted list; every list cell built by sort is freed in O(1) */
begin_region(ctx);
mapXprime_w(ctx, sort({.head = new_fortune, .tail = fs}));
end_region(ctx);
```

| Language | Compiler inserts | Run time does | Cost per operation |
| --- | --- | --- | --- |
| TS, Wing | Bump allocation, write barriers, safepoints | Scavenger + concurrent mark-compact | A few instructions per allocation; a check per pointer store |
| Lean | `inc`/`dec`, `reset`/`reuse`, borrow decisions (LCNF passes) | Free at 0, iterative work list | Branch + plain add (atomic if thread-shared) |
| Rattle | Drops and drop flags (`elaborate`, **trusted**) | Allocator calls | Allocator only; no counting |
| Bend 2 | Move / take / keep / drop / borrow per binder | Per-lane free lists; counts on hot types | Free = two stores; keep on a hot type = atomic add |
| Vine | `fork`/`drop` calls (one δ/ε via `become`) | Rewrites free wire slots to a per-worker free list | Move 0; `fork` of n nodes ≈ n commutes, lazily |
| Blood | Drop glue at scope end (Verified); arena rewind + registered drops at `provide { Arena }` exit (`@__blood_arena_restore`, Verified); retain/drop on cells (Verified) | Slab free lists per thread; deep drops drained iteratively; frees at a cell's or `Shared`'s last release | Allocation = thread-local free-list pop, free = push (Real); atomic inc/dec only on cells and `Shared` |
| Unison | Allocation; JIT barriers, allocation budget | GHC copying GC | Pointer bump; minor GC ∝ live young data |
| Ship | Write barriers, shadow stack | GC per domain | Undocumented |
| Zig | Nothing | Whatever allocator was passed | One indirect vtable call |
| Scala | Allocation; JIT barriers | Chosen collector | Pointer bump + barrier |
| Python | Inc/dec in every bytecode; `LOAD_FAST_BORROW` skips some | Free at 0; cycle GC on thresholds | One write per reference copy |
| C# | Allocation, `try/finally` + `Dispose` for `using`; JIT barriers, stack maps | Generational GC | Pointer bump; barrier per reference store |
| Rust | Drop glue and drop flags at scope end | Allocator calls; counts only in `Rc`/`Arc` | Allocator only; `Arc` clone = atomic add |
| Swift | `copy_value`/`destroy_value` in OSSA, mostly optimised away; `swift_retain`/`release` remain | Free at strong count 0; side table for `weak` | Atomic RMW per surviving retain/release |
| Hylo | Deinitialization after each value's last use (definite deinitialization) | Library `deinit`s call `free` | Nothing for values without out-of-line storage |
| Vale | `drop` at scope end; generation load + compare before each non-owning dereference | `malloc`; free bumps the generation | ~4 instructions per checked dereference |
| Koka | `dup`/`drop`, drop specialisation, reuse tokens, TRMC | Free at count 0 (stackless); mimalloc | One compare per dup/drop; atomic only when thread-shared |
| OxCaml | Allocation, poll points, `caml_modify` barriers (skipped for `external_` types); local-stack pointer bumps and resets | Minor copying GC (stop-the-world across domains); concurrent mark-sweep | Bump + limit check; region end = pointer reset |
| ATS | Nothing beyond the programmer's `free`; `~` patterns free a node | `ATS_MFREE` (libc, Boehm or user allocator) | One C load/store per access; proofs cost nothing |
| Move | `move`/`copy` choices by ability; frames popped | VM drops its own `Rc<RefCell>` cells | Deep copy for `copy`, charged in gas |
| SPARK | Secondary-stack mark/release; nothing for the heap | Stack pops; pool deallocator when called | Allocator calls only |
| Effekt | LLVM: `share`/`erase` per use; per-type erasers; frame sharers/erasers as prefix data | Free at count 0; stack segments on free lists | One load/add/store (non-atomic) |
| Idris 2 | Chez: nothing. RefC: `idris2_newReference`/`removeReference` from an owned/borrowed analysis during C emission; same-constructor reuse guarded by `idris2_isUnique` | Chez GC; RefC frees at 0, children released recursively | RefC: `++`/`--` on a 16-bit count, non-atomic |
| F* | Low\*/Pulse: nothing (the programmer's `free`, proved); Cherry: inc/dec, reset/reuse and borrow inference "following the Counting immutable beans algorithm" | Low\*/Pulse: `calloc`/`free`; Cherry: free at 0, deep frees via a work list after 64 levels | Low\*/Pulse: none; Cherry: a sign branch plus relaxed load/store, atomic when shared |
| Dafny | Nothing (no `free` statement exists) | Target GC, or `Rc` drops on Rust | Target's |
| Haskell | Heap and stack checks, write barriers (thunk updates included), info tables | Copying minor GC; copying or non-moving major GC | Bump allocation; idiomatic code allocates gigabytes per second |
| Racket | Allocation; write barriers; closure elimination and flonum unboxing remove some allocations | Chez generational GC, parallel with itself | Thread-local bump |
| P | `CloneExpr` at every assignment, argument, return, `send`, `goto`, `raise` | Host GC | O(size) per copy of a collection |
| Agda, Rocq, Cedar, TLA+/Quint | Nothing (host or checker) | Host GC (GHC, JS, OCaml, CertiRocq's C collector); Rust ownership in Cedar's engine; TLC's fingerprint set | Host's |
| Ur/Web | `uw_begin_region`/`uw_end_region` around pointer-free sub-expressions and query loops; `uw_strdup` elided when no string can be kept | Heap reset per request and per retry; `realloc` doubling, then restart | Allocation = align, compare, bump; region end = two pointer writes |
| Elixir | One `test_heap` per straight-line block; since OTP 27, destructive updates of tuples proved unshared | Per-process copying GC; binary refcounts swept after each GC; whole heap freed on exit | Bump allocation; minor GC ∝ that process's live young data; no write barrier |
| Julia | GC root frames, write barriers on pointer stores (none on bit stores), safepoints; `AllocOpt` heap-to-stack | Stop-the-world parallel mark, sweep (optionally concurrent) | Pool bump; barrier per pointer store |
| Terra | Only the calls queued by `defer` | The C allocator | The allocator's |
| Flix | Ordinary JVM `new`; regions erased ("Erases `Read[r]` and `Write[r]` to `IO`, and region symbols to `Global`") | JVM GC; region exit joins spawned threads | JVM's |
| PureScript, Links, CUE, Nix | Nothing (PureScript: a shallow copy per record update; Nix: a thunk per lazy binding, an `Env` per call) | Host GC (JS, OCaml, Go, Boehm) | Host's |

Allocation can also be a checked property. Ship makes it an effect:

```ship
// Ship (real, introduction): any transitive heap allocation fails at compile time
fn mix_checksum(acc: Int, byte_val: Int): Int forbid [Std.Effect.GC] =
  (acc * 31 + byte_val) % 65521;
```

OxCaml checks it per function after optimisation, with `[@zero_alloc]` **[OxCaml · Stable]**: stack allocation is allowed, heap allocation is reported site by site, and "all indirect calls are considered to be allocating" ([oxcaml §3](../languages/oxcaml/memory.md#zero_alloc-a-checked-never-touches-the-gc-oxcaml--stable)):

```ocaml
(* OxCaml (real, zero_alloc_check.md) *)
let[@zero_alloc] local_pair x y  = stack_ (x,y)   (* passes: stack allocation is allowed *)
let[@zero_alloc] pair x y  = (x,y)                (* fails: "Error: allocation of 24 bytes" *)
```

Swift has underscored `@_noAllocation`/`@_noLocks` attributes and an Embedded "non-allocating" subset; Koka's `fip` checks the same property per function, conditionally on unique arguments, and reports violations as warnings ([§3.5](#35-linearity-affinity-uniqueness-in-the-types)). Blood checks the same property at run time instead: `@budget(max_heap_allocs = 0)` makes any heap allocation trap (Real, 992 uses across apps and packages), and it still holds inside `provide { Arena }` because arena overflow "is region memory" (Real). C# offers only a run-time budget (`GC.TryStartNoGCRegion(totalSize)`, "must be large enough to handle all memory allocations that occur in the critical path"), and TigerBeetle's Zig allocator asserts at run time that no allocation happens after startup ([zig §12](../languages/zig/memory.md#12-escape-hatches)). Batch B adds two. F*'s Low\* puts it in an **effect**, as Ship does: `Stack` code "may allocate on the stack, but not on the heap (in particular, it has no memory leak)" (ICFP 2017), checked as part of every function's type. Racket budgets memory at run time per **owner**, not per function: a custodian's limit counts "objects that are reachable from the custodian's managed values", and exceeding it raises `exn:fail:out-of-memory` or shuts the custodian down ([§3.18](#318-hierarchical-resource-and-memory-owners-custodians)). Batch C adds three more budgets, all checked when the program or build runs, and one practice. Ur/Web's `limit heap N` fails a request that outgrows its heap ("Memory limit exceeded (heap)"); Elixir's per-process `max_heap_size` kills the process with an untrappable signal, "only done when a garbage collection is triggered"; Nix bounds outputs at build time (`maxSize`, `maxClosureSize`). Julia has no static check: "guarantee a hot loop allocates nothing" is done by measuring (`@time`, `@allocated`) or by a package that inspects LLVM IR, while GPU kernels must not allocate on the GC heap at all ([julia §15](../languages/julia/memory.md#15-other-targets)).

### 3.3 Static vs runtime checks

**C** = rejected at compile time; **R** = caught at run time (exception, trap, panic); **G** = impossible by construction (GC/RC/nets never free something reachable); **N** = not checked; **—** = the situation cannot arise in the language. Cells with two entries split safe code from an escape hatch.

| Language | Use-after-free | Double free | Dangling stack ref | Use after move | Use after close | Leak | Data race | Aliased in-place update | Stack depth |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| TS + effect | G | — | G | R (detached `ArrayBuffer`) | N (resource's own guard) | N | — / N on `SharedArrayBuffer` | N (aliases see writes) | R (`RangeError`) |
| Lean | G | G | — | — (no move); R opt-in `markLinear` | N (closes at last ref) | N (`IO.Ref` cycles) | — pure / N on `IO.Ref` get-then-set | R (count = 1 test, copies) | R (abort) |
| Rattle | C (proof over trusted allocator contracts) | C | C | C | C (Drop placement trusted) | N ("Nothing rules out a leak") | C | C (`&mut`) | R, never provable |
| Bend 2 | C (unverified runtime) | C | — | C | N (handles affine) | — cycles / N handles | C / N under `@unsafe Array.fork` | C (one owner per `Array`) | R |
| Vine | G | G | — | C | C (linear `File`) | R after the run (Allocated ≠ Freed) | G | G (rewiring) | — (no call stack) |
| Blood | C for ordinary values (views tied to a named lender; Inferred, high) / R for library handles (`ReadView`, `std.hot`: `use_after_free` trap) | C (single owner) + R (allocator traps cheap cases; more under `BLOOD_RT_SCRUB`/`GUARD`) | C (a view may leave a function only as `-> view T from { p }`; an Arena slice may not leave its block, Verified) | C ("use of moved value", Verified) | C for `linear` ("linear value must be consumed before scope exit", Verified); `defer`/`errdefer` | N (a forgotten `Shared` is a linear error) | C (`Portable`/`Shareable` + std-only `@interior_mut`; Inferred, high) | C (`mut` exclusive; "aliased_call_arguments", Verified) | R (guard page) |
| Unison | G / N FFI | G / N FFI | — | — | R (`Exception`) | N | N | N (`freeze!` UB) | — (growable) |
| Ship | G | G | C (`@ local`) | C (consuming APIs) | C for `uses = Must` | N | C across domains | C (`@ unique`) else copies | C for `TailLoop`/`#tail`, else R |
| Zig | N (`SafeAllocator` probably R) | R in debug | C trivial `return &x` only | N | N | R in debug at `deinit` | N | N | N (OS guard page) |
| Scala | G / N Native `Ptr` | G | G | C with `consume` (opt-in) | C with capture checking, else R | N | N (memory-safe on JVM) | C with separation checking, else N | R |
| Python | G / N C extensions | G | — | R (`memoryview.release`, capsules) | R inside `with` | R partly (cycle GC) | GIL / N in free-threaded user code | R (hidden uniqueness); R `BufferError` on resize | R (`RecursionError`) |
| C# | G / N pools, `Unsafe.*` | G / N pools | C (ref safety) | — | R (`ObjectDisposedException`, by convention) | N | N | N (`ref` may alias) | R, uncatchable |
| Wing | G | G | G | — | — (no handles) | N | — (no shared memory) | N (`MutArray`) | R |
| Rust | C / N `unsafe` | C | C | C | C (Drop closes; a closed handle is moved) | N (safe `mem::forget`) | C (`Send`/`Sync`) | C (`&mut`); R `RefCell` | R (guard page abort) |
| Swift | G (ARC) / N `Unsafe*` | G | C (`~Escapable`) | C (`consume`, `~Copyable`) | C for `~Copyable` consumed by `close` | N (cycles) | C in Swift 6 mode | C locals / R class and global storage (exclusivity) | R |
| Hylo | C / N `Pointer` | C | C (accesses only go down the stack) | C | C (consumed by `sink` close) | N for `Pointer`; must-consume types C | Design claim (concurrency Specified) | C (exclusivity) | R |
| Vale | C owned / R (generation check; ~2^-32 miss) | C | R (heap only today) | C | C for `linear` | N logical | — (single-threaded) | N (mutable aliasing allowed by design) | R |
| Koka | G | G | — | — (no move) | N (`finally` only) | N (`ref` cycles) | R (CAS on shared `ref`), no type check | R (count = 1 test, copies) | R |
| OxCaml | G / C for `local` | G | C (`local` regions) | C for `unique` APIs | C via `unique` close (Stable); destructive patterns sound only at Alpha | N | C in mode-checked code (portability + contention) | N (no in-place reuse compiled) | R (exception on native Linux) |
| ATS | C (view consumed by `free`) / N `$UNSAFE`, C | C | C (`view@(x)` must be returned) | C | C (linear `FILEptr`) | C for linear values / N non-linear without GC | N for non-linear shared data | C (one proof per location) | N |
| Move | — (no heap) | — | C (references never stored) | C (locals safety, also on bytecode) | C (no `drop`: must be consumed) | C for values without `drop` / N storage abandoned or Sui orphans | — (no threads in a transaction) | C (`&mut` unique) | R (VM depth limit aborts) |
| SPARK | C (proof: freed pointer is null) | C | C (ownership + accessibility) | C (E0010) | C for `Needs_Reclamation` | C (proved) / N access-to-constant, RC cycles | C (Ravenscar + synchronized objects) | C (flow analysis, no interference) | N (`Storage_Error`; GNATstack outside) |
| Effekt | G | G | — (no pointers) | — (no move) | R (`EBADF`, generational handles) | N LLVM `ref` cycles / G JS | — (single-threaded) | N (arrays aliasable); strings R count test | R / heap growth on LLVM |
| Idris 2 | G / N FFI, `believe_me` | G | — | C for quantity-1 values | C for linear handles; else N | N (RefC cycles, saturated counts) / G Chez | N (shared `IORef`s); RefC has no threads | R (RefC count = 1 test); C via linear-array APIs | R |
| F* (Low\*, Pulse) | C (proof: `live` / `pts_to` consumed by `free`) | C | C (`Stack` effect; `with_local` postcondition) | C (Pulse: permission consumed) | C (Pulse `defer` checked to `emp`) | N (affine logic; `ST` may leak) | C (Pulse: write needs full permission) / — Low\* | C (Low\*: `disjoint` proofs; Pulse: permissions sum ≤ 1) | N (unmodelled) |
| F* (Cherry), Dafny | G (RC / target GC) | G | — | — | N (Dafny: closing provable per method, not forced) | N (RC cycles; Dafny's Rust/C++ targets) | N (Cherry: atomic after publication; Dafny: not modelled) | Cherry: R (count = 1 test). Dafny: C (frames prove what a call may modify) | R |
| Haskell | G / N `Ptr`, `unsafe*` | G | — | C only for linear arrows | R (closed handle); C for linear-base handles | N (space leaks) | N (`IORef` composition; STM for atomicity) | N (`unsafeFreeze`); C (`ST` regions, linear arrays) | R (catchable `StackOverflow`) |
| Racket | G / N FFI `'raw`, unsafe ops | G | — | — | R (`exn:fail`); custodians close in bulk | N; custodian limits detect | N (logical races; parallel threads see machine order, never ill-formed objects) | N (mutable vectors alias) | — (segmented stacks; memory limit only) |
| P | — (no data references) | — | — | — | — (resources modelled) | N (unbounded queues; machines never freed) | G (isolation by copying) | — (no aliasing) | R |
| Agda, Rocq, Cedar, TLA+/Quint | G (host) or — (no memory) | G / — | — | — | — | N host retention / — | — (no mutation) | — | R host |
| Ur/Web | G (no free in Ur; the reset is safe because no pointer survives a request) / N FFI C | G / N FFI | — | — | — (no handles; FFI cleanups run at request end) | G within a request (bounded by its end) / N start-up globals, FFI `malloc` | — (thread-private heaps; shared state only in SQL) | — (no mutation) | N (thread stack size, unchecked) |
| Elixir | G / N NIFs | G | — | — (a send copies) | R (deleted ETS table: `ArgumentError`); owner exit closes | N (binary leaks, mailboxes); R per-process `max_heap_size` | G on terms (isolation) / N NIF memory | C (compiler-proved unshared tuples only) | R (stack grows in the heap until `max_heap_size` or OOM) |
| Julia | G / N `pointer` without `GC.@preserve`, `unsafe_wrap` | G | — | — | R (reads on a closed stream fail) | N | N (undefined behaviour, "could result in segmentation faults") | N (aliases and views see writes) | R (`StackOverflowError`, catchable) |
| Terra | N | N | N (`return &x` compiles) | — (no move; RAII proposal zeroes the source) | N (`defer` is opt-in) | N | N | N | N (OS crash) |
| Flix | G | G | — | — | N (no `finally`; library closes on success paths only) | N | C for region data (spawn rule) / N on `Global` and Java objects | N (aliases see writes) | R (`StackOverflowError`) |
| PureScript, Links, CUE, Nix | G (host) | G | — | Links: C for linear channel endpoints; others — | PureScript: N (`bracket` in `Aff` releases; nothing forces its use); Links: C (`End` linear since 0.9); CUE, Nix: — (no handles) | N (retention); Links: N server mailboxes for vanished clients | — (one JS thread; no mutation in CUE, Nix) | — / N PureScript `unsafeThaw` | R |

Two patterns stand out *(analysis)*. Every column that the GC languages leave as **N** (leaks, races, use after close) is a non-memory or logical property; the GC protects memory and nothing else. And the static languages differ less in what they reject than in what they trust: Rattle trusts the elaborator and allocator contracts and proves the rest; Bend trusts an unverified C runtime whose share inference has had memory-corrupting bugs; Blood's compiler source is private, but its binary shows a second ownership checker that re-checks the front end's results on the compiler's IR (eleven "BIR ownership rule …" names, Verified), the same "don't trust one checker" shape as Rattle without a published proof. Move has the same shape in production: the source compiler checks abilities and borrows, and an on-chain bytecode verifier checks them again before publishing, "without adding the source compiler to the trusted computing base"; the price is a second critical checker (a 2023 verifier bug let a non-`drop` value be discarded, [move §13](../languages/move/memory.md#13-what-can-still-go-wrong)). Changed with Batch A: the **Leak** column is no longer all **N** among the static languages. SPARK proves it, ATS and Move reject the loss of a linear value; all three leave named holes (non-linear ATS values without a GC, Sui orphans and abandoned storage, SPARK access-to-constant allocations and `Auto_Reclaimed` cycles). Batch B adds a different trust shape. F*'s Pulse fills nearly every column with **C** but leaves **Leak** at **N** (its separation logic is affine), and every **C** rests on F*'s checker, the SMT encoding, Z3, the unverified extractors and the C compiler ([fstar §4](../languages/fstar/memory.md#4-static-vs-runtime-what-is-checked-when)). Rocq's verified compiler makes the run-time collector itself a trusted hypothesis, and that is where a bug was found: the 2019 VST proof of CertiCoq's collector held, but when clients were verified against it "this specification was too weak", and the strengthened specification exposed bugs in the C collector ([rocq §16](../languages/rocq/memory.md#16-performance-evidence)). Batch C adds a third trust shape: Ur/Web's columns are **G** with no collector, because the soundness of freeing every region early is one informal sentence ("any expression of a pointer-free type may be evaluated in its own region, since there is no way for pointers to flow indirectly from within an expression to the rest of the code", ICFP 2015 §3.6) resting on purity, with no formalisation of the region scheme ([urweb §14](../languages/urweb/memory.md#14-proofs-and-erasure)). Elixir fills the **Data race** column with **G** by isolation rather than by types, and Terra is the set's only language with **N** in every column that applies (Zig at least catches some cases in debug builds).

### 3.4 Aliasing, mutation and in-place update of immutable values

**Aliasing** is two names reaching one object, so a write through one is seen through the other. The models give four answers: aliasing is allowed and unchecked (TS, Zig, C#, Wing, Python lists, Effekt arrays), forbidden for writes (Rattle, Rust, SPARK, Move, Blood, Ship and OxCaml `@ unique`, Scala separation, Swift's law of exclusivity), impossible because sharing is copying (Vine, Bend's affine types, Hylo, where no reference can be stored), or invisible because values are immutable and an update copies when shared (Lean, Koka, Unison, pandas, Swift's copy-on-write collections). Vale is a fifth answer: aliased mutation is allowed by design ("observers, back-references, dependency references, callbacks, and delegates" are the point), and safety is checked when a reference is used, not when it is made. Its successor Valen keeps aliased mutation but checks it at compile time ([§3.17](#317-run-time-checked-references-generational-references-and-group-borrowing)). Batch B adds a sixth answer and two variants. The sixth: aliasing is allowed and the **prover** decides what may change. Dafny's dynamic frames make "which objects may this method write" an ordinary set-valued expression, often a ghost `Repr` the program maintains, and non-aliasing a fact to prove ([dafny §5](../languages/dafny/memory.md#frames-instead-of-ownership)); F*'s Low\* does the same with `modifies` and `loc_disjoint`. The variants: Pulse lets pointers alias freely but splits **permissions**, so two names may share read access and a write needs the whole 1.0 ([fstar §5](../languages/fstar/memory.md#pulse-aliases-are-free-permissions-are-not)); P makes aliasing impossible by deep-copying every transfer, without Hylo's projections or Swift's counts ([p §5](../languages/p/memory.md#5-aliasing-sharing-and-mutation)).

```dafny
// Dafny (real, Reference Manual §7.1.6): the frame is a set of objects, not a type
class C {
  var next: C?
  var value: int
  method M()
    modifies next   // may modify this.next.next and this.next.value, but NOT this.next
  { ... }
}
```

```pulse
// F* Pulse (real, PulseTutorial.Ref.fst): an alias is fine; the permission is halved between the two names
fn alias_ref u#a (#a: Type u#a) #p (r:ref a)
requires pts_to r #p 'v
returns s:ref a
ensures pts_to r #(p /. 2.0R) 'v ** pts_to s #(p /. 2.0R) 'v ** pure (r == s)
{ share r; r }
```

Hylo replaces returned references with **projections**: a `subscript` is a yield-once coroutine that lends a part (even one not stored anywhere) for the caller's use and resumes afterwards, so a view never outlives its source and needs no lifetime annotation:

```hylo
// Hylo (real, hylo-new Docs/SubscriptDecomposition.md; Implemented)
subscript bit(i: Int, of n: inout Int) inout -> Bool {
  let m = 1 << i
  let b = n & m != 0
  yield b
  &n = if b { n | m } else { n & ~m }
}
```

Move gets a similar guarantee by making references second-class: a reference is "a rooted path of fields", never stored in a struct or in storage, so "non-reference values and the global storage are always tree-shaped" ([move §5](../languages/move/memory.md#5-aliasing-sharing-and-mutation)). SPARK states its rule as non-interference: "an assignment to a variable in SPARK cannot change the value of another variable" ([spark §5](../languages/spark/memory.md#5-aliasing-sharing-and-mutation)).

Batch C mostly adds to the "invisible because immutable" answer (Ur/Web, Elixir, Links, PureScript, CUE, Nix), with one twist, plus one variant and two more unchecked languages. The twist: Elixir's sharing is invisible inside a process and **lost** at its boundary: a send, a `spawn` argument or an ETS insert flattens the term, so the guide's 22-word value arrives as 4,094 words ([elixir §5](../languages/elixir/memory.md#5-aliasing-sharing-and-mutation)). The variant: Flix types mutation without restricting aliasing: `Read[r]`/`Write[r]` say which region a function may touch, which the Flix page calls "a frame condition … not an aliasing guarantee: two `Ref`s in the same region may alias" ([flix §5](../languages/flix/memory.md#5-aliasing-sharing-and-mutation)). Julia and Terra are unchecked: arguments are passed by sharing, and in Julia a `!` suffix is the only marker of mutation.

In-place update of a value the source treats as immutable is where the models diverge most:

```lean
-- Lean 4 (real, manual "Maps and Sets"): run-time uniqueness; the same API, two costs
def addAlias (aliases : HashMap String (Array String)) (key value : String) :=
  let prior := aliases.getD key #[]
  aliases.insert key (prior.push value)          -- the map still holds `prior`: push copies it

def addAlias'' (aliases : HashMap String (Array String)) (key value : String) :=
  aliases.alter key fun prior? =>
    some ((prior?.getD #[]).push value)          -- one reference: push is in place
```

```ship
// Ship (real, uniqueness): static uniqueness, silent fallback to a copy
fn double_copy(scores: Std.Array(Int)): Std.Array(Int) effects [] errors [] =
  Std.Array.map(scores, f = fn(x) { x * 2 });   // aliased: copies
#expect.allocates({ piped := transform_scores(owned); 0 }, heap: 0),
```

```python
# Bend 2 (real, guide): the array has one owner, so a write overwrites the slot
a = [0 : U32*8n] # new array with 8 copies of 0
a[5] <- 42       # performs an in-place rewrite
```

```vi
// Vine (real, sub_min.vi): mutation is rewiring a place; no second list exists
for &val in list.iter_ref() {
  val -= min;
}
```

```blood
// Blood (Real: std/mem.blood): no reference values; move out of a place by swapping something in
/// Put `value` in `place` and return its previous contents, even for a linear value.
pub fn std.mem.replace<T: std.Storable + ?Discard>(mut place: T, move value: T) -> T {
    let old: T = move place
    place = move value
    old
}
```

```scala
// Scala 3 (real, separation-checking): build mutably, publish immutably, no copy
val f: IArr[String] =
  val a = Arr[String](2)
  a(0) = "hello"
  freeze(a)                  // def freeze(@internal.consume x: Mutable | Array[?]): x.type
```

```python
# Python / pandas 3 (real, migration guide): copy-on-write; a uniqueness test via weakrefs
In [25]: df = df.reset_index(drop=True)       # old df dies here: the new one is unique
In [26]: df.iloc[0, 0] = 100                  # no copy
```

```ts
// TS + effect (real, internal/hashMap.ts, abridged): a runtime "editable" flag inside HashMap.mutate
const edit = impl._editable ? impl._edit : NaN
if (impl._editable) { impl._root = newRoot; if (added.value) impl._size++; return self }   // in place
```

```unison
-- Unison (real, base 8.3.1): zero-copy freeze is documented undefined behaviour, not a type
mutable.Array.freeze! : mutable.Array g a ->{g} data.Array a   -- same memory
-- "Modifying the original array will result in undefined behavior."
```

| Mechanism | Who | Decided | Failure mode |
| --- | --- | --- | --- |
| Count = 1 test | Lean, [Koka](../languages/koka/memory.md#5-aliasing-sharing-and-mutation) (reuse tokens), [Swift CoW](../languages/swift/memory.md#copy-on-write-is-a-library-pattern-over-isknownuniquelyreferenced) (`isKnownUniquelyReferenced`), Effekt strings and byte arrays, Python (`str +=`, 3.15 JIT), pandas (weakref list); Batch B: F*'s [Cherry](../languages/fstar/memory.md#in-place-update-of-immutable-values-cherry) (strings, immutable arrays, record updates), Idris 2's [RefC](../languages/idris2/memory.md#refc-compiler-inserted-counts-eager-drops-run-time-reuse) (same-constructor reuse only) | Run time | Silent O(n) copy; a wrong uniqueness proof is a use-after-free (CPython gh-143401) |
| Uniqueness by construction (sole constructor hands the value to a linear continuation) | Idris 2 `Data.Linear.Array` (`newArray`), Haskell linear-base `Data.Array.Mutable.Linear` (`alloc`) | Compile time (linearity of the API) | None at run time; every API must be written this way; Idris's is `unsafePerformIO` over an `IOArray` underneath |
| Persistent array with rerooting | Rocq primitive arrays (`kernel/parray.ml`): `set` writes in place and turns the old version into a diff | Run time, by access pattern | Old versions become O(n) to read; one critical kernel bug from a mutation leaking through the structure |
| Uniqueness mode | Ship `@ unique`; OxCaml `@ unique` (type-checks, but in-place `overwrite_` is Alpha and **not compiled**: "Overwrite not implemented") | Compile time | Ship: silent copy for aliased receivers, explicit `*.Unique` APIs fail to compile instead. OxCaml: no reuse at all today |
| Exclusive borrow | Rattle and Rust `&mut`, Hylo `inout`, Swift `inout`/`MutableSpan`/`MutableRef`, SPARK anonymous `access T` borrows, Move `&mut`, Blood `mut` (no copy-on-write: Blood never copies implicitly, `.clone()` is explicit and O(N)), Scala `T^` | Compile time (Swift: run time for class and global storage) | Rejected program (Swift: trap) |
| Unique container type | Swift `UniqueArray`, `UniqueBox` (6.4) | Compile time | Two families of collections |
| Affine owner | Bend `Array`; ATS `@`-unfold + `fold@` on a linear node; Vale "linear style" (own-lending, Prototype tool for removing checks) | Compile time | Reads must thread the value back |
| Rewiring | Vine | By structure | None; sharing is a lazy copy |
| Run-time flag | effect `mutate`, Lean `markLinear` | Run time | Editable map can leak out of the callback; marks lost by `deepCopy` |
| Unchecked | Zig, C#, TS, Wing, Unison `freeze!`, Effekt arrays; Batch B: Haskell `unsafeFreeze`, Racket mutable vectors; Batch C: Julia (`!` functions, views), Terra, PureScript `unsafeThaw`/`unsafeFreeze` | — | Aliases see writes, or UB |
| Compiler-proved unshared, no annotation, no count | Elixir: OTP 27's destructive update of tuples and records proved dead by alias analysis; binary append reuses spare capacity, with a run-time "is this the latest version" check that copies otherwise | Compile time (tuples); run time (binaries) | Unpredictable: no way to require it ([elixir §6](../languages/elixir/memory.md#6-linearity-affinity-uniqueness-in-the-types)) |
| Copy once, then mutate the private copy | PureScript `Record.Builder` (safe "because intermediate states can't be observed"); `ST` arrays via `thaw`/`withArray`; Flix's idiom of converting to a region-local array and back | Compile time (the copy is in the API) | One copy per batch, not per update; values inside are still immutable (each record in `ST` still allocates) |
| Frames proved by SMT | Dafny arrays and objects (`modifies`), F* Low\* buffers (`modifies`, `loc_disjoint`) | Compile time (prover) | Rejected proof; errors often surface as an unrelated postcondition failure (Dafny) |
| Never in place | Dafny values (`s[i := v]` clones on every backend), Haskell immutable data (no counts), Racket lists, Agda, P function arguments (cloned on entry); Batch C: Ur/Web (no arrays), Links, CUE, Flix's immutable lists (`List.map` builds the list twice), Julia's immutable structs (a new value, free when inline), Nix (`//` copies the attribute array; Snix suggests Lean/Koka-style counts as the fix) | — | O(n) per update; Dafny's IronFleet idiom is to rewrite into arrays as a second stage; Nix folds with `//` go quadratic |

Python's page adds a static reading of fifteen years of dataframe history: views are borrows, copy-on-write is a uniqueness test, read-only flags are capabilities, and Arrow/DLPack release callbacks are affine protocols enforced by nulling a pointer ([python §19](../languages/python/memory.md#19-takeaways-as-options)). That list is the input to [§5](#5-cross-cutting-requirements-from-our-other-research)'s dataframe row.

Batch C adds the other large array ecosystem, and it chose the opposite default. In Julia a basic slice **copies** and `view`/`@views` aliases; NumPy's basic slice is a view; pandas 3 behaves as a copy, lazily, by copy-on-write ([julia arrays-and-dataframes §2](../languages/julia/arrays-and-dataframes.md#2-copies-views-and-aliasing)):

| | NumPy | pandas 3 (Copy-on-Write) | Julia |
| --- | --- | --- | --- |
| Basic slice `a[1:5]` | View | Behaves as a copy, lazily | **Copy** |
| Explicit alias | — | Not exposed | `view`, `@views` |
| Fancy/boolean index | Copy | Copy | Copy (`view` with a mask also works) |
| Write through alias visible | Yes | No | Yes |

```julia
# Julia (real, manual "Performance tips"): the copy is the default, the view is opt-in
julia> @time fcopy(x);      # sum(x[2:end-1])
  0.003051 seconds (3 allocations: 7.629 MB)
julia> @time fview(x);      # @views sum(x[2:end-1])
  0.001020 seconds (1 allocation: 16 bytes)
```

Nothing in Julia's types says two arrays alias; broadcasting checks overlap at run time (`Base.mightalias`) and copies an argument that overlaps its destination. Its column storage is what Python's Arrow buffers are: a `DataFrame` is a vector of column vectors, missing values are an inline tag byte per element, and `df[!, :A]` returns the column itself while `df[:, :A]` copies. *(analysis)* Between them, the two ecosystems show the three defaults a typed dataframe can pick (alias, copy eagerly, copy lazily on write) and that none of them is checked statically; Julia's page lists aliasing among the features "a static version would need" ([§8](../languages/julia/arrays-and-dataframes.md#8-what-static-typing-of-these-dsls-would-need)).

### 3.5 Linearity, affinity, uniqueness in the types

Definitions are in the primer ([§5](../memory-concepts.md#5-substructural-types), [§5.2](../memory-concepts.md#52-uniqueness-types-vs-linear-types-clean)): linear = exactly once, affine = at most once, unique = no other reference exists now. Twenty-five of the forty-two languages have none of these in types: TS, Lean, Unison, Zig, Python, Wing, C# (whose stack-only `ref struct` kind restricts where a value is stored, not how often it is used), Koka (uniqueness is a run-time count; `fip` is a per-function syntactic check, "we do not use a linear type system", FP² §2.2) and Effekt (capture sets restrict where a value goes, not how often it is used); and from Batch B, Agda (erasure only; a linear quantity exists unexposed), Rocq (substructural reasoning lives in Iris and RustBelt, not Gallina's types), F* (dropped affine types in 2015; Pulse puts ownership in a logic), mainline Dafny (frames), Cedar, TLA+/Quint (only "each variable assigned exactly once per step"), P (its `move`/`swap` annotations were removed) and Racket; and from Batch C, Ur/Web, Elixir (uniqueness is inferred inside the compiler, never stated), Julia, Terra (its RAII proposal adds moves, unmerged), Nix, CUE, PureScript and Flix. PureScript's `ST` and Flix's regions confine *where* a mutable value may go, by a rigid type variable as Haskell's `runST` does, not how often it is used. Links is the one Batch C language with linearity in its types: session channels are linear by subkinding, and control-flow linearity marks continuations that may run at most once ([§3.9](#39-effects-continuations-and-async)).

Batch A shows four more ways to put the discipline in the source. Move puts it on the **type**, by abilities: a struct with none of `copy`, `drop`, `store`, `key` is linear, and only its own module may destroy it:

```move
// Move (real, Sui Move Book, "Hot Potato")
public struct Request {}                         // no abilities: a "hot potato"
public fun new_request(): Request { Request {} }
public fun confirm_request(request: Request) {
    let Request {} = request;                    // the only way to get rid of it
}
```

Hylo puts it on a **trait conformance**: a type that does not conform to `Deinitializable` gets no implicit drop, so every path must consume it:

```text
Hylo (real, hylo-new negative/impossible-implicit-deinit.hylo; Implemented)
  var s = S(x: ())
  if true { s.destroy() }
error: no given instance of 'Deinitializable<S>' in this scope
```

Swift puts it on **suppressible defaults**: every type is implicitly `Copyable` and `Escapable`, and `~Copyable` / `~Escapable` (and, if SE-0571 is accepted, `~Deinitable`) remove a default per type and per generic parameter. ATS puts it on the **sort** (`vt@ype` is linear, `t@ype` is not) and adds linear proofs of memory, `a @ l`, that the program threads through every pointer access ([§3.13](#313-proofs-and-erasure)).

Batch B adds the two placements the primer used to cover alone. Idris 2 puts it on the **binder** (QTT), and the page's key memory fact is that `1` is linear, not unique: it promises how the function will use `x`, not that nobody else holds it, so a function taking `(1 xs : List a)` cannot mutate `xs` in place. Uniqueness comes only from an API whose sole constructor hands the value to a linear continuation ([idris2 §6](../languages/idris2/memory.md#linear-not-unique-and-not-affine)):

```idris
-- Idris 2 (real, libs/contrib/Data/Linear/Array.idr, abridged): uniqueness by construction, not by quantity 1
interface Array arr => MArray arr where
  newArray : (size : Int) -> (1 _ : (1 _ : arr t) -> a) -> a
  write : (1 _ : arr t) -> Int -> t -> Res Bool (const (arr t))
MArray LinArray where
  newArray size k = k (MkLinArray (unsafePerformIO (newArray size)))   -- an IOArray underneath
```

Haskell puts it on the **arrow** (`a %1 -> b`), erased before code generation; linear-base uses it both for in-place arrays and to free memory *outside* the GC heap by hand ([haskell §6](../languages/haskell/memory.md#what-linearity-is-used-for)):

```haskell
-- Haskell linear-base (real, Foreign.Marshal.Pure docs): malloc'd boxes in a pool, freed once by deconstruct
withPool    :: Movable b => (Pool %1 -> b) %1 -> b
alloc       :: Representable a => a %1 -> Pool %1 -> Box a
deconstruct :: Representable a => Box a %1 -> a
-- "Values discarded explicitly don't need to be managed by the garbage collector (GC)"
```

A research fork of Dafny put `linear` and `shared` **modes** on variables, parameters, fields and sequence elements, checked "with no SMT solving", beside the dynamic frames it kept for aliased data ([dafny §6](../languages/dafny/memory.md#6-linearity-affinity-uniqueness-in-the-types)):

```dafny
// Linear Dafny (real, VeriBetrKV Figure 2, abridged)
function method seq_set<A>(linear s1:seq<A>, i:uint64, a:A) : (linear s2:seq<A>)
  linear var l2:seq<uint64> := l;      // ok: consumes l
  linear var l3:seq<uint64> := l;      // error: l already consumed
  l2 := seq_set(l2, 10, 20);           // ok: consumes l2, then restores l2
  seq_free(l2);                        // ok: consumes l2
```

```rattle
// Rattle (real, GUIDE.md): kind decided by trait impls; linear is the default
// - Linear (the default): A value must be consumed exactly once, so letting it go out of scope is an error.
// - Drop: These types are affine, like most Rust types, so a value may go out of scope.
// - Copy: A value may go out of scope too, and it can be duplicated freely with a memcpy.
struct Lent<'a>(&'a u8);
impl Copy for Lent<'static> {}          // Copy at 'static, linear at any other lifetime
```

```vi
// Vine (real, docs): flexibility = which of Fork/Drop exist, resolved like any trait
pub struct* Named[T](String, T);      // derives Fork/Drop when T has them
fn lots_of[T*](value: T, length: N32) -> List[T] { ... }   // ≡ [T; Fork[T], Drop[T]]
let called_at_most_once = fn? (...) { ... };
```

```python
# Bend 2 (real, guide): a quantity per binder, capped by the type's kind
# -A: erased (gone at runtime)
#  n: affine (used at most once)
# +x: reusable (requires A to be Data)
def replicate(-A: Data, n: Nat, +x: A) -> List<A>:
```

```ship
// Ship (real, uniqueness): three mode axes; unannotated defaults keep old code working
fn run_once(work: (fn() -> String) @ once): String = work();
```

```scala
// Scala 3 (real, separation-checking): consume = the caller may not use it again (affine)
def incr(consume a: Ref^): Ref^ =
  a.set(a.get + 1)
  a
val a5 = incr(a1)    // error
```

```blood
// Blood (Real: std/copy.blood): "can it be dropped?" is a structural trait; ?Discard admits linear types
/// A scope may drop a value of `T: std.Discard`: every type but a `linear` one and whatever holds
/// one. On `fn`, `trait` and `impl` headers, unmarked `<T>` carries the bound implicitly and
/// `<T: ?Discard>` relaxes it so the body must consume each `T`. …
@prelude pub trait std.Discard {}

// Blood (Real: anomalyco/crypt libs/relay/link.blood @c526fb6): a connection whose closing matters
/// One connection to the service. Linear: every path ends in `close` (a caller writes
/// `defer relay.close(move link)` once it has one).
pub linear struct Link {
    client: ws.WsClient
    session: Session
}
```

| Language | Disciplines | Spelled | Default | Polymorphic over it? | Inferred? |
| --- | --- | --- | --- | --- | --- |
| Rattle | Linear / affine (`Drop`) / unrestricted (`Copy`) | Trait impls; `#[derive(Drop)]`, `T: Drop` bounds | Linear | Via trait bounds; kind can depend on a lifetime | Kinds no; borrows yes |
| Vine | Linear / affine `?` / relevant `+` / unrestricted `*` | Flex marks = `Fork`/`Drop` impls | Linear | Yes, ordinary trait resolution | Locals yes |
| Bend 2 | Erased `-` / affine / copyable `+` (only `Data`) | Binder quantities + kinds `Kind(&n)` | Affine | Yes: `List<a, A: Kind(a)>` | No (share/borrow for counts only) |
| Blood | Unrestricted (`Copy`) / affine / linear; thread-crossing kinds `Portable` / `Shareable`; `Storable` (owns everything it reaches) | `@derive(Copy)`, `linear`, `?Discard`; the structural traits are "met by its parts, never by an impl" (Real) | Affine | Yes, through `?Discard` (e.g. `Shared.release_with<T: ?Discard …>`, Real) | Derived from parts, not inferred per use |
| Ship | Locality, linearity (`@ once`), uniqueness (`@ unique`) | Modes `@ m`, `mode 'm` | `@ aliased`, `@ many` | Yes: `mode 'm` binders | Mostly |
| Scala | Capture sets, exclusive vs read-only, `consume` (affine), `fresh` | `T^`, `.rd`, `consume`, `update def` | Off (experimental) | Through `=>` and capture parameters | Locals and closures |
| C# | Stack-only kind (`ref struct`), `scoped` | Kind + one keyword | Heap-able | `allows ref struct` (opt-in per declaration) | From declaration form |
| Lean | None in types; `markLinear` at run time; uniqueness annotations on the FRO roadmap for 2027; third-party `lean-unique` | — | — | — | — |
| Rust | Affine (every non-`Copy` type), unrestricted (`Copy`), unique (`&mut`); no linear | `Copy`/`Clone` derives, `&mut` | Affine | No: `iter`/`iter_mut`/`into_iter` written separately | Lifetimes in bodies, closure capture modes |
| Swift | Affine (`~Copyable`), non-escaping (`~Escapable`); linear `@once` closures proposed (SE-0571) | Suppressed protocols, `borrowing`/`consuming`/`consume` | Copyable, escapable | Yes: `<T: ~Copyable>`, conditional `Copyable` | Copyable code yes; `~Copyable` parameters must be annotated |
| Hylo | Movable / copyable (explicit `.copy()`) / must-consume (no `Deinitializable`) / immovable | Trait conformances, synthesized | Nothing until a struct conforms | Yes, ordinary trait constraints | Conventions default to `let`; copies never inferred |
| Vale | Affine with auto-`drop` by default; linear by withholding `drop` (`linear`, Implemented on main) | `#!DeriveStructDrop` / `linear` | Affine | Ownership as a generic parameter (extent unverified) | — |
| OxCaml | Locality, uniqueness, affinity (`once`), contention, portability, yielding, … | Modes `@ m`, modalities `@@ m`, kinds | Legacy (`global`, `aliased`, `many`, …) | Alpha only (inference, no syntax); `ppx_template` duplicates | Within a file |
| ATS | Linear (`vtype`/`vt@ype`, views) / non-linear | Sorts; `!T`, `!T >> U`, `&T >> U` per argument | Non-linear | Yes: `vt@ype` templates accept both | No (per-argument annotations) |
| Move | Linear (no abilities), affine (`drop`), relevant (`copy` only), unrestricted | `has copy, drop, store, key` on each struct | Linear | Constraints `T: copy + drop`; closures' abilities from their captures | `move`/`copy` at uses |
| SPARK | Owning access values affine with a must-free proof obligation (effectively linear); scoped borrow and observe | The kind of access type; `Annotate => (GNATprove, Ownership, "Needs_Reclamation")` | Owning pointers move | No | Inferred from the target's access type |
| Koka, Effekt | None in types (Koka: `fip` checks and `linear effect`; Effekt: capture sets) | — | — | — | — |
| Idris 2 | Erased `0` / linear `1` (must use, not unique) / unrestricted ω | Quantity on every binder | ω for explicit binders, 0 for implicitly bound names | No ("None. `id : (1 _ : a) -> a` cannot be passed to `map`") | No; holes display quantities |
| Haskell | Linear arrows; multiplicity polymorphism "incomplete and experimental"; unlifted/unboxed kinds | `a %1 -> b`, `%m` | Unrestricted | `%m` (experimental) | "always declared, never inferred" |
| Agda | Erased `@0` / unrestricted `@ω` (a `Quantity1` exists in the compiler, not exposed); irrelevance `.` | Binder attributes | ω (implicits not erased by default) | No | No (forcing erases some indices automatically) |
| Linear Dafny (fork, not merged) | `linear` (exactly once), `shared` (temporary borrow); ordinary data beside it | Modes on variables, parameters, fields, sequence elements | Ordinary | — | No |
| F* Pulse | None in types; affine resources (`slprop`) in pre/postconditions, fractional permissions, exact accounting at exits | `pts_to r #p v`, `**`, `share`/`gather` | Full permission 1.0 | Over `slprop` and permissions (ordinary values) | Frames yes; `fold`/`unfold` "currently very manual" |
| Links | Linear (session endpoints, `End` since 0.9) / unlimited; control-flow linearity on effect rows (opt-in flag) | Kinds (`a::Any` vs `a`), `linfun`, `-@`; `xlin`, `lindo`, `=@` | Unlimited | Yes: `a::Any` admits linear instantiation ("any unlimited type can be used linearly, but not vice versa") | Unlimited by default; linear functions annotated where they matter |
| PureScript, Flix | None; a rank-2 or rigid region variable confines mutable cells to a scope (`ST h`, `region rc { }`) | `ST h`, `STRef h a`; `Region[r]`, `Read[r]`, `Write[r]` | — | Over regions | Flix: effects inferred, but signatures must state them exactly |

Note the distinction Bend's own checker draws against [QTT](../memory-concepts.md#54-idris-2-quantitative-type-theory): "a Lone Data value may enter a + binder … QTT forbids this: a 1 never becomes an ω". Bend calls this "certify-once" and pays with a narrower subject-reduction theorem.

*(analysis)* Batch B sharpens what "a quantity on binders" buys for memory. In Idris 2 it buys **erasure** guaranteed by the checker (the author ranks it "the most valuable user-visible new feature enabled by QTT") and **protocols**, but not reuse: quantity `1` is not uniqueness, it is dropped before code generation, and RefC's reuse comes from counts. Agda shows the same machinery with only the erasure half exposed, after years of an unfinished `Quantity1`. The research answer to "linearity *and* uniqueness" that both pages cite is a second annotation or a mode system (Granule's "Entente Cordiale", Koka's FP²), which is how OxCaml and Ship already separate `once` from `unique`.

### 3.6 Closures

A closure is a function plus captured values. Every model in the inputs that has neither a tracing GC nor general RC restricts closures somewhere ([primer §12.1](../memory-concepts.md#121-closures)); the GC and RC languages restrict nothing and pay in hidden retention. Blood sits between the two: a closure *literal* is second-class (a call argument that lives in the caller's frame and may capture by view), while a closure that must be kept becomes a `fn(T) -> R` value whose captures are copied, probably into a reference-counted heap cell (Verified IR `@__blood_cell_alloc` for `fn` environments; counting Inferred, medium). So RC appears in Blood exactly where closures need to outlive a frame. Batch A confirms the pattern: Rust's closure kinds (`Fn`/`FnMut`/`FnOnce`) and its `'static` bound on spawned closures, Hylo's projection captures that cannot outlive their source, ATS's four function kinds (envless, GC'd `cloref`, linear `cloptr`, stack `lam@`), Move's two closure forms, and SPARK, which has no closures at all. Swift (ARC) and Koka (Perceus) restrict nothing and pay in counts. Batch B confirms it again from the other side: the GC-free tiers of F* restrict closures (Low\* and KaRaMeL have none, "Local closures are not supported, as they do not have a natural compilation scheme to C"; Pulse's C closures are boxed and freed by hand), and so does P, which has no function values. Cherry and Idris 2's RefC count closures like any cell. Batch C confirms it a third time, from two directions. Ur/Web, which has neither a GC nor RC on its server, has no run-time closures there at all: higher-order calls are specialised to their function arguments, free variables become parameters, and "a program that needs a closure value at run time does not compile" ("Anonymous function remains at code generation"); the same function compiles on the browser, which has a GC ([urweb §7](../languages/urweb/memory.md#7-closures)). Terra has no closures in the object language, only *staged* ones whose environment is fixed when the meta-language generates the function, so they can be saved in an object file; a run-time environment is a hand-built struct nobody tracks ([terra §7](../languages/terra/memory.md#7-closures)). Julia, a GC language, shows the hidden cost that unrestricted closures still have: a captured variable that is ever reassigned is moved into a heap `Core.Box` of type `Any`, silently ([julia §7](../languages/julia/memory.md#7-closures)).

Pulse shows a split no earlier language has: a closure captures only **values** (pointers), and the ownership it needs travels in each call's precondition, so "how often may this be called" is a property of the specification, not the closure ([fstar §7](../languages/fstar/memory.md#7-closures)):

```pulse
// F* Pulse (real, PulseTutorial.HigherOrder.fst, abridged)
fn new_counter ()
returns c:ctr
ensures c.inv 0
{
    let x = alloc 0;
    fn next (i:erased int)              // captures the pointer x ...
    requires pts_to x i                 // ... but ownership comes in through the precondition
    returns j:int
    ensures pts_to x (i + 1)
    { let j = !x; x := j + 1; j };
    fn destroy (i:erased int) requires pts_to x i { free x };
    ...
}
```

Agda adds a closure cost that erasure removes: without `@0` on an index, `foldl` wraps the step function in a new closure per element, which the manual calls "a terrible space leak" ([agda §7](../languages/agda/memory.md#7-closures)). Haskell's characteristic leak is the same shape: a thunk is a closure, and one that captured a large structure to compute a small result keeps the structure until forced.

Two Batch A closure designs bear directly on shipped closures. Aptos Move function values derive a closure's abilities from its captures, so a closure that captures a linear value is itself linear, and only closures over named persistent functions with storable captures may be stored (and then serialized as function identity plus the captured values):

```move
// Move (real, Aptos Move Book, "Functions")
struct S(u64); // cannot be copied or dropped
let s = S(1);
let add = |y| { let S(x) = s; x + y }; // s will be moved into the closure
assert!(add(2) == 3)
```

Batch C adds two shipped-closure formats from production runtimes. The BEAM sends a local fun as a *reference to code* plus its captured terms, with the code named by a hash of its whole module; Links sends a suspended server computation to the browser as its frames, each a code id plus local variables ([elixir runtime §5](../languages/elixir/runtime.md#5-distribution-and-what-a-serialized-closure-is), [links tiers §4.1](../languages/links/tiers.md#41-what-a-serialised-continuation-contains)):

```text
Elixir/BEAM (real, erl_ext_dist.md): a fun on the wire
NEW_FUN_EXT | 112 | Size | Arity | Uniq | Index | NumFree | Module | OldIndex | OldUniq | Pid | Free Vars |
- Uniq   - The 16 bytes MD5 of the significant parts of the Beam file.
- Free vars - NumFree number of terms, each one encoded according to its type.
```

```ocaml
(* Links (real, core/serialisation.ml): a continuation frame is a code id plus its locals; globals reattach on load *)
type compressed_t = Ir.var * E.compressed_t       (* a frame: code id + locals *)
```

Both lose sharing on the way (the BEAM flattens terms; Links copies through `Marshal`), and both name code in a way a redeploy breaks: editing any function of a BEAM module invalidates every closure of that module, and a Links frame names an IR variable id that a recompile may renumber ([links tiers §4.3](../languages/links/tiers.md#43-versions-and-redeploys)).

Effekt makes functions second-class by default and records what a first-class (boxed) one captured; a box whose capture set outlives its handler is rejected:

```text
Effekt (real, examples/neg/lambdas/capability_closure.check)
[error] capability_closure.effekt:14:17: Capture Get escapes through type () => Int at {Get}
        inferred as return type of operation get. [wellformedness]
```

```python
# Bend 2 (real, BendTT §6): closures are affine, so plain map is rejected
def map(f: Nat -> Nat, l: List<Nat>) -> List<Nat>:
  match l:
    case Con{h, t}:
      Con{f(h), map(f, t)}
# - expected : f
# - observed : f (consumed more than once)
```

```ship
// Ship (real, uniqueness): a closure that consumes a unique capture must be @ once
fn run_many(f: fn(): String): String = f() ++ f();
fn bad_capture(): String {
  let b = Std.String.Buf.new();
  run_many(fn() { Std.String.Buf.take(b) })
}
// error: cannot satisfy `@ unique`: `b` is `@ aliased`
//   (captured by a `@ many` closure (which may run more than once); mark the closure `@ once`)
```

```vi
// Vine (real, tests/programs/sort.vi): fn* may be called any number of times; captures are places
let list = List::from_fn(len, fn* () {
  i += 1;
  (rng.gen_n32() % 100, i)
});
```

```lean
-- Lean 4 (sketch): no restriction, but a capture shared by the closure is never unique
def mkAppender (buf : Array Nat) : Nat → Array Nat :=
  fun x => buf.push x          -- each call: the closure still owns buf, so push copies buf every time
```

```blood
// Blood (Real: std/sync/shared.blood): a closure parameter's type says what its result may borrow
/// Borrows `T` in place for `f` (zero copies, zero COW, `T` stays at its heap address).
/// `from { f }` rejects views borrowed from `T` escaping the closure at check time.
pub fn Shared.with<T: ?Discard + std.Portable + std.Shareable, R>(s: Shared<T>, f: |T| -> R from { f }) -> R {
```

```text
Blood (Verified: compiler strings)
a closure is second-class: pass a closure literal directly as a call argument (such as `|x| { my_fn(x) }`
  or `|a| -> u64 { a + 1 }`) rather than storing a closure or passing a generic/effectful/fallible named `fn` directly
pass the closure as a call argument, or keep it as a `fn(T) -> R` value, which copies its captures
a stack closure capture moves a buffer owner by value: every call would drop its handle words
```

```zig
// Zig (sketch): no closures; a nested function sees only comptime values
fn makeAdderRt(n: i32) *const fn (i32) i32 {
    return struct {
        fn add(x: i32) i32 { return x + n; }   // compile error: cannot capture runtime `n`
    }.add;
}
```

| Language | Captures | Lives | Call twice | Copy | Send elsewhere |
| --- | --- | --- | --- | --- | --- |
| TS + effect | Bindings, shared context per scope | Heap | Yes | Reference | Not structured-cloneable; effect values re-run |
| Lean | Owned references | Heap object | Yes; mutating a capture copies each call | Count | Yes (marked thread-shared) |
| Rattle | Borrow or `move`; `Fn`/`FnMut`/`FnOnce` | Frame or heap | `Fn`: yes; linear capture ⇒ linear closure | Per traits | By `Send`; contracts on closures |
| Bend 2 | Moved into a node | Heap, freed on apply | **No** (affine); `~f` templates or `+k` loops | Never | By move across parallel lets |
| Vine | Places (mutable, threaded) | Net | `fn+`/`fn*` only | Forks captures, in sequence *(unverified)* | No threads |
| Blood | Literal: by view (a `move` of a buffer owner into a stack closure is refused). `fn(T) -> R` value: copies of the captures | Literal: caller's frame. `fn` value: heap cell via `@__blood_cell_alloc` (Verified), counted (Inferred, medium) | Literal: yes, as a call argument; a `fn` value whose captures were moved in: Unknown (copied captures suggest yes, Inferred, medium) | Literal: cannot be stored. `fn` value: can be passed and kept (the UI library still avoids keeping one) | A `fork` body may borrow `Shareable` captures; values moved across threads must be `Portable` |
| Unison | Values by pointer | GHC heap | Yes | Pointer | **Yes, serialized by hash**; fails on "foreign value" |
| Ship | GC'd value with modes | Heap or stack (`@ local`) | `@ many` default; `@ once` once | Yes | `@ shared` closures cross domains; never serialized |
| Zig | None (context struct + args tuple) | Explicit | Yes | Bytes | `io.async` copies the args tuple; pointers inside unchecked |
| Scala | Captured `var`s boxed | Heap | Yes | Reference | Checked by capture set (`any.except[Control]`) |
| Python | Variables in shared cells | Heap | Yes | Reference | `pickle` refuses lambdas (general knowledge) |
| C# | Display class per scope | Heap (.NET 10 may stack-allocate the delegate) | Yes | Reference | Yes; spans cannot be captured (CS4013) |
| Wing | Preflight: by reference. Inflight-from-preflight: **copy** of data, client for resources | Bundled per host | Yes | — | Only by being lifted into a host bundle |
| Rust | Places (disjoint fields since 2021) by `&`, `&mut` or value; `move` forces value | A struct on the frame; `Box<dyn Fn>` when stored | `Fn`/`FnMut` yes; `FnOnce` once | When its captures are `Clone`/`Copy` | `thread::spawn` needs `Send + 'static`; never serialized |
| Swift | `var`s by reference (counted heap box when escaping); `let`s and capture lists copied | Escaping: counted heap context; non-escaping: stack possible | Yes | Reference (retain) | `@Sendable` or `sending`; not serializable |
| Hylo | `let`/`inout` captures are projections; `sink` captures (explicit list) owned | Environment type in the closure type `[E](A) -> B`, inline | Yes for `let` closures; `inout` closures marked `&f()` | If the environment is `Copyable` | Only sink-captured closures can escape; lambdas not yet compiled in `hylo-new` |
| Vale | Can write enclosing locals; mechanism undocumented | Unverified | Yes (borrowed `&F`) | — | No |
| Koka | Counted references to captures | Heap block | Yes; each call dups the captures | Count | Not serializable |
| OxCaml | Modes follow captures: a local capture makes it `local`, a consumed unique one `once` | Stack if `local`, else heap | `many` yes, `once` no | Pointer | Needs `portable`; `Marshal` with `Closures` to identical binaries only |
| ATS | Envless, `cloref` (GC), `cloptr` (linear heap), `lam@` (stack) | Per kind | Yes (`cloptr` borrowed with `!f`) | `cloptr` and stack closures no | Threads take linear closures; not serialized |
| Move | Sui: lambdas expanded by `macro fun` (may capture `&mut`). Aptos: values only, moved or copied; no references | Expanded inline / a VM value | Only if its type has `copy` | Abilities = intersection of the captures' | **Aptos: stored and called by later transactions; serialized as function name + BCS of captures** |
| SPARK | None (no closures); nested subprograms read the parent frame | — | Access-to-subprogram values: yes | Yes | No; `Higher_Order_Specialization` re-verifies per argument |
| Effekt | Blocks: by reference to the defining scope, second-class. Boxes: capture set in the type | Boxed: counted `%Neg` object | Yes, always | Count | Tasks only with captures ⊆ `{io, async, global}`; no serialization |
| Idris 2 | Free variables; a local function sees linear variables at quantity 0 (must pass them explicitly) | Host closure (Chez/JS) or counted `Idris2_Closure` (RefC) | Yes, unless bound at quantity 1 | Reference / count | `fork` takes its action at quantity 1; not serializable |
| Agda, Rocq (extracted) | Host closures | GHC / JS / OCaml heap | Yes | Reference | No |
| F* | OCaml: GC closures. Cherry: counted cells, lambda-lifted, top-level ones immortal. Pulse: values only; permissions in specs. Low\*/KaRaMeL: none | Per tier; Pulse's C closure is one `malloc`ed header + environment, freed by `Closure.free` | Pulse: as often as the spec allows | Pulse: fractional `is_closure` permission | No tier ships closures |
| Dafny | Values; for references, the reference (so `reads` clauses on lambdas) | Target closure (`Rc<dyn Fn>` on Rust) | Yes; lambdas may not modify memory | Reference | No; `Send + Sync` with `--rust-sync` |
| Haskell | Pointers to free variables (often thunks) | GHC heap; PAP objects for partial application | Yes | Pointer | Only `StaticPtr` keys plus serializable data, between processes of the same binary; not compactable |
| Racket | Values; `set!`-assigned variables boxed and shared | Heap; many eliminated by the compiler | Yes | Reference | To threads yes; to places no; serialized only via `serial-lambda` or the web server's stateless language |
| P, Cedar, TLA+/Quint | None (P: no function values; Cedar: no functions; Quint: operators are not values) | — | — | — | — |
| Ur/Web | Server: none at run time (specialised away). Browser: JS closures | Server: nothing. Browser: heap; closures held by rendered HTML released when their `<dyn>` subtree is recomputed | Yes | — | Server → browser as an expression tree plus captured values; into a link or form URL as the target's arguments and free variables (functions, XML and blobs may not be captured) |
| Elixir | Captured values **copied** into the fun's environment (9–13 words + environment) | Process heap | Yes | Copied into a spawned process; large binaries shared by refcount | **Across nodes: module + index + MD5 of the defining module + captured terms**; the receiver must run the same module version, else `badfun` |
| Julia | A struct whose fields are the captures; a reassigned capture becomes a shared `Core.Box` | Inline if every capture is `isbits` and never reassigned, else heap | Yes | Shared, not copied, between tasks | `Serialization` writes the struct; code travels only for REPL-defined lambdas, otherwise by module and generated name |
| Terra | Staged: Lua values fixed at definition. Run time: none (a hand-built `{fn, env}` struct) | Machine code; the hand-built environment wherever it was allocated | Yes | A function pointer | Saved with `saveobj`, with any Lua-allocated aggregate baked in as a raw address |
| Flix | Free variables copied into fields of a JVM object; its effect type records region effects | JVM heap | Yes | Reference | Cannot escape its region if it captured region data; not serialized |
| Links | Code id + environment record (server); `{func, location, environment}` as JSON to the client | Host heap | Yes, unless it captured a linear value (`linfun`) | Reference | **The server's continuation is sent to the browser as Marshal + base64 frames** (code ids and locals); closures by code id; client closures by name or index |
| PureScript | JS closures by reference to immutable values; currying allocates intermediate closures | JS heap | Yes | Reference | No representation other than the engine's |
| Nix | The whole enclosing `Env` chain | Boehm heap | Yes | 16-byte `Value` copy | Never (`toJSON` fails on a function); what ships is a built program whose captures are store paths found by scanning |
| CUE | Experimental functions capture their literal's scope, memoised per call site | Go heap | Yes, may not recurse | — | Re-anchored at export so the output is self-contained |

### 3.7 Cyclic and shared data

Cycles separate the models cleanly: tracing GC collects them; RC leaks them; immutable eager data cannot form them; linear and affine data cannot form them either; ownership needs weak edges, indices or arenas. Batch A adds two exceptions and one restatement. Vale's non-owning generational references make back-edges ordinary code (the owner tree frees, a stale edge halts on use or a `&&` weak edge reads as empty). ATS can describe a cyclic or doubly linked shape as a linear proof over addresses, though its own library implements such structures with casts behind an abstract type ([ats §8](../languages/ats/memory.md#8-cyclic-and-shared-data)):

```ats
// ATS (real, book ch. 14): a list segment as a view; a circular buffer is two segments meeting at both ends
dataview slseg_v (a:t@ype+, addr(*beg*), addr(*end*), int(*length*)) =
  | {l:addr} slseg_v_nil (a, l, l, 0) of ()
  | {l_fst:agz}{l_nxt,l_end:addr}{n:nat}
    slseg_v_cons (a, l_fst, l_end, n+1) of ((a, ptr l_nxt) @ l_fst, slseg_v (a, l_nxt, l_end, n))
```

Hylo restates the arena answer as a modelling claim: "Who owns the contents of a doubly-linked list? The list itself of course! Crucially, a node owns neither its successor nor its predecessor" (Racordon 2025), and reports the index version an order of magnitude faster than a reference-based one in Swift ([hylo §8](../languages/hylo/memory.md#8-cyclic-and-shared-data)). SPARK turns the tree shape into a termination argument: "due to the Memory Ownership Policy of SPARK, the data-structures cannot contain cycles", so structural recursion over them terminates.

Batch B adds two facts about cycles. Under a tracing GC, laziness or a special form can build cycles out of *immutable* data (Haskell ties the knot; Racket's `shared` builds `'#0=(1 . #0#)`), which no RC language in the set can free. And the cost of *proving* cyclic structures varies by an order of magnitude with the logic: in F*'s Low\*, "a doubly-linked-list library took one team member more than six months", while Pulse's separation logic expresses one with a recursive predicate, a doubly linked list being "expressible safely in Pulse but not in Rust" (Everest perspectives, [fstar §8](../languages/fstar/memory.md#8-cyclic-and-shared-data)). Agda puts a dependent type on the arena answer: parent indices typed `Fin n` are in bounds by construction ([agda §18](../languages/agda/memory.md#3-tree-with-parent-pointers)).

Batch C adds two acyclic heaps used for what they buy. The BEAM's heap cannot contain a cycle, because an immutable term can only point to terms that existed before it, and that is why its generational collector needs neither cycle handling nor a write barrier ([elixir §8](../languages/elixir/memory.md#8-cyclic-and-shared-data)). The Nix store forbids reference cycles between store objects outright ("References other than a self-reference must not form a cycle"), while the Nix *language* builds cycles freely from laziness and `rec` and leaves them to Boehm; the module system's `config` is a fixed point, a cyclic graph of thunks. CUE rejects a structural cycle as an error. Ur/Web puts every parent link in SQL, where "freeing" a subtree is one `DELETE` with `ON DELETE CASCADE`:

```ur
(* Ur/Web (real, demo/tree.ur): the tree lives in the database; the heap never holds a cycle *)
table t : { Id : int, Parent : option int, Nam : string }
  PRIMARY KEY Id,
  CONSTRAINT F FOREIGN KEY Parent REFERENCES t (Id) ON DELETE CASCADE
```

```racket
;; Racket (real, Reference §3.11): an infinite immutable list, collected like any cycle
(require racket/shared)
(shared ([a (cons 1 a)]) a)      ; '#0=(1 . #0#)
```

```rattle
// Rattle (real, library/std/tests/knots): Rc cycles are allowed and leak; Weak breaks them
#[derive(Drop)]
pub struct Child {
    key: u32,
    next: Weak<Child>,
}
```

```lean
-- Lean 4 (sketch): pure data can't cycle, but an IO.Ref holding a closure over itself leaks
let r ← IO.mkRef (fun (_ : Unit) => (pure 0 : IO Nat))
r.set (fun _ => do let k ← r.get; k ())      -- heap: r → closure → r; never freed
```

```ship
// Ship (real, modules): the preferred graph is an arena whose ids are typed by the arena value
module struct Graph {
  fn add_node(self: t): self.Node = { let node = self.Node(self.size); self.size := self.size + 1; node };
  type self.Node = new Int;
  type t = { size: mut Int };
}
```

```blood
// Blood (Real: anomalyco/crypt libs/paper/model.blood @c526fb6, abridged): a tree with parent links as indices
@derive(Copy)
pub struct Node {
    tag: Tag
    /// `NO_NODE` for a root.
    parent: u32 = 4294967295
    /// One past the last descendant; `i + 1` for a leaf.
    end: u32 = 0
}
// in Document: nodes: Vec<Node>
```

```python
# Python (sketch): cycles are freed later by the collector; a weak parent frees the tree at once
self._parent = weakref.ref(parent) if parent else None   # does not keep parent alive
```

| Language | Parent pointers / graphs | Shared immutable data |
| --- | --- | --- |
| TS, Unison, Scala, C#, Wing | Plain references; GC collects cycles | Free: pass the reference |
| Ship | `mut` back-pointer (GC) or typed arena ids | Aliasing within a domain; `Std.Share.share` across |
| Python | Plain references, freed by cycle GC; `weakref` for prompt freeing | Every reader writes the refcount (breaks fork copy-on-write; `gc.freeze()`) |
| Lean | Arena of indices or zipper; `IO.Ref` cycles leak | One count per extra parent; global constants persistent (never unique) |
| Rattle | `Rc` + `Weak` + `RefCell`; proved `LinkedList`; typed `Id<Node>` indices | `&T` is `Copy`; `Arc` across threads |
| Bend 2 | Not expressible; `Array` arena of indices | `+` on a `Data` type: every node of that type counted |
| Vine | Not expressible; zipper, indices, or `~T` for "a value from later" | Sharing is a lazy copy; no persistent structures |
| Blood | Vectors of `@derive(Copy)` records with `u32` links (Crypt's HTML tree, Real); `std.arena.Arena<Id, T>` with typed ids (Real); psychoscript runs its own mark-sweep over ids (Real). Recursive enums live in RC cells, which cannot cycle because enums are immutable and no weak references were found (Inferred, medium) | Cloned; lent as a view; borrowed by `fork` tasks inside `scope`; or a linear `std.sync.Shared<T>` with explicit `share`/`release` |
| Zig | Plain pointers; free the whole structure with an arena | `[]const T`, liveness unchecked |
| OxCaml | GC collects cycles; `let rec` builds cyclic immutable values; local values cannot point into the heap's future | Free, and immutable data crosses contention and portability, so every domain reads it |
| Rust | `Rc` + `Weak` + `RefCell`, indices, `slotmap`, borrowing arenas, raw pointers; a strong cycle leaks silently | `&T` is `Copy`; `Arc`, `Rc::make_mut` for copy-on-write |
| Swift | `weak` (side table, reads `nil`) or `unowned` (traps after deinit) back-edges; no cycle collector | One count per holder, atomic |
| Hylo | Indices into a collection; nothing else in safe code | `let` projections within the owner's lifetime; otherwise copies (no RC, no CoW) |
| Vale | `&T` or `&&T` back-edges: natural | `imm` structs, reference-counted when > 32 bytes |
| Koka | Zippers (FP²: parent pointers "create many small cycles … which can never be in-place reused"); `ref` cycles leak, no weak refs | Counted per parent; persistent structures share subtrees |
| ATS | Dataviews over addresses (`slseg_v`); the library's `dllist` uses casts | Non-linear values (GC); library `refcnt`/`shared` over casts |
| Move | Impossible: no references in data, no recursive types; ids, `Table`, Sui object `ID`s | Sui frozen objects; Aptos resources read with `borrow_global` |
| SPARK | Impossible with plain access types; array indices, formal trees with cursors, `Auto_Reclaimed` with weak handles (cycles not verified), `Explicit_Reclamation` with a ghost memory map | Library-level constants; heap-allocated immutables need `Auto_Reclaimed.Immutable` |
| Effekt | JS/Chez: GC. LLVM: `ref` cycles leak; zippers or indices | Counted (LLVM) |
| Idris 2 | `IORef` parents; Chez collects, RefC leaks (no cycle detection) | Shared; on RefC each alias counts up to 65535, then immortal (never freed) |
| Agda, Rocq | Not as values; arenas (Agda: `Fin n` indices); Rocq coinductive values may be cyclic after extraction | Shared by pointer in the host |
| F* | Pure: impossible. OCaml refs: GC. Cherry refs: leak ("this is acceptable"). Low\*: possible, six months of proof. Pulse: representation predicates; library list has no whole-list destructor | Cherry globals persistent (count 0); Pulse fractional permissions and invariants |
| Dafny | Ordinary heap objects; proofs need ghost `Repr`/`Valid()`; GC targets collect, Rust/C++ leak (no `Weak` at the Dafny level) | Free (values immutable; a reference copy or an `Rc` bump) |
| Haskell | Tie the knot (immutable, not updatable in place) or `IORef`; GC collects | Free by pointer; work shared through thunks; CAFs retained |
| Racket | Ordinary, including immutable cycles via `shared`; weak and ephemeron tables for caches | Free by reference |
| P | Data cannot be cyclic (no references, no recursive types); maps keyed by ids. Machines may form any graph, never freed | None: each machine gets a copy, or a server machine owns the value |
| Cedar, TLA+/Quint | Cedar's entity hierarchy must be acyclic (rejected when the store is built); TLA+ graphs are functions over ids, nothing to free | Host-shared / `CONSTANT` |
| Ur/Web | Server: impossible (immutable, acyclic); SQL tables with parent keys. Browser: `source` cells, GC'd | Free within a request; start-up constants shared read-only across threads, never freed |
| Elixir | Impossible in terms; maps of ids, `:digraph` (ETS-backed, deleted explicitly), or a process per node; pids never keep a process alive | Within a process by pointer; across processes copied, except binaries (counted), literals and `persistent_term` |
| Julia | Mutable structs pointing at each other; GC collects; `WeakRef` for caches | By pointer; package-image objects never collected |
| Terra | Plain pointers; freeing walks the child edges by hand | Any memory several pointers reach; nothing marks it immutable |
| Flix | Mutable structs in a region (a parent is one more `mut` field); GC collects; no weak references in the library | By reference, no counts |
| PureScript, Links | Mutable cells (`Ref`) or ids into a map; Links: process ids, DOM ids, database keys | By reference within a heap; Links copies across tiers |
| Nix | Language: knot-tying with `rec`/laziness, collected by Boehm (Snix's `Rc` would leak it, unverified). Store: cycles forbidden | Language: by pointer. Store: one path shared by every closure that references it; `--optimise` hard-links identical files |
| CUE | Structural cycles are an error; graphs as id-keyed maps | Structure sharing in the evaluator, all-or-nothing |

### 3.8 Resources that are not memory

Files, sockets and locks are where "linear" earns its keep, because a GC never closes them on time and an affine value may be forgotten.

```vi
// Vine (real, root/IO/File.vi + tests/programs/file.vi): no Fork, no Drop: closing is checked
pub type File;                         // no Fork, no Drop
match missing_file {
  Ok(f) { f.close(&io) }               // leaving this out: `cannot drop File` at compile time
  Err(_) {}
}
```

```python
# Bend 2 (real, base.bend): affine handle returned beside every result, even on failure
def File.read(file: File, max: U32) ->
  IO(File & Result<&1, &1, U32 & String, String>):
# forgetting File.close compiles
```

```rattle
// Rattle (real, library/std/src/fs/file.rt, abridged): Drop closes; a ghost member tells proofs it did
impl<level l> Drop<l> for File logic l {
    ghost dropped = { λ it. Lift {0, l} (specs.fs.WasClosed it) };
    fn drop(&mut self) panics_only_if { ⊥ } { unsafe { intrinsics::close(self.descriptor) }; }
}
```

```blood
// Blood (Real: anomalyco/crypt client/evidence.blood @c526fb6, abridged): a linear handle consumed by defer
let link = provider.gmail_open(provider.GMAIL_API, evidence_limits())?
defer provider.GmailLink.close(move link)     // consumes the linear link at scope exit
let profile = link.profile(login.secret)?     // still usable as a read borrow until then
if !profile.address.eq_ignore_ascii_case(login.address) { fail provider.ProviderError.Authorization }
```

```lean
-- Lean 4 (real, manual): no explicit close; a handle closes at its last reference
IO.FS.withFile (fn : System.FilePath) (mode : IO.FS.Mode) (f : IO.FS.Handle → IO α) : IO α
-- "If references escape f, then the file remains open even after IO.FS.withFile has finished."
```

```scala
// Scala 3 (real, capture checking basics): escape of a scoped resource is a type error
val later = usingLogFile { f => () => f.write(0) }
//  Note that capability f cannot be included in outer capture set 's3.
```

```ada
-- SPARK (real, ug__ownership_annotations/text_io.ads, abridged): the leak proof for memory, reused for files
type File_Descriptor is limited private with
  Default_Initial_Condition => not Is_Open (File_Descriptor),
  Annotate => (GNATprove, Ownership, "Needs_Reclamation");
function Is_Open (F : File_Descriptor) return Boolean with
  Global => null,
  Annotate => (GNATprove, Ownership, "Needs_Reclamation");
procedure Close (F : in out File_Descriptor) with Global => null, Post => not Is_Open (F);
```

```ats
// ATS (real, libats/libc/SATS/stdio.sats): if close fails, the caller gets the open file's view back
fun fclose1 {l:addr}{m:fm} (filp: !FILEptr(l, m) >> ptr(l)) :<!wrt>
  [i:int | i <= 0] (option_v (FILE_v (l, m), i < 0) | int i) = "mac#%"
```

```vale
// Vale (real, higher-raii-uses-linear-types): destroyers are ordinary functions with arguments and results
linear struct Transaction { ... }
func commit(txn Transaction, db &DB) { ... destruct txn; }
func rollback(txn Transaction, db &DB) { ... destruct txn; }
```

```pulse
// F* Pulse (real, Example.NativeExceptions.Stress.fst): each defer is checked from its resource to emp;
// both boxes are freed on normal completion, early return and raise (verified; not yet extractable)
fn nested (note:observer) (mode:nat)
  returns result:int
  ensures pure (mode < 2 /\ result == 7)
  raises (fun (e:int) -> pure (mode >= 2 /\ e == 9))
{
  let outer = B.alloc "outer";
  defer (B.pts_to outer "outer") { note 1ul; B.free outer };
  let inner = B.alloc "inner";
  defer (B.pts_to inner "inner") { note 2ul; B.free inner };
  if (mode = 0) { 7 } else if (mode = 1) { return 7 } else { raise 9 }
}
```

```ts
// TS + effect (sketch, from the page): a dropped generator skips try/finally and using inside Effect.gen
Effect.gen(function* () {
  using tmp = new TempFile("x")       // disposed on success…
  yield* Effect.fail("boom")          // …but not here: the generator is dropped, not closed
})
```

| Language | Mechanism | On typed error | On panic / crash | Forgetting to release |
| --- | --- | --- | --- | --- |
| Vine | Linear opaque types | Ordinary control flow; must close on every path | Error node; "net did not return its IO handle" | Compile error |
| Rattle | `Drop`; linear types for must-consume | `?` drops in-scope owners | No unwinding: `SIGILL`, no destructors | Compiles for `Drop` types; error for linear ones |
| Blood | `linear` types + `defer` / `errdefer` (`errdefer` runs only when a failure leaves the block) | `defer` and `errdefer` run (a failure is a value on ordinary paths; Verified/Real, high) | A trap skips defers, poisons any mutex a critical section held, and ends the process (Real) | Compile error for `linear` ("linear value must be consumed before scope exit", Verified) |
| Ship | Provider `init`/`drop` told how the block ended; `uses = Must` | `drop` runs | Undocumented | Compile error for `Must` |
| Bend 2 | Close is an effect consuming the handle | Handle returned beside the error | Fail-stop; OS closes | Compiles; fd open until exit |
| Zig | `defer`/`errdefer`; "Resource deallocation must succeed" | `errdefer` runs | No unwinding, nothing runs | Compiles |
| TS + effect | `using`; `Scope` finalizers get the `Exit` | Run | Isolate eviction: nothing | Compiles |
| Unison | `bracket` over `Exception`; `Threads.scope` finalizers | Runs for `Exception` only | Not on `Abort`/`Throw`/`bug` | Compiles |
| Scala | `Using`, `try/finally`; capture checking stops escape | `finally` runs | JVM crash: nothing | Compiles |
| Python | `with`, `ExitStack` (`pop_all` moves the obligation) | `__exit__` runs | — | `ResourceWarning`, silent by default |
| C# | `IDisposable` + `using`; `SafeHandle` | `finally` runs | `FailFast`/stack overflow: nothing | Compiles; finalizer later (CA2000 opt-in) |
| Lean | Finalizer at count 0 | Errors are values; refs drop normally | `panic!` continues by default | Closes when last ref drops |
| Wing | `try/finally`; no handles in `fs` | `finally` runs | Lambda timeout ends process | — |
| Rust | `Drop` (RAII); `thread::scope` for scoped tasks | `?` drops in reverse order | Unwind runs drops; `panic = "abort"` runs nothing; a mutex is poisoned | Compiles (affine; `mem::forget` safe) |
| Swift | Class `deinit`, `defer`, `~Copyable` `deinit` + consuming `close` with `discard self` | Every `defer` and `deinit` runs (`throw` is a return) | A trap runs nothing | Silent: the `deinit` closes it |
| Hylo | `deinit` at last use, or a type without `Deinitializable` that must be consumed | Error handling Specified only | Trap runs nothing | Compile error for must-consume types |
| Vale | Higher RAII: `linear` structs destroyed by named functions with arguments and results | Errors are values: ordinary paths | `exit` without destructors | Compile error (no `drop` found) |
| Koka | `finally`/`initially` handlers; no destructors | `finally` runs on unwinding (exception, `final ctl`, async cancel) | C runtime aborts | Compiles; under multi-shot a `finally` runs once per strand |
| OxCaml | `Fun.protect ~finally`; `local` callback parameters stop escape; `unique` close; `once` cleanup | `finally` runs | — | Compiles (no linear types) |
| ATS | Linear `FILEptr(l, m)`, views; `fclose1` returns the view on failure | `Option_vt`/`option_v` force both branches to be consumed | `longjmp` skips frames (checker behaviour unverified) | Compile error for linear values |
| Move | Hot potatoes; transaction rollback | Abort rolls back everything | Same (no partial state) | Compile error, and on bytecode at publish |
| SPARK | `Needs_Reclamation` ownership annotation; `finally` (SPARK 26) | Owners must still be reclaimed; borrows end | `Storage_Error` | Proof failure: "resource or memory leak might occur at end of scope" |
| Effekt | `on[E].finalize { … }` handlers; generational I/O handles | Runs for the handled exception only | Process exits (LLVM) | Compiles; use after close returns `EBADF`; closed twice under multi-shot |
| Idris 2 | `withFile` brackets; linear handles (`Socket st`) on paths that cannot throw; `onCollect` finalizers | `withFile` closes on `Left`; `Control.App` closes after `catch` | Process ends (`idris_crash`, missing case) | Compiles for brackets; type error for linear handles |
| F* | Pulse: every resource an `slprop`; `defer` checked to `emp`; exact ownership transfer at every `return`, `break`, `raise` | Native exceptions carry an ownership protocol per payload | Unmodelled | Compiles (affine logic); `Mutex` has no `free` |
| Dafny | Extern class with ghost `isOpen` and contracts | Every `:-` exit checks postconditions, so a method can *prove* it closed | Halt or target exception skips everything | Compiles: nothing forces callers to call `Close` |
| Haskell | `bracket`, `withFile`, `ResourceT`; `Handle` finalizers; linear-base typestate | `bracket` releases with async exceptions masked | Process death | Compiles; the finalizer hides the leak until descriptors run out; lazy results outlive `withFile` |
| Racket | `dynamic-wind`, `call-with-…*`; **custodians** ([§3.18](#318-hierarchical-resource-and-memory-owners-custodians)); will executors | Post-thunks run on exceptions, aborts and continuation jumps | `kill-thread` does not unwind; custodian shutdown closes everything | Port lives until a will runs or the process exits |
| Agda, Rocq | Host's (`withFile` behind a postulate; an OCaml driver) | Host's | Host's | Compiles |
| P, TLA+/Quint, Cedar | Modelled as state or as a monitor (P `hot` states, TLA+ invariants); Cedar has none | Failure is an action the checker explores | — | A counterexample, not a compile error |
| Ur/Web | The request: SQL transaction committed or rolled back by the runtime; FFI `uw_push_cleanup` and transactional `free` callbacks | Errors `longjmp` to the request start; pending cleanups run first-in first-out | Same path | No handles in the language; FFI must register a cleanup |
| Elixir | **The owning process**: files are linked I/O-device processes, sockets and ports have a controlling process, ETS tables an owner (or heir) | `File.open/3` closes and re-raises; `after` runs | `after` does not run under `:kill`, but the owner's exit still closes the resource | Closed when the owner exits |
| Julia | `try`/`finally`, `open(f, path)` do-blocks; finalizers at an unspecified GC; cancelled tasks unwind `finally` (1.14) | `finally` runs | `ABANDON_ALL` cancellation may leak held resources | Finalizer closes eventually |
| Terra | `defer` (Experimental); library `destruct`; RAII only as an open pull request | No exceptions; `defer` runs on every `return`/`break`; `goto` out of a deferred scope rejected | `longjmp`, `abort`, crash: nothing runs (Lua errors unwinding through Terra: unverified) | Compiles |
| Flix | None: no `finally`, destructors or linear types; library functions open, use and close in one call; region exit joins spawned threads | The library closes on success paths only | — | Compiles; a writer left for the GC |
| PureScript | `bracket` in `Aff` (release always runs, also on `killFiber`); `supervise` kills fibers forked in a scope | Release runs | Fiber killed: cancelers and releases run | Compiles; plain `Effect` has no `bracket` |
| Links | Session channels (linear; `End` must be closed); exceptions cancel every endpoint in the discarded continuation | Peers blocked on a cancelled endpoint raise | A closed WebSocket cancels the client's channels | Type error for an unclosed channel |
| Nix, CUE | None in the language; Nix's GC roots are the resource with a guaranteed release (delete the `result` link); CUE's `tool/*` tasks open and close inside Go | — | — | — |

A trap specific to GC + finalizers: C#'s docs show a use-after-free in safe code, because "`DestroyHandle` might be called before `DoWork` completes", the JIT having treated `this` as dead ([csharp §9](../languages/csharp/memory.md#9-resources-that-are-not-memory)).

Elixir adds a fourth owner beside a value, a lexical scope and Racket's custodian: the **process**. Memory is traced, but release is deterministic at process granularity, so a killed process, which runs no `after` block, still closes everything it owned ([elixir §9](../languages/elixir/memory.md#9-resources-that-are-not-memory), [§3.20](#320-isolation-as-the-memory-model-per-process-heaps)):

```elixir
# Elixir (sketch; APIs real): closed on raise by File.open/3, and on :kill by the linked device process
File.open("out.txt", [:write], fn file ->
  IO.write(file, "step 1")
  raise "middle step fails"
end)
```

### 3.9 Effects, continuations and async

This matters most for the new language, which wants algebraic effects with handlers and Layers in its runtime ([design §7](../design.md#7-effects-errors-handlers-layers)). A handler receives a **continuation**, "the rest of the computation"; **one-shot** resumes it at most once, **multi-shot** more than once ([primer §12.2](../memory-concepts.md#122-algebraic-effects-and-continuations)). Multi-shot means everything the continuation captured is used once per resumption. Among the original thirteen only Unison had first-class multi-shot continuations. Changed with Batch A: Koka and Effekt have them too, both without a GC on native code, and both by reference counting: Koka's resumption is a counted chain of frame closures, dup'd frame by frame only when shared ([koka §10](../languages/koka/memory.md#10-effects-continuations-and-async)); Effekt-LLVM's is a list of counted stack segments, relinked in O(1) when unique and copied when shared:

```llvm
; Effekt (real, libraries/llvm/rts.ll, abridged): resume without copying if this is the only reference
define private %Resumption @uniqueStack(%Resumption %resumption) alwaysinline {
    switch %ReferenceCount %referenceCount, label %copy [%ReferenceCount 0, label %done]
done:
    ret %Resumption %resumption
copy:
    %firstCopy = call %Stack @copyStack(%Stack %resumption)
```

A `var` is addressed as (prompt, offset), so each copy backtracks its own variables, while a `ref` is a shared heap cell that does not backtrack. None of the three tracks linear resources in a continuation: Koka's book says a `finally` "runs once per strand" and "there is active research into using the type system to statically prevent this", and Effekt's file handle is closed twice under a multi-shot outer handler. OxCaml (and OCaml 5) stays one-shot on purpose, and the Yarrow model (2026) shows why that matters for regions: "multi-shot continuations exit regions multiple times", which would make OxCaml's stack allocation unsafe ([oxcaml §10](../languages/oxcaml/memory.md#10-effects-continuations-and-async)). Batch B adds two GC'd runtimes with multi-shot continuations. Racket's are delimited and multi-shot in production, on Chez's **segmented stacks**: capture splits a segment instead of copying the stack, and Chez's one-shot `call/1cc` is "promoted" to multi-shot if a `call/cc` captures it while active; the cost is retention, since a saved continuation keeps every frame it captured ([racket §10](../languages/racket/memory.md#10-effects-continuations-and-async)). GHC's delimited-continuation primops (9.6) copy the stack segment above the prompt into a heap object on capture and back on each resume. F* takes the opposite route: it has no run-time continuations, and Pulse's effect trees are "a description of code, not an owned live resumption", so duplicating one duplicates no ownership; the permissions live in the interpreter's preconditions ([fstar §10](../languages/fstar/memory.md#10-effects-continuations-and-async)). Idris 2 states the linear rule plainly: a linear value captured by a continuation forces the continuation to be linear, which is why `Control.App`'s linear bind follows only actions that cannot throw.

Batch C brings the language where the hazard was found, and two more GC'd multi-shot runtimes. In Links a server continuation is a list of immutable interpreter frames on OCaml's heap; resuming it twice runs the same frames twice and copies nothing, which is exactly what lets a multi-shot handler use a linear channel twice ([links §10](../languages/links/memory.md#10-effects-continuations-and-async)):

```links
# Links (real, Tang et al., POPL 2024 §1): "Running the program causes a segmentation fault"
handle({
  var oc = outch();                       # oc : !Int.!String.End, a linear endpoint
  var msg = if (do Choose) 42 else 84;    # the continuation of Choose captures oc
  var oc = send(msg, oc);
  do Fail;
  var oc = send("well-typed", oc);
  close(oc)
}) {
  case <Fail> -> ()
  case <Choose => resume> -> resume(true); resume(false)   # oc used twice
}
```

The fix, **control-flow linearity**, makes an operation whose continuation captures linear values control-flow-linear (`=@`), and its continuation linear; with it, the handler above is rejected ("Variable r has linear type … but is used 2 times"). Changed with Batch C: the fix ships in Links but is **off by default** (`--track-control-flow-linearity`) on `master` and on the 2026 `eio` branch, and the paper's annotation-free variant is not implemented, so the default build still accepts the program above. Flix runs multi-shot handlers on the JVM without copying the stack: each effectful frame between the operation and its handler saves its locals into a **copy** of its frame object, and resuming twice runs copies ([flix §10](../languages/flix/memory.md#10-effects-continuations-and-async)). PureScript's `Run` makes a handler's continuation an ordinary function, so multi-shot is safe because nothing captured is mutable. Elixir, Ur/Web, Julia, Terra, Nix and CUE have no user-visible continuations; Elixir's cancellation is killing a process, which frees its whole heap at once, an exact memory cost model that effect-ts's fibers on a shared heap do not have ([elixir §10](../languages/elixir/memory.md#10-effects-continuations-and-async)).

Unison pays for multi-shot with an unchecked hazard:

```unison
-- Unison (sketch, not run): multi-shot resumption shares a Scope ref between resumptions
all p = handle p() with cases
  { r } -> [r]
  { choose xs -> k } -> List.flatMap (x -> all do k x) xs       -- multi-shot
> all do Scope.run do
    acc = Scope.ref 0
    x = choose [1, 2]
    Scope.ref.modify acc (Nat.+ x)
    Ref.read acc
-- predicted: [1, 3], not the [1, 2] a "pure" Scope.run would give
```

```scala
// Scala Native (real, Continuations.scala): the two APIs state the memory hazard directly
 *    - [[Continuations.single]]: a continuation can be resumed once. The
 *      suspended computation keeps its own stack, so it can hold addresses of
 *      stack memory (`stackalloc`) and be resumed on any thread.
 *    - [[Continuations.multi]]: a continuation can be resumed many times. Its
 *      stack is copied on every resume, so the suspended computation must not
 *      hold addresses of stack memory.
```

```ts
// TS (sketch): a JS generator is a one-shot heap continuation; effect re-runs the Effect to "resume twice"
const it = g()
it.next()        // { value: 1, done: false }
it.next(10)      // { value: 10, done: true }
it.next(20)      // { value: undefined, done: true }: the continuation is used up
```

```text
Rattle (real, REFERENCE.md): "Linear values can't live across an await, since the future may be dropped there."
C# (real, Roslyn): CS4007 "Instance of type '{0}' cannot be preserved across 'await' or 'yield' boundary."
Bend 2 (real, guide/effects): IO's continuation is a closure, so it is affine: every continuation is one-shot.
```

| Language | Continuations | Shots | Linear resources inside | Dropped continuation |
| --- | --- | --- | --- | --- |
| Unison | First-class; capture copies stack segments (shallow) | Multi; affine handlers skip capture entirely | Shared between resumptions, unchecked | `bracket` cleanup may not run (documented) |
| TS + effect | Generators; fibers keep a heap `_stack` | One | Not tracked | Generator dropped without `return()`: `finally`/`using` skipped |
| Lean | Monads only; a user CPS monad can resume twice | — | "In-place updates on it become copies" | — |
| Bend 2 | `IO` continuation is an affine closure | One, by construction | — | No cancellation; losing effect runs to the end |
| Vine | None; a continuation would be a wire | — | Multi-shot would copy δs: the dup hazard | — |
| Rattle | `async` state machines | One | Forbidden across `await` | Cancellation is a drop; `canceled { .. }` clause |
| C# | `async` state machine, one heap box on first suspension | One (`ValueTask`: await once, prose) | `ref struct` forbidden across `await` | Cooperative cancellation |
| Zig | `std.Io` futures; fibers (60 MiB virtual stacks) | One; resuming a finished frame is checked IB | — | `cancel` must release; "a canceled task may still have succeeded" |
| Scala | Virtual threads, monadic fibers; Native `single`/`multi` | Both on Native | Not tracked; capture checking can type label escape | Finalizers on interrupt |
| Ship | None; fibers + `Std.Fiber.OneShot` | — | — | Undocumented |
| Python | Generators, coroutines (one allocation with the frame) | One | — | Closed on destruction: `GeneratorExit` runs `finally` |
| Blood | None found: effects are capabilities (`needs`) and typed failures (`fails`), not resumable handlers; no continuation capture in std or the IR templates; native `fiber_spawn` runs the job inline; `suspends`/`all`/`race` keywords have no public use (Unknown) | — (no snapshot of references across a suspension needed; Inferred, high) | `with_mutex` forwards a closure's `fails` and `defer`s the write-back and unlock | Cancellation by tokens (`CancelToken`) |
| Wing | Implicit `await` on every inflight call | One | — | Lambda timeout ends the process |
| Koka | Resumptions built from heap frame closures by yield bubbling (no stack copy) | Multi; shared resumptions dup each frame and disable reuse of captured data; `linear effect` removes the monadic translation | Not tracked; `finally` runs per strand | A never-resumed `raw ctl` resumption leaks; resuming a finalized one is fatal |
| Effekt | LLVM: counted segmented stacks with stable prompts; JS: CPS with snapshottable arenas | Multi; copy only when shared; re-entrant resumption panics | Not tracked | Never resumed: frames erased, no `finally` runs |
| OxCaml | OCaml 5 fibers (16-word heap stacks); `Handler.t @ local` capability token | One (`Continuation_already_resumed`) | Each fiber has its own local stack, restored on resume | Leaks the fiber "and any resources" |
| Rust | `async` state machines, `Pin` for self-reference | One | Non-`Send` values across `.await` make the future non-`Send` | Cancellation is a drop at the current `.await`; no async drop on stable |
| Swift | Per-task async frames; checked/unsafe one-shot continuations; noncopyable `Continuation` (6.4) | One; resuming twice traps | Allowed in a frame | Never resuming leaks the task (checked version warns) |
| Hylo | Subscript `yield` (yield-once) and Specified stackful `spawn` | One | — | Specified: dropping the handle requests a stop |
| ATS, Move, SPARK, Vale | None (ATS: linear lazy streams `$ldelay`; Move: abort only; SPARK: exceptions and `finally`; Vale: nothing built) | — | — | — |
| Racket | Delimited, composable, full and escape continuations on segmented stacks; continuation marks | Multi (one-shot `call/1cc` inside Chez, promoted when captured) | Shared heap objects across resumptions; `dynamic-wind` runs on every exit and re-entry | A saved continuation retains its frames (a common leak, e.g. web continuations) |
| Haskell | Freer monads allocate a node per bind; `control0#` copies the stack slice to the heap | Multi, a copy per resume | Not tracked; captured thunks kept alive | GC'd |
| Idris 2, Agda, Rocq | None at run time; continuations are ordinary closures in freer monads or interaction trees | Multi by calling a closure twice (values immutable) | Idris: a captured linear value makes the continuation linear | GC'd |
| F* | None at run time; Pulse effect trees are data | — | Ownership stays in the interpreter's `slprop`s, so duplicating a tree is safe | — |
| P | `receive` parks a handler with its locals | One | — | `halt` drops pending work |
| Dafny | Iterators only (a heap object whose `MoveNext` resumes the body) | One | — | GC'd |
| Links | Server: immutable interpreter frames on the OCaml heap, shared between resumptions; client: CPS closures; across tiers: serialised by value | Multi; across tiers each resumption is an independent copy, and a browser may post the same continuation twice | **Unchecked by default**; control-flow linearity behind a flag | GC'd; on `eio`, mailboxes released by result, error, cancellation, socket close or a `pagehide` beacon, else kept until shutdown |
| Flix | Copy-on-suspend frame objects in a `Suspension` | Multi, by copying frames | Not tracked; whether a stored `resume` can outlive its region was not verified (regions free nothing, so not a memory error) | GC'd; continuations never cross threads |
| PureScript | `Aff` fibers (a heap object holding the continuation stack); `Run` continuations are plain functions | Multi in `Run` | Not tracked (nothing is linear) | A fiber waiting forever and not killed leaks |
| Ur/Web | Server: none visible (abort and retry by `longjmp`); browser: one-shot CPS for blocking calls | One | — | Request heap reset |
| Elixir | None; `receive` parks a process with its heap; `hibernate` shrinks it to its live data | — | — | Killing a process frees its heap immediately |
| Julia | Tasks with their own stacks | One | — | A frozen task (`ABANDON_ALL`) keeps what it holds |
| Terra, Nix, CUE | None (Nix: import-from-derivation blocks the evaluator; Snix keeps frames on the heap) | — | — | — |

How Layers meet memory in the inputs *(the observations are from the pages; the conclusion is analysis)*:

```ts
// TS + effect (real, Layer.ts makeMemoMapEntry, abridged): Layers are reference counted at run time
finalizer: (exit) =>
  internalEffect.suspend(() => {
    if (--entry.observers > 0) return internalEffect.void
    memoMap.map.delete(layer)
    return Scope.close(entry.scope, exit)
  })
```

```ship
// Ship (real, effects): a provider's drop is told how its block ended, and may not raise
fn drop(self: t @ local, exit: Std.Provided): Unit = ();
```

So a Layer is already a resource whose lifetime is a scope and whose shared builds are reference counted, even on a GC (effect), and Blood's thermite moved callback-shaped Rust code into services with state in layers, because closure literals cannot be stored (thermite `eval.blood`, Real; a `fn(T) -> R` value would now copy its captures instead). (analysis) Whatever the memory model for `data`, the Layer/handler runtime needs scoped release with the exit passed in, and possibly counting of shared builds; that is resource management, orthogonal to how memory is freed. The memory model bites on continuations: one-shot handlers fit every model; multi-shot needs either shared captured values (RC/GC) plus a rule for linear resources ("Soundly Handling Linearity", POPL 2024, which fixed a multi-shot handler duplicating a linear channel in Links; corrected with Batch C: the fix ships behind a flag that is off by default, [links §10](../languages/links/memory.md#10-effects-continuations-and-async)), or copying. Batch A shows both halves on native code without a GC: Koka shares captures by count, Effekt copies stack segments only when shared; neither has the linear-resource rule. Two Batch A capability mechanisms are scope checks a Layer runtime could reuse *(analysis)*: Effekt binds handlers lexically and passes each as a capability whose escape is checked by capture sets, and OxCaml's `Effect.Safe.perform` takes a zero-byte `Handler.t @ local` token that cannot leave the handler's extent. Batch B adds a runtime precedent for the Layer *tree*: Racket's custodians own threads, ports and places hierarchically, close a whole subtree without running user code, and can carry a memory limit, independent of lexical scope ([§3.18](#318-hierarchical-resource-and-memory-owners-custodians)). Batch C adds the production version of that tree: Elixir's supervision trees over processes, where each node owns its own heap and resources, a crash frees both, and `max_heap_size` budgets each node ([§3.20](#320-isolation-as-the-memory-model-per-process-heaps)).

### 3.10 Concurrency and data-race freedom

| Language | Sharing across threads | Data-race freedom | RC across threads |
| --- | --- | --- | --- |
| TS + effect | One heap per agent; messages clone or move (`ArrayBuffer` transfer) | Yes except `SharedArrayBuffer`; effect fibers single-threaded | — |
| Wing | Separate processes; coordination through resources | By construction | — |
| Lean | Marks the reachable graph thread-shared once (O(graph)); immutable values | Pure values yes; `IO.Ref` get-then-set races | Atomic after marking; thread-shared objects never exclusive again |
| Rattle | `Send`/`Sync`, `thread::join` with borrows | **Proved**: a race is a fault in MIR | `Arc` (library) |
| Bend 2 | A fork moves its arguments; `+` shares via counts | By affinity; `@unsafe Array.fork` opts out | Atomic, release/acquire |
| Vine | Implicit: active pairs on per-worker allocators | By construction (local rewrites) | None exist |
| Ship | Only `@ shared` (deeply immutable) crosses domains | No shared mutable memory at all | — |
| Blood | Structured `scope { fork { … } }`: a fork borrows `Shareable` outer data with no copy (the scope joins first), moves only `Portable` data, and cannot take a linear or non-`Copy` local by move ("transfer it via a `Channel`", Verified); foreign code must be a `shareable extern service` | Yes for safe code (Inferred, high): structurally derived `Portable`/`Shareable` plus `@interior_mut` allowed only in std; shared mutation via `Shared<Mutex<T>>`, `Atomic`, `Channel` | Atomic, but only where asked for: `Shared`, `Channel` sinks, cells (bgrep: 71 atomic adds + 142 CAS in 591k lines, Verified) |
| Python | Shared heap; GIL, or per-object locks + QSBR in free-threaded | GIL for interpreter state; user structures not | Biased (owner non-atomic) + deferred + per-thread |
| Unison, C#, Scala | Shared heap | No (memory-safe races; C# structs tear) | — |
| Zig | Shared everything | No | — |
| Rust | `Send`/`Sync` auto traits; `thread::scope` lets threads borrow | Yes in safe code | `Arc` (library, atomic) |
| Swift | Isolation domains (actors), `Sendable`, region-based `sending`, `Disconnected<T>` | Yes in Swift 6 mode (escapes: `@unchecked`, `nonisolated(unsafe)`) | Atomic on every object |
| Hylo | Structured `spawn`/`await` over exclusive projections; no channels ("a communication channel is essentially a mutable reference") | Design claim (Specified) | None |
| Koka | Publication marks the reachable graph thread-shared (one walk) | Memory-safe (CAS on shared `ref`); no type check | Atomic after marking; never reused in place |
| OxCaml | Portability + contention modes; capsules with unique keys, passwords, mutexes | Yes in mode-checked code; proved in Rocq/Iris (POPL 2025) for the calculus; one documented hole (first-class modules) | — (GC) |
| ATS | Linear data moved into a thread's linear closure; lock-protected `shared(a)` | Checked for linear data; not for non-linear shared data | Library `refcnt`, "does not support locked counting" |
| Move | None inside a transaction; parallel transactions (Aptos Block-STM; Sui owned vs shared objects) | — | — |
| SPARK | Ravenscar tasks share only synchronized objects; heap data is "treated like components of their owners" | Yes | — |
| Vale, Effekt | None (Vale: `parallel` parsed and ignored; Effekt: single-threaded cooperative tasks) | — | Effekt: non-atomic counts |
| Idris 2 | Chez: OS threads on a shared heap; RefC: `fork` prints "Threads not implemented" and exits | No for `IORef`s | RefC never shares counts |
| F* | Pulse: `par`, task pools, invariants opened around one atomic step, fractional permissions, `is_send` | Yes, proved per program (a write needs full permission) | Cherry: counts become atomic on **publication** into a Pulse container, a shared cell or a `par` argument |
| Dafny | None in the language; `{:concurrent}` requires empty `reads`/`modifies`; `Std.Concurrent` externs | Not proved | Rust `--rust-sync`: `Arc` and locks |
| Haskell | Shared heap, green threads; `IORef`/`MVar`/STM | Memory-safe, not race-free for `IORef` composition | — (GC) |
| Racket | Coroutine threads (sequentially consistent), parallel threads (machine model, never ill-formed objects), places (separate heaps, messages copied) | Not checked | — (GC); allocation-heavy parallel code stops scaling past ~4 cores |
| P | **Isolation by copying**: each machine owns its store; a `send` enqueues a fresh copy | By construction | — |
| Agda, Rocq (extracted), Cedar, TLA+/Quint | Host's threads; immutable values shared freely. TLA+: interleaving over immutable state, one action per step | By immutability / by construction | — |
| Ur/Web | **Thread-private heaps**; "no sharing of C-level objects across threads"; read-only start-up globals; shared state only in SQL under serialisable transactions | By construction (no shared mutable memory) | — |
| Elixir | **Isolation**: per-process heaps, copy on send; a closed list of shared mutable things (ETS, `:atomics`, `:counters`, `persistent_term`, NIF memory) | On terms, by construction; NIF memory unchecked | Off-heap binary counts atomic |
| Julia | Shared heap; locks, `@atomic` fields, `AtomicMemory`, `Base.Lockable` | No: "If data-races are introduced, Julia is not memory safe" | — (GC) |
| Terra | C threads (`pthread`); experimental LLVM atomics | No | — |
| Flix | JDK virtual threads; `spawn` may touch only `Global` regions, channels and `IO` | For region-local data (types); not for `Global` refs or Java objects; channels do not restrict what is sent | — (GC) |
| PureScript, Links | One JS thread (fibers interleave at async boundaries); Links server processes share immutable values by reference, copy as JSON across tiers | By construction | — |
| Nix, CUE | Nix: one evaluator thread (Determinate Nix: parallel fibers sharing thunks); builds are processes sharing the read-only store. CUE: one evaluation; values readable concurrently from Go | By immutability | — |

```c
// Python (real, PEP 703): free-threaded object header: owner thread, local and shared counts
uintptr_t ob_tid;         // owning thread id (4-8 bytes)
uint32_t ob_ref_local;    // local reference count (4 bytes)
Py_ssize_t ob_ref_shared; // shared reference count and state bits (4-8 bytes)
```

```blood
// Blood (Real: std/par_bytes.blood): tasks view one slice; the types are the whole proof
/// `data` is only *viewed*, never moved: `R: Portable` plus `from {}` on `f` is the whole proof
/// that a chunk-derived view cannot outlive the call, with zero shared counters and zero `unsafe`.
pub fn par_line_slices<R: std.Portable>(data: [u8], min_chunk: u64, f: |LineChunk| -> R from {}) -> Vec<R> needs { std.tasks.Tasks } {
```

```ship
// Ship (real, shared): heap values must be promoted explicitly to cross domains
fn queue_domain_heap(m: Module @ global): Int = distribute_module(m);
// error: domain-local @ global value cannot satisfy @ shared
```

Four runtimes converge on the same allocator design: Lean uses mimalloc since 4.35, Koka links mimalloc by default (v3.5.3 as of Koka v3.2.9; `--fstdalloc` switches to libc), Rattle's default heap is "an allocator after 'Mimalloc: Free List Sharding in Action'", and CPython's free-threaded build uses mimalloc's per-thread heaps. Batch B adds F*'s Cherry, which links mimalloc optionally ("with glibc's `malloc`, BinaryTrees takes 2.2 times as long as with mimalloc linked"), and Quint's Rust evaluator (MiMalloc since v0.31.0). Batch C adds Julia (mimalloc for large objects on Linux and Windows) and Nix 2.35 and Lix 2.96 (mimalloc for non-GC allocations, "5–12% wall-clock improvement").

### 3.11 Escape hatches

| Language | Hatches | What they risk |
| --- | --- | --- |
| TS + effect | Typed arrays, `Buffer.allocUnsafe`, Wasm memory, effect `*Unsafe` | Stale bytes, Wasm UAF, aliasing |
| Lean | `unsafe`, `@[implemented_by]`, `@[extern]` ownership by convention, `Runtime.forget`/`markPersistent` | UAF through wrong C, freed compacted regions |
| Rattle | `unsafe` = "proved by hand in separation logic"; `mem::forget_linear`; FFI contracts become axioms | "one false axiom voids every guarantee" |
| Bend 2 | `@unsafe`, `Array.fork`, `get_unchecked`, foreign effects | Reported: checks print `SOME PROOFS FAIL` |
| Vine | `unsafe` primitives (`duplicate`, `erase`, `transmute`), inline Ivy | Flags on the run, not crashes |
| Blood | `std.Unsafe` capability (pointer arithmetic, transmute, uninitialized memory; "`main` is never granted it", Real; zero app uses); FFI through `extern service` with typed pointers, restricted at the boundary ("bare `str` and `view str` cannot cross C ABI", Verified); C strings built in the arena; `SlabArena` and `Arena<Id, T>` as manual allocators | Whatever a `std.Unsafe` holder or C does; JS host must `.free()` what it borrowed |
| Unison | FFI `Ptr`, callbacks, `freeze!`, `unsafeThaw`, `Value.load` unchecked cast | UAF, UB |
| Ship | `provides [Lib]`, JVM foreign modules, `ensures trusted` | Library pins into the GC heap |
| Zig | Everything; no `unsafe` keyword | Everything |
| Scala | `caps.unsafe.*`, `Unsafe`, Native `Ptr`/`Zone`/`stackalloc` | UB on Native |
| Python | C extensions (new/borrowed/stolen refs), `ctypes`, `as_strided` | UAF ("Thin Ice") |
| C# | `unsafe`, `Unsafe.*`/`MemoryMarshal.*` with no marker, pools | C# 15 preview makes `unsafe` propagate to callers |
| Wing | `extern` JS, `unsafeCast` | Mutating "immutable" values |
| Rust | `unsafe` (raw pointers, FFI, `static mut`, unsafe traits, unions); aliasing model not normative, tested by Miri | UB; "Miri fundamentally cannot ensure that your code is sound" |
| Swift | `Unsafe*Pointer`, `Unmanaged`, `unowned(unsafe)`, `@unchecked Sendable`; `-strict-memory-safety` is an audit mode | UB; the audit flags, it does not forbid |
| Hylo | `Pointer<T>` with documented, unchecked preconditions; `@extern_c_indirect` | UB |
| Vale | Whole-program `--region_override unsafe-fast`; FFI copies immutables and hands C opaque handles | Reads of freed memory; C writing anywhere deliberately |
| Koka | `extern` C/JS, `unsafe-total`, `unsafe-ptr-eq`; `--fstdalloc` | "can cause a segfault at runtime" |
| OxCaml | `Obj.magic`, `[@local_opt]` on externals (unchecked), C stubs, `[@zero_alloc assume]` | Breaks every mode guarantee |
| ATS | `$UNSAFE.cast*`, `castview*`, `praxi`, embedded C; described as normal practice ("I myself do unsafe C-style programming in ATS frequently") | One false axiom or cast voids the proofs; no axiom tracking |
| Move | Framework natives (Rust); Sui `object::delete` on a `UID`; Aptos `mem::swap` | Orphaned dynamic fields; invariant breaks through `&mut` |
| SPARK | `SPARK_Mode => Off` bodies, `Unchecked_Conversion`, overlays, `pragma Assume` | Listed in the proof's numbered assumptions (`[ADA_SUBPROGRAMS]`, …) |
| Effekt | `extern` templates per backend; C FFI ownership in comments (`C::Obj`) | Use after free in extern code |
| Idris 2 | `believe_me`, `assert_linear` (`= believe_me id`), `unsafePerformIO`, `%foreign`, `Ptr`/`Struct` | "segfaults or worse!"; linearity voided |
| Agda | `postulate` + `COMPILE`, `COMPILE` on a defined function, `FOREIGN`, `primTrustMe` | "discrepancies may lead to undefined behaviour" |
| Rocq | `Extract Constant`/`Extract Inductive`, `Obj.magic`, `Extract Foreign Constant` | Unchecked semantics changes (`nat` → `int` overflow) |
| F* | `assume val`/`[@@custard_extern]`, Low\* `Unsafe` effect and `gcmalloc`, Pulse `admit`/`assume_`/`as_atomic` (warned), deprecated unsound `Reference.alloc`; Cherry `-DCHERRY_DEBUG` checks at run time what lax-checked code may break | Assumed specs; "the result is undefined behaviour" in lax code under Cherry |
| Dafny | `{:extern}`, hidden `--raw-pointers` (no deallocation exists, so only leaks), `assume`/`{:axiom}`; `dafny audit` lists them | Extern classes that compare by value can contradict the proof |
| Haskell | `unsafePerformIO`, `unsafeFreeze`/`unsafeThaw`, `Ptr`/`malloc`/`free`, `StablePtr`, pinned vs unpinned arrays to the FFI, `keepAlive#` | Mutated "immutable" data; unsound FFI combinations "not rejected at compile time" |
| Racket | `racket/unsafe/ops`, `(#%declare #:unsafe)`, FFI `malloc` modes (`'raw` … `'atomic-interior`) | "crashes or memory corruption" |
| P | Foreign types and functions; a foreign `Clone` that returns `this` | A hidden alias that breaks isolation |
| Cedar, TLA+/Quint | None in Cedar; TLC Java overrides, `TLCSet`/`TLCGet`, `RandomElement` | Checker unsoundness, not memory |
| Ur/Web | C FFI (`uw_malloc`, `malloc`, `uw_set_global`, transactionals), `lessSafeFfi`, JavaScript FFI | A `uw_malloc` pointer stashed past a request dangles; "it is almost never safe to store uw_malloc()ed pointers in global variables" |
| Elixir | NIFs, resource objects, `:atomics`, ETS, `binary_to_term/1` on untrusted input | "A native function that crashes will crash the whole VM"; atom exhaustion |
| Julia | `Ptr`, `unsafe_load`, `GC.@preserve`, `unsafe_wrap(own=true)`, `@inbounds`, `Libc.malloc` | UB; a pointer whose owner was collected |
| Terra | Everything; also `includec`, `linkllvm`, inline assembly, LLVM intrinsics | Everything C allows |
| Flix | Java interop, `unsafe IO`, `unchecked_cast` (all forbidden in `plain`/`paranoid` dependencies), `Array.empty` (nulls) | `NullPointerException`, removing `Write[r]` from a type |
| Links | `alien javascript`, `unsafe sig`, leaving the CFL flag off (the default) | Duplicated linear channels; `Marshal` of client-supplied bytes is "not type-safe" |
| PureScript | FFI, `unsafeCoerce`, `unsafeThaw`/`unsafeFreeze`, `unsafePerformEffect` | Mutation visible through an "immutable" array |
| Nix | `importNative`/`exec` behind a setting, plugins, C API refcounts (`nix_gc_incref`), `unsafeDiscardStringContext`, `unsafeDiscardReferences` | An incomplete closure: "copying the output elsewhere will not bring its dependencies along" |
| CUE | None in the language; Go injection, Wasm builtins | — |

### 3.12 Failure modes

| Language | Leaks | UAF | OOM | Stack overflow | Pauses | Fragmentation | Silent copies / lost sharing |
| --- | --- | --- | --- | --- | --- | --- | --- |
| TS + effect | Yes (reachability, cross-heap cycles) | No | Yes | Yes | Short | Mostly no | — |
| Lean | `IO.Ref` cycles, escaped handles, sticky counts | No | Abort | Yes (1 GB default) | Freeing ∝ garbage | Left to mimalloc | **Yes, the common failure** |
| Rattle | Yes | No (given trusted base) | Unless banned | Always possible | Allocator spin | Bounded by argument | — |
| Bend 2 | Handles; compiler bugs fixed | No (unverified runtime) | Fatal | Yes | None native | Power-of-two waste | Hot-type counting on every node |
| Vine | Vicious circles | No | Panic | No stack | None | Little (16-byte cells) | Forks are real lazy copies |
| Blood | Arena growth in a long block, ids nobody reclaims, FFI memory; a forgotten `Shared` is a compile error | No for ordinary code (Inferred, high); library handles trap | Trap (`arena_out_of_memory`) or host refusal | Yes (guard page) | None from memory management; deep drops drained iteratively | Size-class slabs, per-thread caches capped by byte budgets (Real) | Explicit `.clone()` where Rust would borrow (never silent) |
| Unison | Retention | FFI only | Yes | No | Yes | Pinned data | Deserialized values unshared (#3449) |
| Ship | Retention | No | Yes | Outside `TailLoop` | Yes, undocumented | Undocumented | Aliased `@ unique` falls back to copy |
| Zig | Yes | Yes | Typed error | Yes | No | Allocator-dependent | — |
| Scala | Retention | Native only | Yes | Yes | Collector-dependent | Compacting collectors | — |
| Python | Caches, tracebacks, views pin bases | C only | Yes | Guarded | Short | pymalloc arenas | — |
| C# | Events, statics, caches | Pools (silent) | Yes | Fatal | Yes, no bound | LOH, pinning | Hidden struct copies |
| Wing | Warm module state | No | Yes | Yes | Yes | — | Captures copied into every bundle |
| Rust | `Rc` cycles, `mem::forget`, `Box::leak` | No (safe code) | Abort by default; `try_reserve` | Yes; also recursive drop of a long list | None; a large drop can pause | Allocator-dependent | `.clone()` to satisfy the checker (explicit) |
| Swift | Cycles; never-resumed continuations | No (safe code) | Trap | Yes, incl. recursive release of long chains | Freeing a graph on the releasing thread | `malloc` | **Yes**: CoW on shared buffers, get/set accessors |
| Hylo | Through `Pointer`; removed index slots | Only via `Pointer`/FFI | Trap | Yes | None | — | Loop-carried values reallocated each iteration (DI rule); explicit `.copy()` |
| Vale | Logical leaks; leaks on panic | Halts instead (probabilistic miss) | Yes | Yes | None | `malloc` | — |
| Koka | `ref` cycles, sticky counts, unfinalized resumptions | No | Abort | Non-tail recursion | Freeing ∝ structure, stackless | mimalloc | **Yes, the common failure**: one extra reference copies a spine |
| OxCaml | Live references, unresumed fibers, long-running regions | No | Yes | Yes | Every minor GC stops all domains | Non-moving major heap, manual compaction | Escaping allocation silently moves to the heap (without `stack_`) |
| ATS | Non-linear values without GC; exceptions (unverified) | Only via casts, `praxi`, C | `_exn` raise/abort or `option_v` | Yes | Only with Boehm | Allocator | — |
| Move | Abandoned storage, Sui orphans | No | Bounded by gas and size limits | Bounded (VM limits) | None | — | Copies are explicit and charged |
| SPARK | Outside verified code, access-to-constant, RC cycles | No | `Storage_Error` | Yes (GNATstack measures) | None | Pool-dependent | — |
| Effekt | LLVM `ref` cycles | Extern code only | Yes | LLVM: heap growth instead | JS/Chez GC; LLVM none | Stack free lists never returned | Shared resumption copies its stack; list `map` never reuses cells |
| Idris 2 | RefC cycles and immortal counts | FFI / `believe_me` only | Host error / `malloc` failure | Yes (RefC frees recursively on the C stack) | Chez stop-the-world across threads; RefC none | Host / `malloc` | RefC: copy when shared; erased value read at run time (#3367) |
| Agda | Space leaks (laziness; un-erased index wrappers) | FFI only | Yes | Yes (JS: no tail calls) | GHC / JS | Host | JS lists O(n²) (copying cons) |
| Rocq (extracted, CertiRocq) | Retained closures, lazy streams | No (GC; CertiRocq if its GC meets its spec) | Exception / allowed by the theorem | Non-tail recursion, unary `nat` | Yes | OCaml / Cheney | Persistent arrays: old versions O(n) |
| F* | Cherry: cycles; Low\* `ST` and Pulse: anything not freed; `Mutex` never freed | No (proved or counted) | Unmodelled in Low\*/Pulse (issue #2114: `calloc` then dereference) | Cherry prints a message; unmodelled in proofs | OCaml GC; Cherry synchronous large frees | mimalloc optional | Cherry: silent copy when shared |
| Dafny | Cycles on Rust/C++; everything under `--raw-pointers` | No (nothing is freed) | Yes (the logic assumes unbounded memory) | Yes (not modelled) | Target's | Target's | **Every value update copies**; JS sets and maps use linear search |
| Haskell | **Space leaks, the characteristic failure** | Only via `Ptr`, FFI, `unsafe*` | `HeapOverflow` with `-M` | Yes, catchable | Major copying GC ∝ live data; non-moving reduces | Pinned data; non-moving segments | No reuse of immutable values even when unique |
| Racket | Reachable data, saved continuations | FFI / unsafe only | Exception under a custodian limit, else death | Effectively no (segmented stacks) | Major GCs | In-place-marked old generations | — |
| P | Unbounded queues; never-freed machines | No | Yes (PEx 6.4 GB / 90,000 states) | Host | Host GC | Host | **Every transfer is a deep copy** |
| Cedar | — | No | Large inputs ("place a bound on input sizes") | Deep input (depth limits since 4.15/4.16) | — | — | — |
| TLA+/Quint (checkers) | — | — | Yes: the state space; TLC spills to disk | — | JVM GC | — | Fingerprint collisions skip states silently |
| Ur/Web | Bounded by the request; across requests only start-up globals, FFI `malloc`, per-client message buffers | FFI only | `Memory limit exceeded (heap)` or `realloc` failure | Yes (non-tail recursion) | None (server) | Little (one bump block per thread); heaps never shrink | Work redone after a grow-and-restart |
| Elixir | Binary leaks, mailboxes, never-collected atoms | NIFs only | **Node-wide from one process** unless `max_heap_size` | Not a crash: the stack grows into the heap | Per process only; `persistent_term` updates scan all processes | Off-heap allocators | **Loss of sharing on every send** |
| Julia | Reachable garbage; frozen tasks | `unsafe_*` only | `OutOfMemoryError` | `StackOverflowError` (catchable) | Stop-the-world mark; safepoint starvation | Non-moving: yes | Boxes from type instability and reassigned captures, slices that copy |
| Terra | Yes; JIT code never freed | Yes | `malloc` returns `nil` | Yes | None in Terra code | Allocator's | — |
| Flix | Reachable data; resources (no `finally`) | No | `OutOfMemoryError` | `StackOverflowError` | JVM's | JVM's | `List.map` builds the list twice |
| Links, PureScript | Links: server mailboxes for vanished clients; PureScript: closures, `Ref`s, un-killed fibers | No | Yes | Yes (PureScript: common; Links: raise the OCaml stack limit) | Host's | Host's | A copy per record update (PureScript) or tier crossing (Links) |
| Nix | Retention (conservative scanning; closures keep their whole `Env`) | No | Yes | `max-call-depth exceeded` | Stop-the-world marking | — | `//` and `++` copy per step |
| CUE | Long-lived Go hosts | No | Exponential cases | Fixed evaluator cases | Go's | — | An unshared reference is evaluated again |

### 3.13 Proofs and erasure

Three answers to "does the prover know about memory?" appeared in the original thirteen; Batch A adds a fourth and gives the first two more precedents. Batch B, the provers, adds the most evidence of any batch: two more ways for the prover to see memory (F*'s two low-level tiers, Dafny's heap in the logic), the language in which other languages' ownership is proved (Rocq), and the clearest statement of what quantities do and do not do for memory (Idris 2, Agda). They follow the Batch A entries below.

**Rattle: everything, in separation logic.** Heap safety is not in MIR's semantics at all; it is proved from allocator contracts that issue a right to free each block.

```antt
-- Rattle (real, library/core/specs/Lemmas/Unsafe/Allocator/Safety.antt, statement)
-- While the heap's life lasts, no step of a client reaches byte i of a block that it has given back.
pub no_use_after_free :
    {ν : Lifetime} (P : Assertion) (life : Lifetime) (p : Pointer) (i rest : ℕ) (τ : Token)
    → τ.lifetime ⊑ ν
    → P ⇛ raw_bytes (offset_by p i) 1
    → P ∗ included ν life ∗ borrow life (bytes_at p (i + (1 + rest))) ∗ alive τ ⇛ never
```

Its `&mut` final values use ghost names instead of prophecy variables: "Ownership never depends on a last value, so there are no prophecies" ([rattle §5](../languages/rattle/memory.md#5-aliasing-sharing-and-mutation); compare Creusot's prophecies in [primer §12.10](../memory-concepts.md#1210-formal-verification)).

**Lean: nothing.** "Lean's proof logic works at the level of pure functional programs, not the underlying implementation" (FPIL). Counts, sharing and copies are invisible to theorems; a Lean model of the runtime's counter arithmetic exists, but it "verifies the counter arithmetic, not the compiler's insertion of `inc`/`dec`".

```lean
-- Lean 4 (real, tests/verif/Verif/runtime/RC.lean): proofs about the runtime, not about programs
theorem run_never_frees (rc : Int32) (ops : List Op) (h : isNeverFreed rc) : ...
```

**Bend 2: affinity, not memory.** Live code is checked for affinity; dead code (types, `-` arguments, proofs) is erased and may use anything any number of times. "There are no proofs about the heap, counts, borrows or the scheduler." Affinity also constrains proofs: a hypothesis used twice must be `+`, so only `Data` evidence can be reused.

```python
# Bend 2 (real, BendTT §2.3): a law is dead code, so f may appear four times
law twice:
  for f: Nat -> Nat
  for x: Nat
  {f(f(x)) == f(f(x)) : Nat}
```

**ATS: the type system is the memory prover.** Views are linear propositions; the PADL 2005 paper notes that extending a function's view with untouched views "essentially corresponds to the frame rule" of separation logic, and *To Memory Safety through Proofs* proves the type system sound against a store model. Everything left of `|`, every `prval`, `prfun`, `fold@` and static argument is erased before C generation, so a proof about memory "does not exist in the binary" ([ats §14](../languages/ats/memory.md#14-proofs-and-erasure)). Unlike Rattle, it is the programmer who writes these proofs, by hand, with no automation beyond linear arithmetic, and `praxi` axioms are trusted with no record of which a function depends on.

**SPARK, Move and Rust's verifiers: ownership so the prover can ignore the heap** (new with Batch A). Forbid aliasing of mutable data, and the verifier can treat a pointer as a value. SPARK says so directly: "Access values are modeled by their designated values, without addresses or a shared heap. Updating a designated value is a functional update of the access value, just like updating a component of a record" ([spark §14](../languages/spark/memory.md#14-proofs-and-erasure)). The Move Prover does the same to references:

```move
// Move (real, TACAS 2022 paper): "elimination of references", so no aliasing to reason about
fun increment(x: &mut u64) { *x = *x + 1 }
fun increment_field(s: &mut S) { increment(&mut s.f) }
// ⟹ the prover's view
fun increment(x: u64): u64 { x + 1 }
fun increment_field(s: S): S { s[f = increment(s.f)] }
```

Both use prophecies for values seen through a mutable borrow (SPARK `At_End_Borrow`; Move's `$Mutation(v, f)` by default since 2026), as Creusot does for Rust, which has no prover of its own: Prusti, Creusot, Verus, Aeneas, Kani and Flux all build on `&mut` uniqueness ([rust §14](../languages/rust/memory.md#14-proofs-and-erasure)). None of these provers re-proves the ownership discipline; the type system's guarantees are assumed.

Koka, OxCaml and Effekt prove their memory schemes **about calculi, on paper or in Rocq, not about the compiler**: Perceus is "garbage-free" and frame-limited reuse is bounded (paper proofs, not mechanised); OxCaml's data-race freedom is machine-checked in Rocq/Iris (POPL 2025) and its locality/uniqueness soundness proved on paper (ICFP 2024); System C (Effekt) is mechanised in Coq but says nothing about counts or stacks.

**F\*: the prover sees memory, and the GC goes without linear types** (new with Batch B). F* runs one source through three memory tiers ([fstar](../languages/fstar/memory.md)): ML-style code on OCaml's GC or on Cherry's reference counts, and two GC-free tiers in which memory is in the logic. In **Low\***, memory is a "hyper-stack" of regions defined as an F* data structure; every stateful function states what is `live`, what is `disjoint` and what it `modifies`, and Z3 proves it. In **Pulse**, a function's specification states what it *owns* (`pts_to`, fractional permissions), the checker infers frames, and PulseCore proves the logic sound in F* (~15,000 lines; its interpreter `run` and native compilation are trusted). The same function in both, then the C KaRaMeL emits:

```fstar
// F* Low* (real, doc/book/code/MemCpy.fst at 19c09a029f, abridged): liveness, disjointness and modifies in the type
let malloc_copy_free (len:uint32 { 0ul < len }) (src:lbuffer len uint8)
  : ST (lbuffer len uint8)
       (requires fun h -> live h src /\ freeable src)     // src came from malloc, whole buffer
       (ensures fun h0 dest h1 -> live h1 dest /\ (forall (j:uint32). j < len ==> get h0 src j == get h1 dest j))
  = let dest = malloc 0uy len in
    memcpy len 0ul src dest;                             // memcpy requires live, disjoint, and modifies dest only
    free src;                                            // after this, src is not live: any later use fails to verify
    dest
```

```pulse
// F* Pulse (real, doc/book/code/MemCpy.fst, F* master): ownership in the spec; no `disjoint` is needed
fn malloc_copy_free (v:V.vec U8.t) (len:SZ.t)
requires v |-> 's
requires pure (V.length v == SZ.v len /\ V.is_full_vec v)
returns u:V.vec U8.t
ensures u |-> 's                     // caller now owns u; v's ownership was consumed by free
{
  let u = V.alloc 0uy len;
  memcpy_vec len v u;
  V.free v;
  u
}
```

```c
/* (real, doc/book/code/out/MemCpy.c, from the Low* version): "contains no additional runtime checks" */
uint8_t *MemCpy_malloc_copy_free(uint32_t len, uint8_t *src)
{
  KRML_CHECK_SIZE(sizeof (uint8_t), len);
  uint8_t *dest = KRML_HOST_CALLOC(len, sizeof (uint8_t));
  MemCpy_memcpy(len, (uint32_t)0U, src, dest);
  KRML_HOST_FREE(src);
  return dest;
}
```

Pulse needs no `disjoint` because full ownership of `dest` plus any permission on `src` would exceed 1.0 if they were the same buffer. Two lessons came from F*'s own history. Low\*'s logic "lacked any structural notion of separation", so proofs about pointer-rich code scaled badly ("more than six months" for a doubly linked list) and Low\* moved out of the standard library in 2026, HACL\* frozen on an older F\*. And F* dropped affine types in 2015 for complexity; its Everest retrospective now writes that "one might argue that F★ should have retained support for affine types, allowing it to more easily verify Rust-style code today". The GC-free tier is therefore a second language inside the first, not a mode of the same code.

**Dafny: the heap is in the logic, and aliasing is a proof obligation** (new with Batch B). Dafny frees nothing; its verifier models the heap as a map from (object, field) to value, every function takes the heap as an argument, and a `reads` clause becomes a frame axiom over two heaps ([dafny §14](../languages/dafny/memory.md#14-proofs-and-erasure)). The cost was measured by the largest user: VeriBetrKV moved 91% of its code to a linear-types fork, reporting "28% fewer lines of proofs and 30% shorter verification time overall", because under dynamic frames "the SMT solver must then reason about these arbitrarily complex expressions … [which] painfully slows verification". Mariposa later measured the linear version as "only slightly more stable"; the fork was never merged, and the same group went on to build Verus on Rust's ownership ([§3.5](#35-linearity-affinity-uniqueness-in-the-types)).

**Rocq: the place where other languages' ownership is proved** (new with Batch B). Gallina itself has no memory: values are terms, and the logic cannot observe sharing. What Rocq contributes is the logics ([rocq §14](../languages/rocq/memory.md#14-proofs-and-erasure)). In **Iris**, freeing is consuming a resource: `wp_free` takes the points-to `l ↦ v` and returns nothing, so no later proof step can load `l`. **RustBelt** turns Rust's lifetimes into Iris resources, and a `&mut` *type* is defined as a borrow of the pointee's ownership:

```coq
(* Iris (real, iris_heap_lang/primitive_laws.v) *)
Lemma wp_free s E l v :
  {{{ ▷ l ↦ v }}} Free (Val $ LitV (LitLoc l)) @ s; E {{{ RET LitV LitUnit; True }}}.

(* λRust (real, lifetime/lifetime_sig.v): borrowing P for κ; the inheritance returns P once κ is dead *)
Parameter bor_create : ∀ E κ P,
  ↑lftN ⊆ E → lft_ctx -∗ ▷ P ={E}=∗ &{κ} P ∗ ([†κ] ={E}=∗ ▷ P).
```

**CompCert's memory model** gives the compiler-level view: blocks that are never reused, a permission per byte, and an `alloc` that "never fails: we are modeling an infinite memory", so use-after-free is *stuck* (undefined) and the compiler theorem says nothing about it. **CertiRocq** shows the trust boundary of a verified runtime: its end-to-end theorem assumes the C collector meets `runtime_input_spec` and explicitly allows "runs out of memory"; the collector was verified in VST in 2019, and in December 2026 its authors reported that "this specification was too weak to prove the clients correct. When we strengthened the specification, we found that the C program (the GC) did not satisfy the correct specification" (Wang, Stark, Appel). Iris's logic is affine, so like Pulse it does not rule out leaks.

**Idris 2 and Agda: what quantities deliver for memory is erasure** (new with Batch B). Idris 2 guarantees that anything at quantity 0 is absent at run time and rejects programs that would need it; that is the feature its author ranks highest, and the one Atkey's QTT paper opens with (a length-indexed vector that stores lengths in unary "consumes memory space quadratic in the length of the list"). Quantity 1 does not reach memory: it is dropped with the types before code generation, on every backend ([idris2 §14](../languages/idris2/memory.md#14-proofs-and-erasure)). The known failure is #3367: a metavariable solved later at a relevant quantity, after code assumed its arguments erased, compiles to code that reads `'erased`. Agda erases by three user-visible mechanisms (`@0`, irrelevance `.`, `Prop`) plus automatic forcing and erasable-type analysis (so `_≡_` and `Acc` cost nothing), keeps an unexposed `Quantity1`, and has a *formalised* erasure calculus whose extraction theorem holds only under restrictions on erased matches, which is why Agda 2.9 split `--erased-matches` into five levels; 2.8 fixed two bugs where erased code survived into binaries ([agda §14](../languages/agda/memory.md#14-proofs-and-erasure)).

Haskell and the specification languages add three smaller facts. GHC erases types, coercions and multiplicities, but **not** type-class dictionaries, which are run-time records unless specialised; Liquid Haskell's proofs are `()`-typed functions erased by laziness, never forced. P's verifier encodes values directly as SMT values because value semantics leaves no heap to model. TLA+ and Quint have no memory, and model it as data instead: a `freed` set and an invariant is how protocol-level use-after-free is found ([§4.6](#46-use-after-free--use-after-move)).

| Language | Prover sees memory? | Erasure mechanism | Memory-relevant proofs |
| --- | --- | --- | --- |
| Rattle | Yes (separation logic, ownership in the logic) | Ghost fields, parameters, `Seen<T>`, `&mut` ghost names | `checker_is_sound`, allocator safety lemmas, proved mimalloc-style heap |
| Lean | No | Universe-based (`Prop`), `◾` placeholders | RC counter model; erasure makes `ptrEq` not imply equality |
| Bend 2 | Affinity only | Quantity `-` (dead code) | Calculus theorems in Lean; "stop at the calculus" |
| Ship | No (Facts pass removes checks) | Modes have "no runtime tags" | Internal, not user-visible |
| Scala | No (capture sets checked, then erased) | `erased`, capture sets | Papers on the calculi, not the implementation |
| Blood | Refinements elide bounds and overflow checks (Claimed); unproved `requires`/`ensures` become traps; nothing shows the user-facing prover reasoning about aliasing (Unknown) | Unknown | Ownership checked twice, the second time on the compiler's IR (`blood.prove.own_*`, Verified names); a `proofs/` directory ships in the std-store (contents not decoded) |
| ATS | Yes: views are the memory logic, written by the programmer | Everything left of `\|`, `prval`, `prfun`, `fold@`, static arguments | Type soundness against a store model (paper); proofs total by termination metrics |
| SPARK | Through ownership only: pointers modelled as "null or a value", no addresses | Ghost code and non-executable assertion levels; a symbol scan checks ignored ghost code is gone | Leak freedom, no null dereference, no use after free, by proof per program |
| Move | Through ownership only: references eliminated; storage as one SMT array per resource type | Spec blocks, `#[mode(spec)]` | Resource safety theorem; Borrow Checker paper proves no dangling references and no leaked locations for a formalized subset |
| Rust | No prover; external tools use `&mut` uniqueness (Creusot prophecies, Aeneas backward functions) | Lifetimes erased before codegen | RustBelt (soundness of λRust, a core calculus modelling a fragment of Rust, and of core `unsafe` libraries, in Iris/Rocq; sequentially consistent until RustBelt Relaxed, [rocq §14](../languages/rocq/memory.md#rustbelts-lifetime-logic-in-one-page)); aliasing model still not normative |
| Hylo | No prover; borrow-check ghost instructions erased | IR ghost instructions | Swiftlet progress and preservation (paper); Hylo itself unformalized |
| Koka, OxCaml, Effekt | No user prover; schemes proved for calculi | Koka: types; OxCaml: modes erased after type checking; Effekt: types | Perceus/FP² theorems (paper); OxCaml DRF (Rocq/Iris); System C (Coq) |
| Swift, Vale | No | Swift: `~Copyable`, `~Escapable`, lifetimes, compile time only | Swift: the SIL verifier checks OSSA invariants inside the compiler |
| F* | Yes: Low\* regions and `modifies` (SMT); Pulse separation logic with fractional permissions (proved sound by PulseCore) | `GTot`, `erased`, ghost functions and references, `slprop`s, permissions; `()` remains on OCaml | Per-program safety proofs; PulseCore soundness; a verified generational GC for OCaml written in Pulse (~2,000 lines of C). Cherry's RC runtime is tested, not verified |
| Dafny | Yes: the heap is a map in the logic, `reads`/`modifies` frame axioms | Ghost code (`Repr`, `Valid()`, two-state lemmas) | Frame obligations per call; Linear Dafny moved 91% of VeriBetrKV off them |
| Rocq | Gallina: no. Its libraries: Iris points-to, RustBelt lifetime logic, VST shares, CompCert permissions | `Prop` by extraction; ghost state has no run-time form | RustBelt (λRust and `unsafe` libraries); RustBelt Relaxed found a real `Arc::get_mut` race; CertiRocq GC in VST, specification found too weak in 2026 |
| Idris 2 | No | Quantity 0, checked (bug #3367); quantity 1 also erased | QTT metatheory (Atkey's realisability model mentions "in place update of memory", unused by the compiler) |
| Agda | No | `@0`, irrelevance, `Prop`, forcing, erasable types | Graded modal type theory with erasure, formalised in Agda (a calculus, not the implementation) |
| Haskell | No (Liquid Haskell sees values, not heap objects) | Types, kinds, coercions, multiplicities; dictionaries kept | Linear Haskell metatheory (POPL 2018) |
| P, TLA+/Quint, Cedar | No memory to see; TLA+ and P model resources as data | Ghost machines (P, 2013) | Cedar: Lean model of values only |
| Ur/Web | No prover; the region scheme's safety is an informal argument (ICFP 2015 §3.6) | Types, kinds, disjointness proofs, dictionaries specialised away before C | Featherweight Ur in Coq covers the type system, not the compiler or regions |
| Links | No prover | Types erased (except table row types the query compiler needs) | `F°eff` (POPL 2024): "no linear value is discarded or duplicated", paper proof |
| PureScript | No prover | Types erased; **dictionaries kept** as run-time objects unless an optimiser inlines them | — |
| Flix | No prover | Regions erased to `Global`, `Read`/`Write` to `IO` | No published soundness proof of the 0.82 region system |
| Julia | No prover; types **not** erased (every heap object carries its type) | — | — |
| Others (Zig, TS, Python, C#, Wing, Unison, Elixir, Terra, Nix, CUE) | n/a (no prover) | Types erased, or (Elixir, Nix, CUE) dynamically checked | — |

The primer used to add what no studied language did: [QTT](../memory-concepts.md#54-idris-2-quantitative-type-theory) checks types at quantity 0, so one annotation gives both erasure and linearity. Changed with Batch B: Idris 2 now has its own page, which confirms the erasure half and shows the linearity half stops at the type checker ([idris2 §6](../languages/idris2/memory.md#the-docs-on-linearity-for-memory)). [ATS views](../memory-concepts.md#56-ats-linear-proofs-of-ownership) used to sit beside it as a primer-only technique; ATS now has its own page. This page used to repeat the primer's answer to "does linearity remove the GC in a dependently typed language?": "not in any shipping" one. Changed with ATS: ATS2 is a shipping (2013; last release 2020) language with DML-style dependent types in which linear code runs with no GC at all (its Arduino programs use neither GC nor `malloc`). The answer holds only for full Martin-Löf-style dependent types; ATS's indices come from a separate, decidable static language, not from programs, and its non-linear values still need a GC ([ats corrections](../languages/ats/memory.md#corrections-applied-to-other-pages)). The primer now says the same ([primer §12.11](../memory-concepts.md#1211-dependent-types-and-linearity)). Changed with Batch B: the question "does a full dependently typed language ship without a GC?" now has a yes that does not go through linear types. F*'s Low\* and Pulse tiers compile to C with no GC and no RC, the absence of use-after-free proved per program in a logic over memory (HACL\* ships in Firefox and the Linux kernel). "Does *linearity* remove the GC in a full dependently typed language?" is still no: Idris 2's quantities are erased on every backend.

### 3.14 Other targets, especially JavaScript

On a JS host there is already a tracing GC. Each model must say what it becomes there ([primer §12.8](../memory-concepts.md#128-compiling-to-javascript-or-wasmgc)).

```text
Bend 2 (real, BendRT §9): "The same rewritten definitions print as plain JavaScript over the host's garbage
collector … tail calls trampoline, forks run in sequence."  "JS keeps no count and runs on."
WONTFIX #872: "the arm JS takes may duplicate an affine value"

Scala.js Wasm (real, emitter readme): "All our heap values are allocated as GC data structures.
We do not use the linear memory of WebAssembly at all"

Pyodide (real): "To avoid memory leaks, you must store the PyProxy and destroy() it when you are done with it.
... Alternatively, you can declare the PyProxy with using."

Blood (Real: hex INTERFACE.md): "Reuse frame scratch and call `.free()` when a temporary buffer's owner finishes."

Rust (real, wasm-bindgen guide): "By default wasm-bindgen does use the TC39 weak references proposal if support is
detected", so a FinalizationRegistry frees Rust memory when a forgotten JS wrapper is collected.

Swift (real, JavaScriptKit JSClosure.swift): "release() must be called on JSClosure objects manually before they
are deallocated"
```

```ts
// TS page (sketch): consuming a Rust-owned value from TypeScript through wasm-bindgen
using parser = new WasmParser(input)   // [Symbol.dispose] → frees the Rust allocation
const ast = parser.parse()             // `ast` may itself be another wrapper to dispose
```

| Language | JS / Wasm target | What the memory model becomes there |
| --- | --- | --- |
| TS, Wing | JS only | Native fit |
| Bend 2 | JS (sequential) | Host GC; no counts; arrays are the caller's JS arrays ("copy it first if you keep it") |
| Scala | Scala.js (JS GC), Wasm (WasmGC) | Host GC; boxing mostly vanishes on JS; no struct flattening in WasmGC |
| Ship | `Ecma` backend | Host GC; modes presumably erased; whether `@ unique` pipelines stay in place on JS is **unverified** |
| Blood | wasm32 module (`blood_alloc`/`blood_free`, `__blood_last_trap_ptr`); no JS backend; also a "BIR VM" interpreter | Same model in linear memory with its own allocator (bump pointer + 28 size-class bins, `memory.grow`); the JS host frees by hand |
| C# | Wasm runtime with its own GC in linear memory (general knowledge on the page) | A second GC inside Wasm |
| Zig | Wasm linear memory, `wasm_allocator` | Same manual model |
| Python | Pyodide (Emscripten) | Two memory managers; every proxy to JS needs `destroy()` |
| Lean | No user target (runtime builds with Emscripten) | Same RC in Wasm |
| Rattle, Vine, Unison | None | — |
| Koka | JavaScript (`js`, `jsnode`, `jsweb`); Wasm via Emscripten | JS: host GC, Perceus passes skipped, every `Cons@ru` allocates; semantics kept. Wasm: the same RC in linear memory. `fip` still checked on JS, guaranteeing nothing there |
| Effekt | JavaScript (default) and Chez; LLVM native | Host GC; mutable state under multi-shot restored by snapshottable arenas (O(1) snapshot, O(writes) restore) instead of stack copies |
| OxCaml | `js_of_ocaml`, `wasm_of_ocaml` (WasmGC) | Host GC; modes erased; effects by CPS, JSPI or Wasm stack switching; `Effect.perform` "may not function correctly on Js_of_ocaml" without the `Handler.t` token |
| Rust | Wasm linear memory with its own allocator; no JS backend | Handles both ways; exported structs freed by `.free()` or a `FinalizationRegistry`; cross-heap cycles leak |
| Swift | Wasm (official SDK) in linear memory; JavaScriptKit | ARC in linear memory; JS objects by handle; `JSClosure` released by hand |
| Hylo | Wasm via LLVM (a fork's npm package); no JS backend | Same model in linear memory |
| ATS | ATS2 atscc2js/py/php/erl; ATS3 emits JS and Python first | Host GC; views and pointers unused on those targets |
| Vale, Move, SPARK | None (Vale's `--wasm` flag and an empty ValeJS repository; Move VMs only; SPARK no JS or maintained Wasm) | — |
| Idris 2 | JavaScript backends (Node, browser); RefC compiled to 32-bit Wasm with Emscripten | JS: host GC, quantities erased, constructors as `{h, a1, …}`, big integers as `BigInt`. Wasm: RC in linear memory, no threads |
| Agda | JavaScript backend (official, low usage); agda2lambox → Peregrine → Wasm | JS: host GC, `BigInt` naturals, **lists as arrays with copying cons** (O(n²) recursion), non-memoised lazy `let`s |
| Rocq | jsRocq (the prover); `js_of_ocaml` on extracted OCaml; CertiRocq Wasm (unexamined) | Host GC |
| F* | No current JS target; KaRaMeL Wasm ("nothing is ever freed", last changed 2022); KaRaMeL Rust | Rust: buffers become slices, `free` a no-op ("Rather than error out, we do nothing"), pointer arithmetic becomes `split_at_mut` that may throw at run time |
| Dafny | JavaScript (and C#, Java, Go, Python) | Host GC; `int` is a `bignumber.js` object per value; sets and maps are arrays with linear-time membership |
| Haskell | wasm32-wasi and JS backends (technology previews) | Wasm: GHC's own GC inside linear memory, `JSVal` handles, cross-heap cycles "can't be automatically recycled". JS: host GC; callbacks released by hand (`releaseCallback`) |
| Racket | None in the distribution; RacketScript (community) | JS GC; no continuations |
| Cedar | Wasm (`@cedar-policy/cedar-wasm`) running the Rust engine; Go reimplementation | Rust ownership in linear memory |
| P, TLA+/Quint | None for programs; Quint's front end and evaluator on Node; everystate on Wasm | Checker's |
| Ur/Web | **One source, two memory models**: regions on the native server, the browser's GC for client code | "this warning only applies to server-side code, as client-side code runs in a normal JavaScript environment with garbage collection": a function that keeps functions as data compiles for the browser and is rejected for the server |
| Links | JavaScript client (main), WasmFX branch | Browser GC, CPS closures for every continuation; Wasm GC for values and WasmFX stacks for continuations on the branch |
| PureScript | JavaScript (main); Erlang, Chez, Go backends | The host's collector; immutable values and no identity survive every backend unchanged |
| Elixir | None official; Popcorn runs a BEAM in Wasm; Gleam (another BEAM language) compiles to plain JS objects | Popcorn: the VM's own per-process heaps inside Wasm linear memory (inferred from its README) |
| Julia | No JS or official Wasm target; GPU kernels | GPU kernels may not allocate on the GC heap, so `isbits` structs and `StaticArrays` are the device data model |
| Terra | GPUs (CUDA, AMD, SPIR-V); Wasm calling convention in the code generator (unverified as a target); no JS | Same manual model |
| Flix | None; the Wasm project notes "WebAssembly does not provide a garbage collector, which complicates running larger programs" | — |
| Nix, CUE | Snix evaluator in the browser ("snixbolt", presumably Wasm, unverified); CUE's Go evaluator in Wasm for the playground | The evaluator's own GC or `Rc` inside Wasm |

The pattern across inputs: static guarantees (uniqueness, linearity, affinity, modes) erase cleanly on a GC'd host; count-based reuse is either lost or would need emulated counts, and **no studied language runs RC-with-reuse on JS** (also noted in [runtime.md §12.7](./runtime.md#127-rc-on-js)). Batch A confirms this from the source: Koka's Perceus passes run only inside the C code generator, so its JS backend has the same Core without dup/drop ([koka §15](../languages/koka/memory.md#15-other-targets)). Several languages already run one strategy native and another on JS: Bend (affine + hot-type RC on C, host GC on JS), Scala (Immix/none on Native, host GC on JS), Koka (Perceus on C, host GC on JS) and Effekt (RC + segmented stacks on LLVM, host GC + CPS + arenas on JS). Bend shows the cost: semantics can diverge (an affine value duplicated on the JS arm). Koka shows a subtler one: TRMC mutates a partially built structure in place on JS too, so its JS runtime checks whether any handler in scope may resume more than once before using the in-place version. Batch B adds three more one-source, several-memory-strategies languages: Idris 2 (Chez GC, JS GC, RefC counts), F* (OCaml GC, Cherry RC, manual C under Low\*/Pulse, "Prototype on OCaml, ship C"), and Dafny (five GC targets, two RC targets that leak cycles the GC targets collect, so leak behaviour differs per target). Two Batch B JS backends show the other cost, data representations chosen for the host rather than for the language: Agda's copying-cons arrays and Dafny's linear-search sets. Batch C adds the clearest precedent for one source with two memory models split by *tier* rather than by build: Ur/Web runs the same functions under request regions on the server and under the browser's GC, and the difference is visible to the programmer as a server-only compile error ("Anonymous function remains at code generation"). PureScript shows the converse: a language designed for the JS host, whose memory semantics (immutable values, no observable identity, scoped resources) carries unchanged to its Erlang, Chez and Go backends. *(analysis)* That is the shape a native-without-a-GC language with a JS target would need to keep stable across targets.

### 3.15 Performance evidence and how far to trust it

| Claim | Source | Trust |
| --- | --- | --- |
| Disabling reuse slows `rbmap` 3.23×; all-atomic counts slow `unionfind` 2.31×; updates on shared trees 4.72× slower | Lean, *Counting Immutable Beans* Fig. 6 (2019) | Measured; old compiler and runtime |
| Atomic counts: 5% to 59% slowdown | Perceus TR §4 (Koka; confirmed on the Koka page) | Authors' benchmarks |
| Koka rbtree (42M insertions) "within 10% of" C++ `std::map`; Java "almost 10× the memory"; without reuse "more than 2× slower" | Perceus TR §4, Koka 2.0.3 | Authors' allocation-heavy benchmarks; they warn against cross-language reading |
| FIP BST algorithms "always outperform C" for move-to-root, splay, zip trees; up to 15% slower than "equalized C" | PLDI 2024 §6 | C baseline used libc malloc |
| Swift programs spent 32% of run time on RC operations; biased RC 22.5% faster | PACT 2018 | 2018 compiler, before OSSA; Swift never adopted biased RC |
| OxCaml locals: `ocamldep` heap allocation 247 kB → 18 kB per iteration, GCs 30 → 2 per 1k, ~9% faster only with unrelated heap work | ICFP 2024 Table 1 | One program, authors' measurement |
| OCaml 5 serial programs 3.5% slower than OCaml 4, 61% less memory; effect handlers 1% mean overhead | ICFP 2020; PLDI 2021 | Pre-release multicore; microbenchmarks |
| Vale regions applied to RC: increments/decrements −73% (358M → 96M); atomic RC 962 ms vs 148 ms unsafe | Regions RC benchmark README | "only reflect how regions affect this one program" |
| ATS Arduino programs within 50 bytes of C, no GC, no malloc | ML Workshop 2015 | Measured, small programs |
| Index-based doubly linked list an order of magnitude faster than reference-based (Swift) | Racordon 2025 (Hylo) | Swift classes pay allocation and atomic exclusivity checks |
| Polonius Alpha: up to 2–3× borrow-check slowdown on borrow-heavy crates | Rust blog 2026-08-04 | Compile time, project's own |
| Move Prover: prophecy vs path encoding of `&mut`, 493.7 s vs 525.7 s on 1,641 functions | `prophecy_model.md` (2026) | Authors; verification time, not run time |
| Lean "spends only 17% of the runtime deallocating memory, while OCaml spends 90% in the GC" | Same paper, Fig. 7 | Authors caution absolute times depend on "many factors" |
| BendRT sequential 0.8–1.5× hand-written C; reading a scene through counts 8.0 → 16.5 ms; a big drop on one lane 19.8 ms vs 1.6 ms forked | BendRT, SHADERS guide | Self-reported, one machine, AI-written paper |
| Vine 63.4M interactions/s; peak heap 227 KB vs 2.78 GB allocated (`stream_primes`) | Vine docs; snapshots | Counts high; speed low (old, no hardware); 50–100× native is the page's own estimate |
| Blood: bdu 8.94 MiB RSS vs dust 113 MiB | blood-lang.org | Claimed |
| Blood: 30 MB OpenAPI description 1.4 s vs 0.6 s in Rust, because it "can't return a borrow" | thermite `scaffold.md` | Real, one workload, authors' own; measured on an older Blood before `-> view T from { p }` existed |
| Blood: few atomic RMW instructions in shipped binaries (bgrep 71 adds + 142 CAS in 591k lines) | Blood page's own disassembly | Verified, static counts only |
| Unison inline bump allocation 1.18–1.53× on allocation-heavy rows; non-moving GC costs ~3% | JIT benchmark notes | Team, one machine |
| Ship `transform_scores` 0 heap words; `count_reads(129)` 65 words ("64 words plus one allocation header") | Book tests | High as allocation counts for that input |
| Zig `SmpAllocator` matches glibc on one workload; `SafeAllocator` −24.7% time, −50.3% RSS vs `DebugAllocator` | 0.14 / 0.17 notes | Author, 3 runs |
| ZGC pause goal < 1 ms; Parallel GC for when "pauses of one second or longer are acceptable" | JDK docs | Goals, not measurements |
| Python free-threaded single-thread overhead 1–8%; memory 15–20% higher; `None` 16 → 32 bytes; incremental GC reverted in 3.14.5 for memory pressure | CPython docs, PEP 779 | Official |
| .NET DATAS: 2–3% throughput cost, >80% working-set improvement | .NET docs | Vendor, one suite |
| V8 pointer compression shrinks heap "up to 43%" | v8.dev | Vendor, "up to" |
| Rattle frees from ended threads up to 2.3× the normal cost; proved dev build used 3× the stack | Rattle READMEs | Self-measured |
| Vale generational refs +10.84% vs naive RC +25.29% on one benchmark | [vale §16](../languages/vale/memory.md#16-performance-evidence) | Vale's own modes against each other, one 2021 program, all objects on the heap, an allocator that never returned memory: not Vale's overhead against other languages (Vale page correction) |
| Wing | — | Nothing published |
| HACL\* (Low\*→C) "as fast as the fastest pure C implementations in OpenSSL and Libsodium"; Curve25519 154,580 cycles vs OpenSSL (no asm) 358,764 | HACL\* (CCS 2017) | Authors, 2017 hardware |
| Cherry (F*) vs F*'s OCaml backend 0.004× to 0.73× of OCaml time; BinaryTrees 2.558 s vs Lean 3.804 s vs Koka 2.413 s; reuse "about 2.3x faster than allocating" | `doc/ref/cherry.md` (December 2026) | Authors' suite and ports, one 24-core machine; the OCaml gap is mostly F*'s boxed integers |
| Agent-written verified GC for OCaml in Pulse: 1.01×–2.34× slower than stock OCaml 4.14 | RiSE blog, August 2026 | "very preliminary" |
| Linear Dafny: 28% fewer proof lines, 30% shorter verification; Dafny→Rust "at most 22% slower" than native Rust in 9 of 10 benchmarks | OOPSLA 2022; Dafny 2025 workshop abstract | Peer-reviewed / abstract only |
| GHC: boxed `Int` is two words; non-moving GC change cut RSS 26% "in one application"; linear packed trees >20× faster than unpack-repack | User's Guide; 9.12 notes; Linear Haskell §5.1 (2017 prototype) | Specification / single application / measured prototype |
| Racket: flonum unboxing ~10× on Mandelbrot; parallel allocation-heavy code ×3.9 at 8 threads vs ×3.7 at 4, GC time 10 → 59 ms | Racket Guide §20.2; parallel-threads post | One example; one run on an M2 |
| P: PEx 6.4 GB peak for 90,000 states; ModP's C runtime 72–80% of EPaxos peak | P docs; OOPSLA 2018 | Doc example; authors. No measurement of P's copy cost |
| TLA+ checkers: everystate 25–45 bytes per state; RaftMongo 42,034 → 371,368 states, 2 s → 14 min when made implementation-faithful | everystate README; Davis et al. 2020 | Vendor; first-hand |
| Idris 2 RefC, Agda, Rocq/CertiRocq, Cedar | No memory measurement found (Idris's benchmark script has no published results; CertiRocq's GC comments give no numbers) | — |
| Ur/Web: production app resident set "only about 10 MB" after days; 2.4 GB after the heaviest load test (1000 users, 8 cores); regions "can reduce the high-water mark … by arbitrarily much" | ICFP 2015 §4.2, §3.6 | Author-run, one machine; the region claim is qualitative |
| Elixir: new process 327 words (OTP 27); loss of sharing 22 → 4,094 words | Efficiency guide | Reproducible sizes; no pause or throughput comparison exists |
| Julia: full GC in a fresh session 0.035 s (1.12) → 0.0005 s (1.13) once image objects stay marked; `work(5_000_000)` 1.70 s → 0.57 s; view vs copy 0.001 s / 16 B vs 0.003 s / 7.6 MB | Julia 1.13 highlights; manual | Vendor, one machine (Apple M4 Pro) |
| Terra: DGEMM within 20% of ATLAS; Orion stencils 2.3–3.4× hand-written C; AoS vs SoA bandwidth | PLDI 2013, 2014 | Authors, 2013–2015, one machine; nothing on allocation |
| Nix: 24 → 16-byte `Value` cut maximum heap ~20%; parallel marking `nix search` 24.3 → 18.9 s; `//` change ~20% less allocated; Determinate Nix: 65% of futex waits in the GC under parallel evaluation | Nix 2.30–2.32 release notes; vendor blog | Maintainers, named workloads, one machine |
| CUE: Billion Laughs linear after structure sharing (203 unifications); `cue cmd` 40 tasks ~500 MB → ~125 MB | Issue #2854; v0.18 notes | Project's own |
| Flix, Links, PureScript | No memory measurements published | — |

No input compares memory models on the same program. The only reproducible-by-construction numbers are Vine's interaction counts and Ship's allocation counts; every wall-clock figure for the newer languages is self-reported. Batch A does not change this: Koka's and Vale's numbers are the authors' own, Hylo has no benchmark of Hylo programs, and Move, SPARK and Effekt publish no memory-overhead measurement. Batch B comes closest: Cherry's suite runs the same programs on F*'s RC backend, its OCaml backend, Lean 4.37.1 and Koka 3.2.9, but the authors ported the programs themselves and ran them on one machine. Linear Dafny is the only input that measures one memory/aliasing discipline against another on the same system (proof size and verification time, not run time). Batch C adds no such comparison: Ur/Web's and Elixir's no-GC-pause claims are design statements confirmed in source, not measurements against another runtime, and Julia's and Nix's figures compare a collector against its own earlier version.

### 3.16 What it costs the programmer: real error messages side by side

Compile-time rejections (the static languages):

```text
Rattle   error: a value that can't be dropped is lost here; pass it on, or give its type `Drop` by a derive or a bound
Rattle   error: this is moved while it is borrowed
Bend 2   - expected : k0
         - observed : k0 (consumed more than once)
Bend 2   Note: +res can be used many times, so its type must be Data.
Vine     error: cannot drop `None`
Vine     error: cannot fork `Drop`
Ship     cannot satisfy `@ unique`: field `.code` projected from `@ aliased` binding `p`
         Fix: call `Std.String.Buf.freeze(p.code)` when `p` is aliased, or take `p: UnitOut @ unique`.
Ship     ;> returns `user`, which may be local, but its result is global
Scala    Note that capability f cannot be included in outer capture set 's3.
C#       CS8352 Cannot use variable '{0}' in this context because it may expose referenced variables outside of their declaration scope
C#       CS4013 Instance of type '{0}' cannot be used inside a nested function, query expression, iterator block or async method
Zig      error: returning address of expired local variable 'x'
TS       2850: The initializer of a 'using' declaration must be either an object with a '[Symbol.dispose]()' method, or be 'null' or 'undefined'.
Wing     error: Variable cannot be reassigned from inflight
Unison   {Scope s6} is not a subtype of {}
Blood    the view outlives its lender: `.to_owned()` or `.clone()` where it is kept, or return `-> view T` to hand back the parameter itself
Blood    a `linear` value must be consumed exactly once: pass it on to the function that consumes it (`close(move x)`, `send(move x)`), or return it
Blood    a slice or view leaves the `Arena` block that supplies it: return an owned value
Rust     error[E0382]: borrow of moved value: `s1`   … help: consider cloning the value if the performance cost is acceptable
Rust     error[E0373]: closure may outlive the current function, but it borrows `v`, which is owned by the current function
Swift    error: 'x' used after consume   note: write 'copy x' to keep 'x' valid after this consume
Swift    error: lifetime-dependent value escapes its scope
Hylo     error: illegal 'inout' access
Hylo     error: no given instance of 'Deinitializable<S>' in this scope
Vale     Can't use local that was already moved: a
Koka     the variable x is used multiple times (causing sharing and preventing reuse)        (fip warning)
OxCaml   Error: This value is contended but expected to be uncontended.
OxCaml   Error: This local value escapes its region   Hint: This argument cannot be local, because this is a tail call
ATS      error(3): the linear dynamic variable [xs] needs to be consumed but it is preserved with the type [...] instead.
ATS      error(3): unsolved constraint: C3NSTRprop(C3TKmain(); S2Eapp(S2Ecst(le); ...)))
Move     error[E06001]: unused value without 'drop'
SPARK    error: dereference from "X" is not readable   + object was moved at line 11 [E0010]
SPARK    medium: resource or memory leak might occur at end of scope
Effekt   Capture x escapes through type () => Unit at {x, y, io} inferred as return type of local.
Idris 2  Error: While processing right hand side of foo. There are 0 uses of linear name y.
Idris 2  m is not accessible in this context                                              (erased value used)
Agda     error: [DefinitionIsErased] Identifier c is declared erased, so it cannot be used here
F* Pulse - Cannot prove:  pts_to s 0   - In the context:  emp                            (returning a stack reference)
F* Pulse - Cannot prove:  pts_to #a r #1.0R (reveal #a _)   - In the context:  pts_to #a r #p (reveal #a w)
Dafny    Error: modified field could not be proved to be in the current modifies clause
Dafny    Error: insufficient reads clause to invoke function
Haskell  • Couldn't match type ‘e0’ with ‘e’ … because type variable ‘e’ would escape its scope   (Bluefin)
TLC      Declaring symmetry during liveness checking is dangerous. It might cause TLC to miss violations of the stated liveness properties.
Flix     >> Unable to unify the types: 'r' and 'rc'.                                       (a region value escaping, E6794)
PureScript  The type variable r, bound at … has escaped its scope, appearing in the type t1 -> t2 (STRef r0 Int)
Links    Type error: Variable r has linear type `(Bool) {}~@ Int' but is used 2 times.     (control-flow linearity on)
Terra    goto crosses the scope of a deferred statement
Ur/Web   Anonymous function remains at code generation                                    (a closure needed at run time on the server)
CUE      c.d: structural cycle
```

(Blood's texts are Verified strings in the compiler binary; how they render is unknown. Swift's are templates from the diagnostic tables; Koka's `fip` messages are warnings, not errors. Hylo's tour promises friendlier, fix-it messages, e.g. "pass `v.copy()` … instead", that no compiler prints. Batch B's are real, from docs, tests or `.expect` files, abridged to one line; Dafny's frame errors often appear instead as "a postcondition could not be proved on this return path", pointing at the postcondition rather than the missing frame. Batch C's are real, abridged: Flix's and PureScript's escape errors are unification failures that a reader decodes only by knowing the `runST` trick; Terra's are scheduling rules for `defer`, not safety rules; Ur/Web's arrives after type checking and points at generated code.)

Run-time failures (the dynamic ones):

```text
Lean     INTERNAL PANIC: array marked by `Array.markLinear` was used non-linearly
Python   BufferError: Existing exports of data: object cannot be re-sized
Python   ValueError: operation forbidden on released memoryview object
TS       TypeError: Cannot perform ArrayBuffer.prototype.transfer on a detached ArrayBuffer
Zig      [SafeAllocator] (err): leaked [addr: 7d9d890fc010, len: 132 (0x84) align: 4] allocated at:
Vine     Error: the net created a vicious circle
Unison   reflectValue: cannot prepare value for serialization: foreign value
Vale     Tried dereferencing dangling reference! Exiting!
Swift    Simultaneous accesses to 0x600000c04230, but modification requires exclusive access.
Effekt   PANIC: Continuation invoked itself
TLC      Estimates of the probability that TLC did not check all reachable states because two distinct states had the same fingerprint
P        PFrozenMutationException                                                    (mutating a map key after insertion)
Racket   exn:fail:out-of-memory                                                       (under a custodian limit)
Ur/Web   Memory limit exceeded (heap)                                                 (past `limit heap`)
Nix      error: stack overflow; max-call-depth exceeded
Nix      error: infinite recursion encountered                                        (black-holed thunk)
Nix      error: Cannot delete path '/nix/store/…-hello-2.12' since it is still alive.  (store GC refusing a live path)
```

| Burden | Where it shows |
| --- | --- |
| Lifetime errors dominate the static checkers | Rattle's 445 expected-error files: "a lifetime may not live long enough" 193, "a borrowed value doesn't live long enough" 85; Rust's community name "fighting the borrow checker", and ten years from lexical to flow-sensitive checking (Polonius still not on stable) |
| Invisible performance cliffs | Lean ("understanding whether a value is referred to uniquely may require reading the whole program", FPIL), Koka (`example-bad`: using `xs` after `rev` copies it), Swift (CoW copies and get/set accessors, found only by profiling), Ship (copy fallback), Bend (one shared binder makes a whole type hot), Vine (`is_empty(x)` "clones the whole list"); Batch B: Haskell (space leaks "invisible in the source": the same `foldl` is fine on 100 elements and exhausts memory on 10⁸), P ("Nothing in the source shows which calls copy a large map"), Dafny (every `seq`/`map` update copies), F* Cherry (a stray reference forces a copy); Batch C: Julia (type instability and reassigned captures box silently; "the daily discipline is measuring allocations"), Elixir (a closure capturing `conn` "will still copy over all of `conn`"; a 128-byte slice keeps a 10 MB binary alive), CUE (one extra conjunct unshares a reference), Nix (`//` in a fold is quadratic) |
| Restructuring | Blood (8,980 `.clone()` in app code, trees by index, callback state moved into layers), Hylo and Move (graphs as indices or ids), Vale's linear style (destructure and rebuild containers), Koka (constructor padding for reuse), Bend (`map` rewritten per captured value), C# (sync span / async memory API halves); Batch C: Ur/Web (every cache, session and counter becomes an SQL table; server code first-order after optimisation), Elixir (data placement across processes, ETS and `persistent_term` is the architecture), Flix (a region parameter to return any mutable structure) |
| Two styles of everything | ATS (`list0`/`list_vt`, `cloref`/`cloptr`, `$delay`/`$ldelay`; "effectively two languages"), Rust (`iter`/`iter_mut`/`into_iter`), Swift (`Array`/`UniqueArray`), OxCaml (85 functions duplicated per locality mode) |
| Proof plumbing | ATS: "the need for threading linear proofs through calls … can often result in a lot of administrative code"; SPARK: prophecy annotations in loop invariants through borrows; F* Low\*: `live`/`disjoint`/`modifies` in every stateful spec, and proofs that "would regularly break because of proof instability"; F* Pulse: `fold`/`unfold` "currently very manual", hand-written intro/elim lemmas, trades in loop invariants; Dafny: `Repr`, `Valid()`, `fresh(Repr - old(Repr))` on every mutating method, and loop frames whose absence surfaces as a postcondition failure; Iris: about 100 lines of proof for a four-function spin lock |
| Two styles of the same program | Dafny and IronFleet: "first … immutable value (functional) types … In the second stage, we replace the value types with mutable heap types"; F*: ML-style code, Low\* and Pulse as separate tiers that meet only at extraction; Haskell: `[a]` vs `ST`/`IO` arrays vs linear arrays |
| Ownership in prose | C#'s `IMemoryOwner<T>` ten rules; Python's C API new/borrowed/stolen; Zig doc comments; Effekt's `C::Obj` ("A C function receiving a `C::Obj` owns that reference"); Haskell's FFI table of which pinned/unpinned array uses are sound ("GHC does not reject such unsound programs") |
| Nothing at all | TS, Wing, Unison, Python, Scala, C#, Koka and Effekt by default; Batch B: Haskell, Racket, Agda, extracted Rocq, P, Cedar, TLA+/Quint, Dafny's and F*'s ML-style code; Batch C: Ur/Web, Elixir, Julia (for safety), Links and PureScript (outside channels and `ST`), Nix, CUE; the cost moves to profiling and leak hunting (or, for TLA+, to keeping the state space small) |
| Everything by hand, nothing checked | Zig; Batch C: Terra, which adds a second, collected heap in the same process ("values from `terralib.new` are GC'd by Lua; values from `malloc` are not; both are `&T` in Terra") |

### 3.17 Run-time-checked references: generational references and group borrowing

New with Batch A. The other sections place a language by who frees and who rules out misuse; Vale and its successor Valen are the inputs' only full-language answers to "keep mutable aliasing, as in C++, and still be memory-safe without a GC or RC". Vale frees by single ownership and checks every non-owning dereference at run time against a generation number stored in the object:

```c
// Vale (real, generational-references 2023): the scheme as the author explains it
void __check(GenerationalReference genRef) {
  uint64_t currentGeneration = *(uint64_t*)((char*)genRef.alloc - 8);
  assert(genRef.rememberedGeneration == currentGeneration);
}
```

The shipped compiler differs from the blog: the default `resilient-v3` backend uses **32-bit** generations from a global counter and plain `malloc`/`free`, so a stale access goes undetected only if the slot was reused and the counter value matches (about 2^-32 per stale access; overflow handling not found, unverified). On mismatch it prints "Tried dereferencing dangling reference! Exiting!" and exits with status 14 ([vale §3](../languages/vale/memory.md#3-who-frees-and-when)). Checks are elided for owned values and values known live; a `pure` function (Prototype) treats everything that existed before the call as a frozen region with no checks.

Valen keeps single ownership and aliased mutation, but moves the check to compile time with **group borrowing**: a reference's type records the path of what it points at (`&Entity in world.entities[]`), and a mutation invalidates references *into* parts that could have been destroyed, never references *to* the mutated object. The author: "group borrowing is a sort of compile-time generational reference" ([vale successor](../languages/vale/successor.md#valens-version-paths)).

```text
Valen (real, examples/borrow_check_over_rust_boundary)
valenc-rs: At main:main.valen:19:10:
  return gem.get();
Used a borrow after invalidated.
Invalidated at main:main.valen:18:8:
  chest.replace(8i64);
```

| | Vale generational references | Valen group borrowing | Rust borrows |
| --- | --- | --- | --- |
| Aliased mutation | Allowed | Allowed | Forbidden (`&mut` unique) |
| When checked | Each non-owning dereference, at run time | Compile time, by a backward walk per function | Compile time |
| Failure | Halt (or, rarely, a missed stale access) | "Used a borrow after invalidated" | Rejected program |
| Annotations | `&`, `&&` | Paths optional (`in …`), `mut(…)` on functions | Lifetimes where elision fails |
| Status | Implemented (0.2, 2022); Vale archived | Prototype (no closures, no benchmarks, no formalisation); generational references "temporarily disabled", with non-probabilistic generational references and RC planned back on top of group borrowing | Stable |

Three related mechanisms elsewhere in Batch A are generational checks on *handles*, not references: Rust's `slotmap`-style generational indices, Effekt's generational I/O table (a use after close is `EBADF`, not a reused descriptor) and Blood's generation-checked library handles. Swift's `unowned` is the reference-counted analogue: the object's memory is kept as a zombie until the unowned count reaches zero, so a read after deinit traps. *(analysis)* For the new language the question this section raises is narrow: whether a run-time check is wanted at all where a prover could establish liveness, or only as the "Checked" fallback for accesses the prover leaves open (the Vale page asks the same, [vale assessment](../languages/vale/assessment.md#questions-it-raises)).

### 3.18 Hierarchical resource and memory owners: custodians

New with Batch B. Every other section ties a resource's lifetime to a value (linear types, RAII), a lexical scope (`using`, `bracket`, `defer`, Layers' `Scope`) or reachability (finalizers). Racket adds a fourth owner: a **custodian**, a node in a run-time tree that owns threads, ports, sockets and places, registered with whichever custodian is current when they are created. `custodian-shutdown-all` closes everything a custodian and its subordinates own, "without running user code", and a custodian can carry a **memory limit**: allocation is charged to the running thread's managing custodian, and per-custodian accounting reports "how much memory is occupied by objects that are reachable from the custodian's managed values" ([racket §9](../languages/racket/memory.md#custodians)).

Racket's file-closing Rosetta answer shows both levels: `call-with-input-file*` closes one port on any exit from its dynamic extent, and "for a whole subsystem, run it under a custodian and `custodian-shutdown-all` closes every port it opened" ([racket §18](../languages/racket/memory.md#4-open-a-file-use-it-guarantee-it-is-closed)).

| | Custodians (Racket) | Layers and `Scope` (effect) | Linear handles (Vine, Move, Idris 2) |
| --- | --- | --- | --- |
| Owner of a resource | The custodian current at creation (dynamic) | The scope that acquired it (lexical) | The value itself |
| Release | Shutdown of a subtree; no user code runs | Finalizers run with the `Exit` | Must be consumed on every path |
| Memory accounting | Per owner, by reachability; an object reachable from two custodians "is arbitrarily charged to one or the other" | None | None |
| Leak protection | Detection and bulk shutdown | Scope exit | Compile error |

*(analysis)* Custodians are the closest precedent in the set for an owner tree that matches a running deployment (a Worker, a request, a tenant) and can be killed as a unit with a memory budget. They depend on a tracing collector to define "reachable from"; under RC or ownership the same accounting would have to come from allocation sites instead. Two costs are stated on the page: two cleanup models side by side (`dynamic-wind` for scopes, custodians for subtrees), and `kill-thread` does not unwind, so only a custodian shutdown or a will closes a killed thread's ports. Batch C adds the deployed form of the same idea, Elixir's process tree, where the owner also owns the memory ([§3.20](#320-isolation-as-the-memory-model-per-process-heaps)).

### 3.19 Per-request heaps with no GC and no RC

New with Batch C. Ur/Web's server has no garbage collector and no reference counting, and frees nothing per object. Each worker thread owns a private heap; a request allocates into it by bumping a pointer; the heap is reset when the request ends, aborts or is retried ([urweb](../languages/urweb/memory.md)). Three further mechanisms make this enough for a production web framework.

**Early freeing of pointer-free sub-computations.** The compiler wraps a sub-expression whose *type* contains no pointers in a nested region, ended in O(1) ([§3.2](#32-who-frees-and-what-the-compiler-inserts)). "Not leaky" is a syntactic check on the type, and the argument for safety is purity: "any expression of a pointer-free type may be evaluated in its own region, since there is no way for pointers to flow indirectly from within an expression to the rest of the code" (ICFP 2015 §3.6).

```sml
(* Ur/Web (real, src/cjr_print.sml, abridged): a region may close around anything whose type is "not leaky" *)
val notLeakies = SS.fromList ["int", "float", "char", "time", "bool", "unit", "client", "channel",
                              "xhtml", "page", "xbody", "css_class"]
```

**All long-lived state outside the heap.** There is no server-side mutable memory at all; anything that must outlive a request goes into SQL, or into top-level constants computed once at start-up and shared read-only by every thread. That, not better inference, is what makes per-request reset sound.

**Grow by restart instead of collecting.** When the heap is too small, the runtime doubles it with `realloc`; if the block moved, every pointer into it is invalid, so it aborts and restarts the request ("instead of running garbage collection in that situation, we simply allocate a new heap of twice the original size and abort and restart the transaction"). The same reset makes transactional retry free: "undoing heap effects is a constant-time operation" (POPL 2015 §3.1).

```c
/* Ur/Web (real, src/c/urweb.c, uw_buffer_check_ctx): a moved heap invalidates the request */
new_heap = realloc(b->start, next);
if (new_heap != b->start) {
  b->start = new_heap;
  uw_error(ctx, UNLIMITED_RETRY, "Couldn't allocate new %s contiguously; increasing size to %llu", desc, next);
}
```

| | Ur/Web request heap | MLKit region inference ([primer §7.1](../memory-concepts.md#71-region-inference-toftetalpin-mlkit)) | Blood `provide { Arena }` | Zig per-request arena |
| --- | --- | --- | --- | --- |
| Regions placed by | Compiler, from "is this type pointer-free?" | Compiler, a region variable per allocation | Programmer, a lexical block | Programmer |
| Escape ruled out by | Purity + no server mutation | Region types | Compile-time check | Nothing |
| Outermost region | The request | The program (needs a GC fallback) | The block | Whatever the caller chose |
| Cost | Peak memory of a request; work redone on growth; heaps never shrink | Leaks in long loops into outer regions | Escaping data must be copied out | Unchecked |

The page corrects the primer, which concluded from MLKit that pure region inference "is not enough on its own" (the primer now notes the exception). Changed with Batch C: the claim in this page's §6.7 that regions need a fallback holds for general-purpose ML, but Ur/Web is a deployed counter-example for request-scoped pure code with an external store ([§6.7](#67-arenas-and-regions-vs-a-general-heap)). The limits are stated by its author: "this simple region-based memory management is not suitable for all applications. Rather, it is tuned to provide good performance for typical Web applications that avoid heavy computation", and heavy allocation such as a compiler's "is most likely best served by making a foreign function interface call to another language". Server code must also be first-order after optimisation, because a closure is a heap object the scheme cannot place. *(analysis)* The arrangement matches per-invocation runtimes (a Lambda invocation, a Worker request) closely: the invocation is the region, long-lived state already lives in a database or a Durable Object, and the cost that remains (no in-memory cache across invocations) is one these platforms already impose.

### 3.20 Isolation as the memory model: per-process heaps

New with Batch C. Elixir runs on the BEAM, where memory is partitioned by **process** (a green thread): each has its own stack and heap in one block, collected by its own generational copying collector, and a message is copied into the receiver ([elixir](../languages/elixir/memory.md)). Several properties that other sections treat separately follow from that one choice:

| Property | How it follows | Evidence |
| --- | --- | --- |
| No global pause | Each collection stops only its own process | ERTS *GarbageCollection* |
| No write barrier in a generational GC | Terms are immutable, so an old term can never be made to point at a young one | "this comes naturally for Erlang because the terms are immutable" |
| No data races on terms, no type discipline | Nothing is shared; the shared mutable things are a closed list (ETS, `:atomics`, `:counters`, `persistent_term`, NIF memory) | Armstrong thesis §2.4.3 |
| Deterministic resource release | Files, sockets, ports and ETS tables have an owning process; its exit closes them, for any reason | [elixir §9](../languages/elixir/memory.md#9-resources-that-are-not-memory) |
| Exact memory accounting on cancellation | Killing a process frees its heap, stack, mailbox and handles at once; no tracing needed | [elixir §10](../languages/elixir/memory.md#10-effects-continuations-and-async) |
| Per-owner budgets | `max_heap_size` kills a process that outgrows it (checked at GC) | `erlang.erl` docs |
| Location transparency | Since sending already copies, the same code sends to another machine | "Since nothing is shared, everything necessary to perform a distributed computation must be copied" |

```text
Elixir/BEAM (real, ERTS GarbageCollection): why no write barrier
"any term on the young heap can reference terms on the old heap but *no* term on the old heap may refer to a term
on the young heap. … Fortunately, this comes naturally for Erlang because the terms are immutable and thus there
can be no pointers modified on the old heap to point to the young heap."
```

The price is copying, and the exceptions it forces. Sharing is lost on every send (the guide's 22-word term becomes 4,094 words). Large binaries (> 64 bytes) are therefore kept **off-heap with reference counts** and shared by handle, and the count is decremented only at the holder's next GC, which produces the BEAM's characteristic leak: a long-lived process that keeps a 128-byte slice of a 10 MB binary keeps all 10 MB alive. `persistent_term` reads without copying but makes every update scan all processes. The atom table is never collected.

*(analysis)* This is the only model in the set that combines a GC with deterministic release of both memory and resources, and an exact memory cost for cancellation (Racket's custodians close resources deterministically, but their memory waits for the shared collector), and it gets them from granularity rather than from types. Its Elixir page lists "actor heaps managed by RC or regions instead of tracing" as unexplored; an immutable, acyclic per-process heap is exactly the precondition RC needs (no cycles), and a short-lived process is the precondition Ur/Web's reset needs. Racket's custodians ([§3.18](#318-hierarchical-resource-and-memory-owners-custodians)) are the shared-heap version of the same owner tree.

### 3.21 Four meanings of "region"

New with Batch C, which brings two more uses of the word. The primer defines a region as "a named area of memory whose objects are all freed at once"; Flix's page corrects that this is not what every language means, and the primer now says so ([primer §7](../memory-concepts.md#7-regions)). Across the set the word names four different things:

| Meaning | Frees memory? | Checked by | Who |
| --- | --- | --- | --- |
| **An arena freed as a unit** | Yes, at region end | Region types (MLKit, Cyclone), a lexical check (Blood), a proof (F* Low\*'s stack frames), nothing (Zig) | MLKit, Cyclone (primer), Blood `provide { Arena }`, OxCaml stack regions, F* Low\* frames, Zig arenas, Scala Native `Zone` |
| **A request or process heap reset as a unit** | Yes, at request or process end | Purity and the absence of long-lived mutable memory | Ur/Web (plus nested regions by type), Elixir (a process heap freed on exit) |
| **A scope that confines mutation** | No; the GC frees | A rigid type variable (`runST`), effect types | Flix (`region rc { }`, `Read[r]`/`Write[r]`, erased before code generation), PureScript `ST h`, Haskell `ST s` |
| **A logical partition for proofs** | No | The verifier | F* Low\*'s heap regions ("serve only to logically partition the heap"), Vale's `pure` region borrowing (Prototype; a frozen region elides checks), Regent's logical regions (privileges for parallelism) |

```flix
// Flix (real, book regions.md): a pure sort that mutates internally; the region frees nothing
def sort(l: List[a]): List[a] with Order[a] =
    region rc {
        let arr = List.toArray(rc, l);   // Write[rc]
        Array.sort(arr);                 // Read[rc], Write[rc]
        Array.toList(arr)                // Read[rc]
    }                                    // effects on rc removed: sort is pure; arr left for the JVM GC
```

Flix adds two uses for the third meaning that bear on effects: since 0.82 the types distinguish readers from writers, so a callback can be granted read-only access to a region, and a spawned thread may touch no region except `Global`, which gives data-race freedom for region-local data without ownership types. Its page names the open step *(the page's own option)*: pair the same `region rc { }` with real deallocation on a native target, where continuations, closures and `Global` references would have to be checked against the region too, questions "Flix shows … but does not answer because the GC hides them" ([flix §19](../languages/flix/memory.md#19-takeaways-as-options)). PureScript's page suggests the same for `ST`: "the same region discipline backed by an arena that is freed when `run` returns".

### 3.22 Memory across stages and deployments

New with Batch C. Three Batch C languages put memory on the boundary between stages, which is where the new language's shipped closures ([design §8](../design.md#8-stages)) live.

**Terra: generated code without the generator's collector.** Terra functions, types and quotes are objects on LuaJIT's GC heap while the program is built; the code they generate is manual-memory machine code that never calls Lua's runtime, so it runs on threads, GPUs and in binaries saved with `saveobj`, where Lua's GC does not exist ([terra](../languages/terra/memory.md)). The hazard is what crosses: a Lua-allocated aggregate referenced from Terra code is baked in as an integer address, correct in the JIT and meaningless in a saved binary, and nothing rejects it ([terra metaprogramming §12](../languages/terra/metaprogramming.md#12-cross-stage-values-that-do-not-travel)):

```cpp
// Terra (real, src/tcompiler.cpp): a pointer constant from the generating process becomes an integer in the code
} else if (typ->type->isPointerTy()) {
    Constant *ptrint = ConstantInt::get(
            CU->getDataLayout().getIntPtrType(*CU->TT->ctx),
            *(const intptr_t *)data);
    r = ConstantExpr::getIntToPtr(ptrint, typ->type);
```

The same split leaks in the other direction: MCJIT "can't free individual functions, so we need to leak the generated code", so a long-running generator grows its code memory monotonically.

**Links: server state moved into the client.** In the 2006 design a server function that calls the browser ends its HTTP response with its own continuation, serialised, and the browser posts it back with the result: "no state whatsoever is maintained on the server when computation is moved to the client" ([links tiers §4](../languages/links/tiers.md#4-a-call-from-server-to-client-resumption-passing)). Memory between requests is zero on the server and a string in the browser. The costs are the ones a serialised closure always has: the payload grows with the captured frames, it is unauthenticated `Marshal` output ("not type-safe"), and it names code by IR variable ids that a redeploy renumbers. The 2019 persistent-server design reverses the choice, and must then free per-client mailboxes when browsers vanish, which its 2026 branch does by result, error, socket close or a `pagehide` beacon, and otherwise not until shutdown.

**Nix: memory management for deployments.** Dolstra's thesis derives the Nix store from the heap: a store path is a pointer, the file system is memory, a missing dependency is a dangling pointer, and a closure is the reachable subgraph ([nix store §5](../languages/nix/store.md#references-are-found-not-declared), [§7](../languages/nix/store.md#7-garbage-collection-profiles-rollback)):

```text
Nix (real, Dolstra thesis §3.4, Figure 3.1, abridged)
memory                      ⇔  disk
addresses                   ⇔  path names
dangling pointer            ⇔  reference to absent component
object graph                ⇔  dependency graph
languages with enough pointer discipline to support conservative GC (C, C++)  ⇔  Nix
languages with full pointer discipline (Java, Haskell)                        ⇔  an as-yet unknown deployment style
```

| Store concept | Heap analogue |
| --- | --- |
| Store object (immutable, hash-named) | Immutable heap object |
| Reference found by scanning the output bytes for input hashes | Conservative scan |
| GC root (`gcroots/`, profiles, `result` links, open files of running processes) | Root set |
| Closure (an object plus everything it references) | Reachable subgraph; a closure copied to another machine is a complete deployment |
| Generation switch | Atomic pointer swap; rollback is switching back while the old generation is a root |
| `nix-store --optimise` | Hash-consing identical files |

Its failure is the conservative scanner's: a hash hidden in a compressed or UTF-16 file is not found, the closure is incomplete, and the program fails only after `nix copy` to another machine. One difference from a heap is named in the thesis: **resurrection**, since paths are computed deterministically and a dead one can be recreated during collection. The store also states what it cannot hold: mutable state (`/var`, database schemas a rollback cannot undo), secrets (the store is world-readable) and external resources with identity, which is the part Alchemy's engine supplies ([nix store §9](../languages/nix/store.md#9-what-the-store-cannot-express)). *(analysis)* For the new language this is the memory model of the deploy stage: artifacts are immutable hash-named values with tracked references, and the thesis's last row, "full pointer discipline", is what typed artifact values with dependencies tracked by the language (the Nix page's option, "like string context but static") would give, with no scanning.

---

## 4. Rosetta: six tasks across all languages

Long forms are in each page's §18 ([TS](../languages/typescript-effect/memory.md#18-rosetta-six-small-tasks), [Lean](../languages/lean4/memory.md#18-rosetta-six-small-tasks), [Rattle](../languages/rattle/memory.md#18-rosetta-six-small-tasks), [Bend 2](../languages/bend2/memory.md#18-rosetta-six-small-tasks), [Vine](../languages/vine/memory.md#18-rosetta-six-small-tasks), [Blood](../languages/blood/memory.md#18-rosetta-six-small-tasks), [Unison](../languages/unison/memory.md#18-rosetta-six-small-tasks), [Ship](../languages/ship/memory.md#18-rosetta-six-small-tasks), [Zig](../languages/zig/memory.md#18-rosetta-six-small-tasks), [Scala](../languages/scala3/memory.md#18-rosetta-six-small-tasks), [Python](../languages/python/memory.md#18-rosetta-six-small-tasks), [C#](../languages/csharp/memory.md#18-rosetta-six-small-tasks), [Wing](../languages/wing/memory.md#18-rosetta-six-small-tasks); Batch A: [Rust](../languages/rust/memory.md#18-rosetta-six-small-tasks), [Swift](../languages/swift/memory.md#18-rosetta-six-small-tasks), [Hylo](../languages/hylo/memory.md#18-rosetta-six-small-tasks), [Vale](../languages/vale/memory.md#18-rosetta-six-small-tasks), [Koka](../languages/koka/memory.md#18-rosetta-six-small-tasks), [OxCaml](../languages/oxcaml/memory.md#18-rosetta-six-small-tasks), [ATS](../languages/ats/memory.md#18-rosetta-six-small-tasks), [Move](../languages/move/memory.md#18-rosetta-six-small-tasks), [SPARK](../languages/spark/memory.md#18-rosetta-six-small-tasks), [Effekt](../languages/effekt/memory.md#18-rosetta-six-small-tasks); Batch B: [Idris 2](../languages/idris2/memory.md#18-rosetta-six-small-tasks), [Agda](../languages/agda/memory.md#18-rosetta-six-small-tasks), [Rocq](../languages/rocq/memory.md#18-rosetta-six-small-tasks), [F*](../languages/fstar/memory.md#18-rosetta-six-small-tasks), [Dafny](../languages/dafny/memory.md#18-rosetta-six-small-tasks), [Cedar](../languages/cedar/memory.md#18-rosetta-six-small-tasks), [TLA+/Quint](../languages/tla/memory.md#18-rosetta-six-small-tasks), [P](../languages/p/memory.md#18-rosetta-six-small-tasks), [Haskell](../languages/haskell/memory.md#18-rosetta-six-small-tasks), [Racket](../languages/racket/memory.md#18-rosetta-six-small-tasks); Batch C: [Ur/Web](../languages/urweb/memory.md#18-rosetta-six-small-tasks), [Links](../languages/links/memory.md#18-rosetta-six-small-tasks), [PureScript](../languages/purescript/memory.md#18-rosetta-six-small-tasks), [Elixir](../languages/elixir/memory.md#18-rosetta-six-small-tasks), [Julia](../languages/julia/memory.md#18-rosetta-six-small-tasks), [Terra](../languages/terra/memory.md#18-rosetta-six-small-tasks), [Nix](../languages/nix/memory.md#18-rosetta-six-small-tasks), [CUE](../languages/cue/memory.md#18-rosetta-six-small-tasks), [Flix](../languages/flix/memory.md#18-rosetta-six-small-tasks)). Snippets below are abridged from there with their labels. Batch B and C snippets are added only where they show a different mechanism; Cedar and TLA+/Quint get table rows only (Cedar cannot express five of the six tasks; TLA+/Quint express each as a model, not a program), and so do Links, CUE and Nix where their answer is a host GC's.

### 4.1 In-place map

```text
TS      (sketch)  for (let i = 0; i < xs.length; i++) xs[i] *= 2       // every alias sees the change
Lean    (sketch)  def doubleAll (xs : Array Nat) : Array Nat := xs.map (· * 2)
Rattle  (real)    for item in items.as_mut_slice() { *item = item.wrapping_mul(2); }
Bend 2  (sketch)  (b, +x) = Array.get(U32, a, i); c = Array.set(U32, b, i, (x * 2 : U32))
Vine    (sketch)  for &val in list.iter_ref() { val *= 2; }
Blood   (Sketch)  fn double_all(mut v: Vec<u64>) { for i in 0..v.len() { v[i] = v[i] * 2 } }   // call: double_all(mut xs)
Unison  (sketch)  arr = Scope.thawArray (…); doubleInPlace arr; mutable.Array.freeze! arr
Ship    (sketch)  fn double_in_place(xs: Std.Array(Int) @ unique): Std.Array(Int) … = Std.Array.map(xs, f = fn(x) { x * 2 });
Zig     (sketch)  for (xs) |*x| x.* *= 2;
Scala   (sketch)  def doubleAll(a: Array[Int]): Unit = a.mapInPlace(_ * 2)
Python  (sketch)  a *= 2                       # NumPy; a list gets a new int object per element
C#      (sketch)  static void DoubleAll(Span<int> xs) { for (…) xs[i] *= 2; }
Wing    (sketch)  for i in 0..xs.length { xs[i] = xs[i] * 2; }   // MutArray; no map in the SDK
Rust    (sketch)  fn double_all(xs: &mut [i64]) { for x in xs.iter_mut() { *x *= 2; } }
Swift   (sketch)  func doubleAll(_ xs: consuming UniqueArray<Int>) -> UniqueArray<Int> { for i in xs.indices { xs[i] *= 2 }; return xs }
Hylo    (sketch)  fun double_all(_ xs: inout Array<Int>) { … &xs[i] *= 2 … }   // old-compiler syntax; no Array in hylo-new
Vale    (sketch)  func doubleAll(arr []int) []int { … set arr[i] = arr[i] * 2; … return arr; }   // own-lending
Koka    (real)    tail fun map-tail( xs : list<a>, ^f : a -> e b ) : e list<b>   // Cons(x,xx) -> Cons( f(x), xx.map-tail(f) )
OxCaml  (sketch)  for i = 0 to Array.length a - 1 do a.(i) <- 2 * a.(i) done   // overwrite_ on a unique list: Alpha, not compiled
ATS     (real)    fun list_vt_2x{n:nat} (xs: !list_vt (int, n) >> _): void = … @list_vt_cons(x, xs1) … x := 2 * x … fold@ (xs)
Move    (sketch)  public fun double_all(v: &mut vector<u64>) { v.do_mut!(|x| *x = *x * 2) }   // Sui macro (real) over &mut
SPARK   (sketch)  procedure Double_All (A : in out Nat_Array) with Pre => (for all E of A => E <= Natural'Last / 2), Post => …
Effekt  (sketch)  xs.map { x => x * 2 }        // stdlib Array map: in place; the List map allocates (no reuse)
Idris 2 (sketch)  doubleAll : (1 _ : LinArray Int) -> LinArray Int   // … _ # arr = write arr i (v * 2) …   (real MArray API)
F*      (sketch)  fn double_all (a:A.array U32.t) (len:SZ.t) requires A.pts_to a 's ** pure (… < pow2 31) … { … a.(vi) <- U32.(x + x); … }
Dafny   (sketch)  method DoubleAll(a: array<int>) modifies a ensures forall i :: … a[i] == 2 * old(a[i]) { forall i | … { a[i] := 2 * a[i]; } }
Haskell (sketch)  doubleAll :: Array Int %1 -> Array Int; doubleAll = Array.map (* 2)   // linear-base
Racket  (real)    (vector-map! add1 v)          ; '#(2 3 4 5), v mutated
P       (sketch)  while (i < sizeof(xs)) { xs[i] = xs[i] * 2; i = i + 1; }  xs = Doubled(xs);   // argument cloned in
Rocq    (sketch)  double_from f (a.[i <- a.[i] + a.[i]]) (i + 1)   // persistent array: each set writes in place, old version a diff
Ur/Web  (sketch)  fun doubleAll (xs : list int) : list int = List.mp (fn x => x * 2) xs   // no arrays; request heap
Elixir  (sketch)  ref = :atomics.new(1_000, signed: true); for i <- 1..1_000, do: :atomics.put(ref, i, :atomics.get(ref, i) * 2)
Julia   (sketch)  xs .*= 2              # broadcast!(*, xs, xs, 2): one fused loop, no allocation; aliases see it
Terra   (sketch)  terra double_in_place(xs : &double, n : int64) for i = 0, n do xs[i] = xs[i] * 2 end end
Flix    (sketch)  region rc { let arr = List.toArray(rc, l); Array.transform(x -> x * 2, arr); Array.toList(arr) }
PureScript (sketch) ST.run do arr <- STA.unsafeThaw xs; … ST.for 0 n \i -> STA.modify i (_ * 2) arr; STA.unsafeFreeze arr
```

| Language | What happened to memory |
| --- | --- |
| TS | No allocation; uniqueness unstated; `Chunk.map` would allocate |
| Lean | In place if the count is 1; one O(n) copy if shared; abort with `markLinear` + env var |
| Rattle | No allocation; `*item * 2` would add a proof obligation that each element is < 128 |
| Bend 2 | One flat block, indexed load/store; `Array.map` allocates a fresh array |
| Vine | Each element slot rewired; peak heap stays at one list |
| Blood | No allocation; caller's `Vec` written in place; indexing instead of `for x in v`, because a loop may not write the collection it iterates (Verified message); overflow traps |
| Unison | One copy at `thawArray`; `freeze!` safe only because nothing checks "not used again" |
| Ship | Reused when unique at last use and layouts match; aliased input copies silently |
| Zig | No allocation; aliases see it |
| Scala | `Array` in place; `List`/`Vector` always allocate |
| Python | NumPy same buffer; lists allocate boxed ints |
| C# | Zero allocations; aliases untracked |
| Wing | Same JS array; immutable `Array` cannot be updated in place |
| Rust | In place by construction: `&mut [i64]` is the unique handle; no count test |
| Swift | `Array`: in place only if the buffer is unique at run time, else one silent copy; `UniqueArray`: in place by type (API unverified) |
| Hylo | Pointer to the caller's array; each `&xs[i]` is a bounds-checked projection; nothing counted |
| Vale | Owned array: no generation check, bounds check stays; a `&[]int` parameter would pay a check per access |
| Koka | If `xs` is unique, every `Cons` reused and the recursion is a loop (TRMC); if shared, a new spine |
| OxCaml | Array in place, no barrier for `int`; no checked in-place map over an immutable list today |
| ATS | Linear nodes unfolded, written, re-folded; no allocation; the proof steps are erased |
| Move | The vector stays in its local or storage cell; overflow aborts and rolls back every write |
| SPARK | The array stays where the caller put it; the overflow precondition and the postcondition are proved |
| Effekt | Array in place, aliases see it; on LLVM the list version allocates every cell fresh even when unique |
| Idris 2 | Linear array: in place, uniqueness from `newArray`'s linear continuation; `go` is only `covering`, not `total`. A pure `List` map: new cells on Chez, unique cells reused on RefC, no static guarantee either way |
| Agda | Not expressible in place: `map` allocates n cells; erasure removes the length index, not the copy |
| Rocq | Gallina `map` builds a new list; primitive arrays update in place by rerooting (termination needs fuel); in `heap_lang` the loop is ordinary and the spec says the array was updated |
| F* | Pulse: caller's buffer rewritten, no allocation, overflow ruled out by the precondition. Cherry: `IA.upd` in place when `rc == 1`; on the OCaml backend `upd` "copies the whole array" |
| Dafny | Array mutated in place; "uniquely held" is not a concept; a `seq` version allocates a new sequence every time |
| Haskell | `ST` over an unboxed `MVector` or a linear-base array: no new buffer. Pure `map` on a list or `Data.Vector` always allocates, even when unique |
| Racket | `vector-map!` mutates in place; `map` on a list always allocates |
| P | Local loop in place on the machine's own value; through a function the argument is cloned on entry and the result moved back |
| Cedar | Not expressible: no mutation, no map, no loops; the `all?` quantifier was proposed and rejected (RFC 21) |
| TLA+/Quint | A new value; the checker never sees a difference |
| Ur/Web | Not expressible in place; `List.mp` specialised to the lambda (no closure), cells bump-allocated; if the result only feeds page output, the whole computation is a nested region freed at once |
| Elixir | `Enum.map` allocates a new list; the compiler reuses a *tuple* in place only when it proves the old value dead; `:atomics` is shared mutable memory |
| Julia | No allocation for a concrete element type; nothing checks the array is uniquely held |
| Terra | Always in place; any alias sees the change |
| Flix | The `int[]` is unboxed and updated in place; converting to and from a list allocates; no way to update a unique `List` in place |
| PureScript | Zero data allocations with `unsafeThaw`; a caller still holding `xs` sees doubled values, unchecked; `withArray` copies once |
| Links, CUE, Nix | A new list (Links: cons cells on the host heap; CUE: a list comprehension; Nix: a list of thunks); no mutation exists |

### 4.2 Call a closure twice

```text
TS      (sketch)  const applyTwice = <A>(f: (a: A) => A, x: A): A => f(f(x))
Lean    (sketch)  def applyTwice (f : α → α) (x : α) : α := f (f x)
Rattle  (sketch)  fn apply_twice<F>(f: &F, x: Vec<u8>) -> Vec<u8> where F: Fn(Vec<u8>) -> Vec<u8> + Unconditional { f(f(x)) }
Bend 2  (real)    def two(-A: Type, f: A -> A, x: A) -> A: f(f(x))    # observed : f (consumed more than once)
Vine    (sketch)  fn apply_twice[T, F+; fn F(T) -> T](f: F, x: T) -> T { f(f(x)) }
Blood   (Sketch)  fn apply_twice(x: u64, f: |u64| -> u64 from {}) -> u64 { f(f(x)) }   // apply_twice(1, |n| n + names.len())
Unison  (sketch)  applyTwice f x = f (f x)
Ship    (sketch)  fn apply_twice('a)(f: fn('a) -> 'a, x: 'a): 'a = f(f(x));
Zig     (sketch)  fn applyTwice(f: anytype, x: i32) i32 { return f.call(f.call(x)); }   // context struct
Scala   (sketch)  def applyTwice[A](f: A => A, x: A): A = f(f(x))
Python  (sketch)  def apply_twice(f, x): return f(f(x))
C#      (sketch)  static T ApplyTwice<T>(Func<T, T> f, T x) => f(f(x));
Wing    (sketch)  let applyTwice = (f: (Array<num>): Array<num>, x: Array<num>): Array<num> => { return f(f(x)); };
Rust    (sketch)  fn apply_twice<F: Fn(String) -> String>(f: F, x: String) -> String { f(f(x)) }   // |s| s + &suffix
Swift   (sketch)  func applyTwice<T>(_ f: (T) -> T, _ x: T) -> T { f(f(x)) }                 // { p.s + $0 }
Hylo    (sketch)  fun apply_twice<E>(_ f: [E](Int) -> Int, _ x: Int) -> Int { f(f(x)) }      // let capture of `table`
Vale    (sketch)  func applyTwice<F>(f &F, x int) int where func(&F, int)int { f(f(x)) }
Koka    (sketch)  fun apply-twice( f : a -> e a, x : a ) : e a  f(f(x))                       // fn(n) n + big.length
OxCaml  (sketch)  let apply_twice (f @ local) x = f (f x)                                    // fun s -> prefix ^ s
ATS     (sketch)  fun apply_twice (f: !(int) -<cloptr1> int, x: int): int = f (f (x))       // then cloptr_free
Move    (sketch)  fun apply_twice(f: |vector<u8>|vector<u8> has copy + drop, x: vector<u8>): vector<u8> { f(f(x)) }   // Aptos
SPARK   (sketch)  function Apply_Twice (F : not null access function (X : Integer) return Integer; X : Integer) return Integer is (F (F (X)))
Effekt  (sketch)  def applyTwice[A](x: A) { f: A => A }: A = f(f(x))                         // block parameter
Idris 2 (sketch)  twiceL : (1 f : a -> a) -> a -> a; twiceL f x = f (f x)                     // There are 2 uses of linear name f
F*      (real)    let x = next _; … let x = next _; destroy _;      // Pulse: c.inv 1 is in the context, so the second call is allowed
Dafny   (sketch)  function ApplyTwice<T>(f: T ~> T, x: T): T requires forall y :: f.requires(y) reads f.reads { f(f(x)) }
P       (sketch)  machine Prefixer { var prefix: string; … on eApply do (req) { send req.from, eApplied, prefix + req.s; } }
Ur/Web  (sketch)  fun applyTwice [a] (f : a -> a) (x : a) : a = f (f x)   // specialised per call; prefix becomes a parameter
Terra   (sketch)  local function makeAdder(k) return terra(x : int) : int return x + k end end   // k fixed at generation
Julia   (sketch)  apply_twice(f, x) = f(f(x)); f = x -> x + sum(big)       // closure = struct with one field
```

| Language | What happened to memory |
| --- | --- |
| TS | Closure context on the heap keeps the capture alive as long as the closure |
| Lean | One closure object; a capture it mutates would be copied on every call |
| Rattle | Closure is a struct on the caller's frame; a linear capture would make the closure linear |
| Bend 2 | **Rejected**; templates `~f` (closed functions) or a `+k` def instead |
| Vine | Needs `fn+`/`fn*`; forks thread the captured place through both calls *(order unverified)*; a linear `fn` is rejected |
| Blood | Literal captures `names` as a view: no copy, no heap; a capture by `move` is refused; keeping the closure needs a `fn(u64) -> u64` value, which copies its captures into a counted heap cell |
| Unison | One `GPAp`; ropes share the capture's chunks |
| Ship | `@ many` default; a closure consuming a `@ unique` capture is rejected unless `@ once` |
| Zig | No closures; the "capture" is a field; freeing it first would compile and read freed memory |
| Scala, Python, C#, Wing | Heap closure; GC keeps captures alive |
| Rust | Borrows `suffix`, so `Fn`; consuming it makes it `FnOnce` and the second call is rejected (E0525, wording unverified) |
| Swift | Non-escaping context holds `p`; consuming a noncopyable capture is rejected today (`@once` proposed) |
| Hylo | Environment holds a `let` projection, not a copy; valid only while `table` lives; returning it needs an explicit `sink` capture of a copy |
| Vale | Closure borrowed and called twice; how `ship` is captured is undocumented |
| Koka | Closure is a counted heap block; the first call dups `big`, the last call moves it; nothing copied |
| OxCaml | `many` by default, may be stack-allocated; a closure consuming a unique value is `once` and rejected |
| ATS | Linear heap closure borrowed with `!`, freed once; its GC'd capture still needs a GC; a template version allocates nothing |
| Move | Captures by copy, so `copy + drop`; a closure capturing a linear value lacks `copy` and is rejected where `has copy` is required. Sui: no runtime closures (macro expanded twice) |
| SPARK | No closures; access-to-function with `Higher_Order_Specialization`; a nested function reading the parent's heap value is unverified |
| Effekt | Second-class block, callable any number of times, no annotation; `suffix` shared once per call |
| Idris 2 | Unrestricted: closure on the heap shares `big` (GC or count). Bound at quantity 1: rejected |
| Agda, Rocq, Haskell, Racket | Host closure capturing a pointer to `big`; both calls share it; collected when unreachable. Rocq/Iris: calling twice needs a persistent (`□`) spec, not a one-shot wand. Haskell: a linear `f` changes nothing unless `f` itself is bound linearly |
| F* | ML tier: GC object or counted cell, both calls borrow it. Pulse: the closure captures only a pointer; each call's precondition asks for ownership again; `destroy` frees the box |
| Dafny | The closure holds a reference to the array; lambdas cannot modify memory; heap-reading closures need `~>` and `reads` |
| P | Cannot be written: no function values; a machine holds the "captured" value and is sent two requests |
| Cedar | Not expressible: no functions |
| TLA+/Quint | An operator argument; `big` captured by substitution; `f` cannot be returned or stored |
| Ur/Web | Server: no closure built; Especialize copies `applyTwice` with `prefix` as a parameter. A function chosen at run time from data fails to compile for the server and works in a browser handler |
| Terra | (a) staged: no run-time environment at all; (b) a hand-built `{fn, env}` struct freed by `defer`, dangling if stored |
| Julia | A small struct holding a pointer to `big`; specialised and inlined; a reassigned capture would become a `Core.Box` |
| Elixir | Fun environment holds a handle to the off-heap `prefix`; each call allocates a new result binary |
| Flix, PureScript, Links, Nix | A heap closure holding a pointer to `big`; GC'd. Links: a captured session endpoint makes it a `linfun`, rejected by `applyTwice`. Nix: the closure keeps the whole `let` environment |
| CUE | Only under the 2026 functions experiment; captures allowed, nested calls memoised |

### 4.3 Tree with parent pointers

```text
TS      (sketch)  root = undefined     // "free": drop the last outside reference; cycles collected later
Lean    (sketch)  structure Node where label : String; parent : Option Nat; kids : Array Nat   -- arena
Rattle  (sketch)  parent: RefCell<Weak<Node>>, children: RefCell<Vec<Rc<Node>>>
Bend 2  (sketch)  type Node is Data: N{parent: U32, value: U32}       # Array<Node> arena
Vine    (sketch)  struct* Zipper((Tree, List[Crumb]));                # focus + path back to the root
Blood   (Sketch)  @derive(Copy) struct Node { parent: u32 = 4294967295, first_child: u32 = 4294967295, next: u32 = 4294967295, value: u64 = 0 }
Unison  (sketch)  type Node = Node Text (Ref {IO} (Optional Node)) (Ref {IO} [Node])
Ship    (sketch)  type Node = { label: String; parent: mut Std.Option(Node); children: mut Std.Array(Node) };
Zig     (sketch)  const Node = struct { parent: ?*Node, children: std.ArrayList(*Node) = .empty, value: u32 };
Scala   (sketch)  final class Node(val label: String): var parent: Node | Null = null
Python  (sketch)  self.parent = parent    # or weakref.ref(parent)
C#      (sketch)  public Node? Parent; public List<Node> Children = [];
Wing    (sketch)  pub var parent: TreeNode?; pub children: MutArray<TreeNode>;
Rust    (real)    parent: RefCell<Weak<Node>>, children: RefCell<Vec<Rc<Node>>>       // Book ch. 15.6
Swift   (sketch)  weak var parent: Node?; var children: [Node] = []
Hylo    (sketch)  struct Node is Movable & Deinitializable { var label: Int; var parent: Optional<Int>; var children: Array<Int> }
Vale    (sketch)  struct Node { label str; parent ?&Node; children List<Node>; }   // non-owning back-pointer
Koka    (real)    type szipper  Root | NodeL( up : szipper, value : int, right : stree ) | NodeR( … )   // FP² §1.1
OxCaml  (sketch)  type node = { label : string; mutable parent : node option; mutable children : node list }
ATS     (sketch)  val xs = dllist_make_list<int> (…); … dllist_free<int> (xs)   // real dllist.sats interface over casts
Move    (sketch)  struct Node has copy, drop, store { label: u64, parent: Option<u64>, children: vector<u64> }
SPARK   (sketch)  T : Tree (Capacity => 100); … P := Parent (T, First_Child (T, Root (T)));   // formal tree, cursors
Effekt  (sketch)  Node(value: Int, parent: Ref[Option[Node]], children: Ref[List[Node]])
Idris 2 (sketch)  record Node where value : Int; parent : IORef (Maybe Node); children : IORef (List Node)
Agda    (sketch)  record Node (n : Nat) : Set where label : String; parent : Maybe (Fin n); kids : List (Fin n)
F*      (sketch)  is_tree p t x = … (b |-> { value = v; left = lp; right = rp; parent = p }) ** is_tree x l lp ** is_tree x r rp
Dafny   (sketch)  a.next := b; b.prev := a;     // fresh objects; Valid() over a ghost Repr for any invariant
Haskell (sketch)  where root = Node "root" Nothing [a, b]; a = Node "a" (Just root) []   -- tie the knot, immutably
Racket  (sketch)  (struct node (value children [parent #:mutable])) … (set-node-parent! kid root*)
P       (sketch)  var nodes: map[int, tNode];   // tNode = (label: string, parent: int, children: seq[int])
Ur/Web  (real)    table t : { Id : int, Parent : option int, Nam : string } … FOREIGN KEY Parent REFERENCES t (Id) ON DELETE CASCADE
Elixir  (sketch)  tree = %{1 => %{parent: nil, children: [2, 3]}, 2 => %{parent: 1, children: []}, …}
Flix    (sketch)  struct Node[r] { value: Int32, mut parent: Option[Node[r]], mut children: List[Node[r]] }   // in a region
Terra   (sketch)  struct Node { label : int; parent : &Node; kids : &&Node; nkids : int }   // free_tree follows kids only
Nix     (sketch)  mkNode = name: parent: childNames: rec { … children = map (c: mkNode c self [ ]) childNames; … }
CUE     (real)    a: { b: c }; c: { d: a }    // c.d: structural cycle
```

| Language | What happened to memory |
| --- | --- |
| TS, Scala, C#, Wing, Unison, Ship | Plain references; the tracing GC collects the cycle later |
| Python | Cycle freed at the next cycle collection; a weak parent lets RC free it immediately |
| Lean | Not writable as values; arena freed by one `dec`; `IO.Ref` parents leak unless cleared |
| Rattle | Weak parents: freed when the root drops; a strong parent leaks and nothing reports it |
| Bend 2 | Not expressible as pointers; arena; `Node` likely becomes hot *(unverified)* |
| Vine | Not expressible; zipper freed by one eraser |
| Blood | Pointers impossible (no reference values, no `@interior_mut` outside std); indices into a `Vec` as in Crypt's real `Node`, one free for the whole tree when the `Vec`'s owner leaves scope; a stale id is a logic bug |
| Zig | One arena frees every node; a parent pointer kept past `deinit` dangles unchecked |
| Rust | Weak parents: freed when the root drops; a strong parent leaks silently; or an arena with `Option<usize>` parents |
| Swift | Weak parent (side table); root set to `nil` frees the tree; a strong parent leaks silently |
| Hylo | Rejected by design (no stored references); a node table freed with the tree; mutating node and parent at once is an exclusivity error |
| Vale | Plain code; dropping `root` frees the children; a kept `&Node` to a freed child halts on use, a `&&` reads as empty |
| Koka | Zipper reused in place and freed stacklessly; `ref` parents form count cycles that leak unless cleared |
| OxCaml | Plain references; GC collects the cycle; a local tree with parent pointers is impossible (mutable fields hold globals) |
| ATS | Library doubly linked list: linear interface, cast-based implementation; a `datavtype` with a parent field cannot be written; dataviews could prove it (not shown in source) |
| Move | Indices; `Tree` with `drop` vanishes at scope end; with linear nodes every node is popped and unpacked by hand |
| SPARK | Plain access types rejected (assigning the parent moves it, E0010); a bounded formal tree is one value with no per-node free |
| Effekt | JS/Chez: GC collects it; LLVM: the cycle is never freed |
| Idris 2 | Chez: collected when unreachable. RefC: the `IORef` cycle is never freed; break it by hand or use indices |
| Agda | Not as linked values; a `Fin n` arena, every index in bounds by type; collected as a whole |
| Rocq | Rejected as a Gallina value (inductives are well-founded); an arena; real parent pointers only in `heap_lang` or C under VST, with a non-owning parent in the predicate |
| F* | Pure: indices. Pulse: pointers alias, a predicate ties each child's `parent` to its owner, freed by a recursive `fn rec`; forgetting to free is accepted (affine). Low\*: "more than six months". Cherry refs: leak |
| Dafny | Building is easy; proving it needs `Repr`/`Valid()`; no statement frees it; GC targets collect, Rust/C++ leak |
| Haskell | Immutable cycle by knot-tying; GC frees it; cannot be updated without rebuilding every node |
| Racket | Mutable parent field or `shared`; collected when the root is unreachable |
| P | Arena map keyed by id; "freed" by removing entries; machines as nodes would cycle but can only be halted |
| Cedar | Entity hierarchy with `in` parents, built and freed by the host; cycles rejected |
| TLA+/Quint | A function from node ids; "freeing" removes keys; a `NoDangling` invariant checks what a borrow checker would enforce |
| Ur/Web | Not expressible in the server heap; the tree is an SQL table and "freeing" a subtree is one `DELETE` with `ON DELETE CASCADE`; on the client, `source` cells form cycles the browser's GC collects |
| Elixir | A term cannot point to its parent; ids in a map, freed at the process's next GC; `:digraph` is ETS-backed and deleted explicitly or with its owner |
| Julia, Flix, PureScript | Mutable structs or `Ref`s pointing both ways; the GC collects the cycle (Flix: once the region's values are unreachable) |
| Terra | Plain `&Node` back pointers; freeing follows child edges only; correctness is the programmer's knowledge |
| Nix | Laziness ties the knot; Boehm collects it; Snix's `Rc` would leak it (unverified); the store forbids the equivalent |
| Links, CUE | Ids into a list or map (Links: or a database table); CUE rejects the linked form as a structural cycle |

### 4.4 Open a file, use it, guarantee it is closed

```text
TS      (sketch)  await using fh = await open(path)   |  Effect.scoped(… fs.open(path) …)
Lean    (sketch)  IO.FS.withFile path .read fun h => do …          -- closes when h's last ref drops
Rattle  (real)    let mut from = File::open("in")?; … copy_all(&mut from, &mut to)?; to.close()?;
Bend 2  (real)    m : File & Result<…> <- File.read(f, 8)   …   x : Unit <- File.close(f3)
Vine    (sketch)  let byte = file.read_byte(&io); file.close(&io);   // `.try` before close: cannot drop File
Blood   (Sketch)  let f = open_handle(path)?; defer close_handle(move f); read_line(f)?   // linear handle; shape of crypt client/evidence.blood
Unison  (sketch)  bracket (do FilePath.open path Read) Handle.close (h -> Handle.getLine h)
Ship    (sketch)  provide OpenFile(path) <: FileAccess { FileAccess.read_line() }   // drop runs on exit
Zig     (sketch)  const file = try std.Io.Dir.cwd().openFile(io, path, .{}); defer file.close(io);
Scala   (sketch)  Using.resource(java.io.BufferedReader(java.io.FileReader(path))) { r => … }
Python  (sketch)  with open(path) as f: return sum(1 for _ in parse(f))
C#      (sketch)  using var reader = new StreamReader(path);
Wing    (sketch)  try { fs.writeFile(…); throw "…"; } finally { fs.remove(dir, recursive: true); }
Rust    (sketch)  let file = File::open(path)?; BufReader::new(file).read_line(&mut line)?;   // Drop closes on every path
Swift   (sketch)  let f = try FileDescriptor(path: path); try f.read(into: &buf); try f.close()   // ~Copyable, discard self
Hylo    (sketch)  struct File is Movable { … fun close() sink { … } }   // not Deinitializable: close is mandatory
Vale    (sketch)  linear struct OpenFile { handle int; } … close(f);     // dropping f is a compile error
Koka    (real)    val h = fopen(path); with finally hclose(h); with fun fread() hreadline(h); action()
OxCaml  (sketch)  Fun.protect ~finally:(fun () -> close_in_noerr ic) (fun () -> input_line ic)
ATS     (sketch)  val fp = fopen (path, file_mode_r) … val () = fclose_exn (fp)   // FILEptr is linear
Move    (sketch)  let s = session::open(1); … session::close(s);   // hot potato; abort rolls back
SPARK   (sketch)  F : File_Descriptor := Open (Name); begin Handle (Read_Line (F)); finally Close (F); end;
Effekt  (real)    val file = openForReading(path); with on[IOError].finalize { close(file) }
Idris 2 (real)    firstLine path = withFile path Read pure fGetLine
F*      (sketch)  let f = fopen p; defer (is_open f) { fclose f }; let s = read_line f; if (s = "") { raise EmptyFile } else { s }
Dafny   (sketch)  var f :- File.Open(path); var data := f.Read(); f.Close(); var bytes :- data;   // closing provable per return path
Haskell (sketch)  firstLine path = withFile path ReadMode $ \h -> do line <- hGetLine h; …
Racket  (sketch)  (call-with-input-file* "config.json" (λ (in) (read-json in)))
P       (sketch)  spec FileEventuallyClosed observes eOpen, eClosed { … hot state Open { … } }   // a liveness monitor
TLA+    (sketch)  invariant closedWhenDone = done.forall(f => not(open.contains(f)))   // Quint; failure is an action
Ur/Web  (sketch)  uw_push_cleanup(ctx, close_file, f); … uw_pop_cleanup(ctx);   // C FFI; runs if the request aborts
Elixir  (sketch)  File.open("out.txt", [:write], fn file -> IO.write(file, "step 1"); raise "…" end)
Julia   (sketch)  first_line(path) = open(path) do io; line = readline(io); isempty(line) && error("empty file"); line end
Terra   (sketch)  var f = C.fopen(path, "r"); if f == nil then return -1 end; defer C.fclose(f); …
Flix    (sketch)  try { let l = r.readLine(); r.close(); Ok(l) } catch { case ex: IOException => r.close(); Err(…) }   // no finally
PureScript (sketch) bracket (fdOpen path R Nothing) fdClose (\fd -> fdNext fd buf)
```

| Language | What happened |
| --- | --- |
| TS | Closed on success and failure; nothing stops `fh` escaping; `using` inside `Effect.gen` skipped on failure |
| Lean | Closed when the last reference drops; an escaped handle stays open; no explicit close |
| Rattle | `?` drops both files; panic aborts without drops (kernel closes) |
| Bend 2 | Handle cannot be lost on the error path, but forgetting `close` compiles |
| Vine | Forgetting `close` on any path is a compile error *(`.try` case unverified)* |
| Blood | `defer` closes on return and on every `fail`/`?`; forgetting the close of a linear handle is a compile error; a trap skips defers but ends the process, so the OS reclaims the descriptor |
| Unison | Closed for `Exception`; not on `Abort`/`Throw`/`bug`; `Threads.scope` finalizer runs on every outcome |
| Ship | `drop` told how the block ended; `uses = Must` handles cannot be forgotten |
| Zig | `defer` runs on error; nothing on panic |
| Scala | Closed on exception; capture checking rejects escape |
| Python, C# | Closed on every exit path; forgetting `with`/`using` compiles |
| Wing | No handles to close; `finally` for cleanup |
| Rust | Closed on success, `?` and unwinding panic; not on abort (OS closes) or `mem::forget`; close errors ignored by `Drop` |
| Swift | `deinit` runs on every `throw`; a trap runs nothing; forgetting `close()` is silent because `deinit` covers it |
| Hylo | Forgetting `close` on any path is a compile error; a trap runs nothing; throwing is unspecified (no exceptions yet) |
| Vale | Errors are values, so `close` is reached; a panic exits without running it; forgetting it is a compile error |
| Koka | `finally` on return, throw, `final ctl`, async cancel; once per strand under multi-shot; forgetting `with-file` compiles |
| OxCaml | `finally` runs on exceptions; a `local` callback stops the handle escaping; nothing forces cleanup |
| ATS | Forgetting `fclose` is a compile error; an exception (`longjmp`) skips it (checker behaviour unverified) |
| Move | Forgetting `close` is a compile error; failure aborts the whole transaction, so nothing leaks |
| SPARK | Forgetting `Close` is a leak proof failure; whether the check passes through `finally` on the exceptional path is untested |
| Effekt | Closed on return and on `IOError`; not on `panic` or another aborting effect; twice (second `EBADF`) under multi-shot |
| Idris 2 | Closed after the callback, including on `Left`; a crash ends the process; a linear handle would make forgetting `close` a type error |
| Agda | Only through Haskell's `withFile` behind a postulate; closed on exceptions; nothing stops the callback returning the handle |
| Rocq | No files in Gallina; an interaction tree with a provable "no open handles at `Ret`" lemma; the OCaml driver must actually close |
| F* | Pulse: closing is a proof obligation on every exit (`defer` checked to `emp`); native exceptions verify but do not extract (December 2026). ML tier: no guarantee |
| Dafny | Every return path, including `:-` exits, can be proved to close; nothing forces callers to call `Close`; a halt skips everything |
| Haskell | `bracket` closes on return, `throwIO` and asynchronous exceptions; a lazy `hGetContents` result would be read after the close |
| Racket | `call-with-input-file*` closes on return, exceptions, aborts and continuation jumps; a custodian closes a whole subsystem |
| P | No files: a `hot` state in a monitor reports a file never closed as a liveness violation |
| Cedar | Not expressible: no I/O |
| TLA+/Quint | Modelled: a `fail` path that forgets to remove `f` from `open` is a counterexample trace |
| Ur/Web | No files in the standard library; via FFI, a registered cleanup runs when the request aborts, and a retried request runs the function again from the start |
| Elixir | Closed on raise by `File.open/3`; even under `:kill` (no `after` runs) the linked I/O-device process exits and closes the descriptor |
| Julia | The do-block closes on every exit, including the error; an escaped `io` is closed anyway and later reads fail |
| Terra | `defer` closes on both returns; not on `longjmp`, `abort` or (unverified) a Lua error through a callback |
| Flix | Cannot be guaranteed: no `finally`, no destructors, no linear types; the close is repeated per branch, and a throw from `close` escapes |
| PureScript | `bracket` releases on success, error and `killFiber`; plain `Effect` has no `bracket` |
| Links | No file API; the protected resource is a session channel, which must be closed on every path (`End` is linear) and is cancelled by exceptions |
| Nix, CUE | No handles: `readFile` reads and closes inside the builtin; CUE's `tool/file` tasks open and close inside Go |

### 4.5 Share a large immutable value between two concurrent tasks

```text
TS      (sketch)  Effect.all([lookupMany(table, keysA), lookupMany(table, keysB)], { concurrency: 2 })
Lean    (sketch)  let t1 := Task.spawn fun _ => table.foldl (· + ·) 0   -- marks table thread-shared
Rattle  (sketch)  thread::join(|| big[..half].iter()…, || big[half..].iter()…)
Bend 2  (real)    def two(t): a b = sum(t) sum(t)        # law: for +t: Tree
Vine    (sketch)  let a = sum(big); let b = max(big);     // big.fork(): one lazy δ
Blood   (Sketch)  scope { let a = fork { count_words(corpus) }; let b = fork { count_lines(corpus) }; a.join_ok() + b.join_ok() }
Unison  (sketch)  a = Threads.fork do List.foldLeft (Nat.+) 0 big
Ship    (sketch)  let big @ shared = Std.Share.share(text); Std.Worker.async(…, big)
Zig     (sketch)  group.async(io, count, .{ data, 'a', &a }); group.async(io, count, .{ data, 'b', &b });
Scala   (sketch)  val a = Future(table.sum.toLong); val b = Future(table.count(_ % 2 == 0))
Python  (sketch)  threading.Thread(target=work, args=(data,))   # ×2
C#      (sketch)  var t1 = Task.Run(() => data.Sum()); var t2 = Task.Run(() => data.Max());
Wing    (sketch)  table.addObject("big.json", Json.stringify(bigValue)); … table.getJson("big.json")
Rust    (sketch)  thread::scope(|s| { s.spawn(|| data.len()); s.spawn(|| data.iter().count()); });   // or Arc::clone
Swift   (sketch)  async let a = data.reduce(0) { $0 &+ Int($1) }; async let b = data.filter { $0 == 10 }.count
Hylo    (sketch)  let h1 = spawn(fun() { count_even(big) }); let h2 = spawn(fun() { count_odd(big) })   // Specified
Vale    (real)    parallel foreach x in range(0, 10) { … blur(input, x, y) }   // "theoretical"; runs sequentially today
Koka    (sketch)  parallel([ fn() xs.sum, fn() xs.foldl(0, fn(a,x) a + x * 2) ])
OxCaml  (sketch)  Parallel.fork_join2 par (fun _ -> Iarray.length big) (fun _ -> Iarray.fold big …)
ATS     (sketch)  athread_create_cloptr_exn (llam () => println! (table[0]))   // ×2, GC'd arrayref
Move    (real)    transfer::freeze_object(config);   … public fun message(c: &Config): String { c.message }   // Sui
SPARK   (sketch)  Table : constant Big_Table := Build_Table;  task Reader_1; task Reader_2;   // Ravenscar
Effekt  (sketch)  val p1 = promise(box { big.sum }); val p2 = promise(box { big.size })
F*      (sketch)  V.share a; par (fun _ -> sum_left a len) (fun _ -> sum_right a len); V.gather a   // Pulse, half permission each
P       (sketch)  machine BigValueServer { var big: map[int, string]; … send q.from, eLookupResp, big[q.k]; }   // the only copy
Haskell (sketch)  table <- evaluate (force (M.fromList …)); concurrently (… M.foldl' (+) 0 table) (… M.size table)
Ur/Web  (sketch)  val table_of_primes : list int = sieve 100000      (* top-level: computed at start-up, shared read-only *)
Elixir  (sketch)  :persistent_term.put({MyApp, :config}, big_map); Task.async(fn -> :persistent_term.get({MyApp, :config}).feature_x end)
Nix     (sketch)  a = pkgs.runCommand "a" { } "tar tf ${dataset} | wc -l > $out"; b = pkgs.runCommand "b" { } "sha256sum ${dataset} > $out";
```

| Language | What happened to memory |
| --- | --- |
| TS | One thread: no copy. Across Workers: `postMessage` deep-copies; only bytes in a `SharedArrayBuffer` are shared |
| Lean | No copy; one O(size) marking walk; counts atomic thereafter; a later write copies all of it |
| Rattle | No copy, no count; `join` returns before the borrow ends |
| Bend 2 | No copy; `Tree` becomes hot: every node counted, atomically |
| Vine | Not zero-copy: the duplicator copies cells as both consumers pull, up to 2× |
| Blood | No copy, no count: both forks borrow the `Shareable` `Vec<str>` and `scope` joins them before the owner can go away (rules from Verified messages and the Real `par_bytes` doc); to outlive the scope, `Shared.new(move v)` + one `share()` per task + a `release` on every path (atomic count) |
| Unison | Green threads share the pointer; across machines serialized and unshared |
| Ship | Across domains `share` is required and apparently copies until the shared heap lands *(unverified where)* |
| Zig | One buffer; correctness rests on `defer` order, unchecked |
| Scala, C# | One reference; JMM final fields / .NET publication rule make it safe |
| Python | Threads share; every reader writes the refcount; processes need `shared_memory` |
| Wing | Impossible without copying: each host parses its own copy |
| Rust | No copy either way: scoped threads borrow at no cost; `Arc` costs an atomic pair per clone/drop |
| Swift | No copy; each child task retains the buffer (atomic); CoW never triggers because nobody writes |
| Hylo | Two `let` projections coexist and structured `spawn` keeps both inside `big`'s lifetime: no copy, count or lock (Specified; not implemented in `hylo-new`) |
| Vale | Not expressible today (no threads); the design freezes `input` as a read-only region for the block |
| Koka | No copy; starting the tasks marks the whole list thread-shared (one walk), then every dup/drop is atomic and cells are never reused; sequential on JS |
| OxCaml | No copy, no lock, no annotation: an immutable `iarray` crosses contention; a mutable `array` is rejected ("contended but expected to be uncontended") |
| ATS | With Boehm: one pointer, no race checking; without GC: a lock-protected counted `shared(a)` serializes the reads |
| Move | No tasks inside the language; across transactions a frozen object is read by reference, in parallel, without consensus (Sui) |
| SPARK | A library-level constant read in place by both tasks after sequential elaboration; heap immutables need `Auto_Reclaimed.Immutable` or leak |
| Effekt | No copy, no atomics (one thread); the boxes' capture sets must fit `{io, async, global}` |
| Idris 2 | Chez: both threads read the same list, no copy, GC keeps it alive. RefC exits at the first `fork`; JS has no `fork` |
| Agda, Rocq (extracted) | Through host threads only; one pointer, no copy, safe because immutable |
| F* | Pulse: one array, read permission split and gathered back, no counts on the C path. Cherry: captured values marked multi-threaded, so counts turn atomic and in-place updates of them stop |
| Dafny | Cannot spawn tasks; a `{:concurrent}` function (empty frames) run on two host threads shares the immutable sequence; `--rust-sync` for `Arc` on Rust |
| Haskell | Same pointer, no copy, no synchronisation; forcing first avoids two threads racing to evaluate shared thunks; `compact` optional so major GCs skip it |
| Racket | Threads share the reference; between places the table would be copied |
| P | **Not possible without copying**: `send` deep-copies into each receiver; a server machine holds the one copy, or a foreign type whose `Clone` returns `this` shares it unchecked |
| Cedar | Not in the language; the host may share an `Entities` store across threads |
| TLA+/Quint | A `CONSTANT` read by every process; interleaving has no copying semantics |
| Ur/Web | Two requests share only a top-level constant (computed once at start-up, never freed) or the database; no copy, count or lock |
| Elixir | **Ordinary terms are copied into each task**; a binary is shared by refcount; `persistent_term` reads without copying, and an update scans every process |
| Julia | No copy, no count; the language does not stop either task writing the `Vector` (a data race, UB) |
| Terra | One pointer to both `pthread`s; correctness rests on nobody writing and on the data outliving the joins, unchecked |
| Flix | Both spawned threads read the same immutable tree; the spawn rule allows it because reading immutable data is pure; region exit joins both |
| PureScript, Links | One JS thread (PureScript fibers) or one OCaml process (Links): a shared reference; across workers or tiers, a structured clone or JSON copy |
| Nix | No tasks in the language; two builds share one read-only store path, no copy |
| CUE | Two tool tasks read the same evaluated configuration; nothing copied, nothing can change |

### 4.6 Use after free / use after move

```text
TS      (real)    buffer.transfer(); buffer.transfer(); // TypeError: … on a detached ArrayBuffer
Lean    (sketch)  let ys := xs.push 4; IO.println (xs, ys)   -- xs intact: push copied
Rattle  (real)    fn bad_whole_after_part(t: Two) -> Two { eat(t.a); t }   // error: this value may have been moved
Bend 2  (real)    f(Ln{f})                                  # observed : f (consumed more than once)
Vine    (real)    Drop() = drop; drop = Drop(); Drop() = drop;   // error: cannot fork `Drop`
Blood   (Sketch)  let s = "x".clone(); f(move s); f(move s)
                  // error (Verified string): the value was moved once already: move it once, at its last use, or `.clone()` it before the move
Unison  (sketch)  Handle.close h; Handle.getLine h          -- run time: raises Exception
Ship    (real)    let s = Std.String.Buf.take(b); Std.String.Buf.push(b, "too late");
                  // error: `b` was already consumed as `@ unique` and cannot be used again
Zig     (sketch)  gpa.destroy(p); p.* = 2;                  // compiles; SafeAllocator probably traps
Scala   (real)    val a5 = incr(a1)                         // error (consume)
Python  (real)    m.release(); m[0]                          # ValueError: operation forbidden on released memoryview object
C#      (sketch)  ArrayPool<byte>.Shared.Return(buf); buf[0] = 42;   // compiles, runs, may corrupt
Wing    (sketch)  let ys = xs; xs.push(3); log("{ys.length}");     // 3: alias, not a move
Rust    (real)    let s2 = s1; println!("{s1}, world!");     // error[E0382]: borrow of moved value: `s1`
Swift   (sketch)  try f.close(); try f.read(into: &buf)      // error: 'f' used after consume
Hylo    (real)    print(offset_sink(v, by: (3, 5))); print(v)   // hylo-new: error: use of consumed object
Vale    (real)    m = Marine(7); b = &m; drop(m); return b.hp;   // compiles; run: "Tried dereferencing dangling reference! Exiting!"
Koka    (sketch)  val ys = xs.map(inc); println(xs.length)  // accepted: dup(xs) inserted, map copies the spine
OxCaml  (real)    let y = borrow_ x in unique_use x          // Error: This value is used as "unique" here, but it is being borrowed.
ATS     (sketch)  list_vt_free (xs); list_vt_length (xs)     // error(3): the linear dynamic variable [xs] is no longer available.
Move    (real)    move x; let _ = move x + 1;                // error[E06002]: use of unassigned variable
SPARK   (real)    Y := X; pragma Assert (X.all = 11);        // error: dereference from "X" is not readable [E0010]
Effekt  (real)    box { inner() } escaping its handler       // Capture Get escapes through type () => Int at {Get} …
Idris 2 (sketch)  let d' = openDoor d; d2 = openDoor d       // There are 2 uses of linear name d   (real pattern)
Rocq    (sketch)  wp_free. wp_pures. wp_load.                 // Iris: no l ↦ _ left after wp_free; the proof is stuck
F*      (sketch)  let b = Box.alloc 42; Box.free b; let x = !b;   // - Cannot prove: Box.pts_to b ?v   - In the context: emp
Dafny   (sketch)  Give(c); c.data := 7;                       // accepted: nothing is freed or moved
P       (sketch)  send worker, halt; send worker, eWork, payload;   // compiles; dropped at run time
Racket  (sketch)  (close-input-port in) (read-line in)        ; run-time exn:fail; memory still valid
TLA+    (sketch)  invariant noUseAfterFree = inflight.intersect(freed) == Set()   // Quint: the checker reports the trace
Ur/Web  (sketch)  static char *cached; … if (!cached) cached = s; return cached;   // FFI C: next request reads a reset heap
Terra   (sketch)  var p = [&int](C.malloc(sizeof(int))); @p = 42; C.free(p); return @p   // compiles; UB
Flix    (real)    def escape(): Array[Int32, r] = region rc { Array#{1, 2, 3} @ rc }   // E6794: Unable to unify 'r' and 'rc'
Links   (sketch)  var c1 = send(1, c); var c2 = send(2, c);   // linear variable used 2 times
Julia   (sketch)  p = let a = [1, 2, 3]; pointer(a) end; GC.gc(); unsafe_load(p)   // no GC.@preserve: undefined
```

| Language | What happened |
| --- | --- |
| TS | Memory UAF impossible; use-after-move only for buffers (run time); use-after-dispose compiles |
| Lean | No move exists; the program is correct and pays a copy; `markLinear` turns it into an abort |
| Rattle, Bend 2, Vine, Ship | Rejected at compile time |
| Blood | Rejected at compile time (Verified message; exact rendering unknown); a `ReadView` read after `close` traps `use_after_free` at run time (Real) |
| Unison | Accepted; closed handle raises; FFI `Ptr` after `free` is UB |
| Zig | Accepted; debug allocator likely crashes; fast mode silent corruption |
| Scala | Accepted under GC; `consume` makes it a compile error |
| Python | Accepted for objects; released views raise |
| C# | Accepted; pools silently use-after-free; stack spans rejected (CS8352) |
| Wing | Accepted: aliasing |
| Rust, Swift (`consume`, `~Copyable`), Hylo, ATS, Move | Rejected at compile time (Move also on bytecode at publish); with Rust `unsafe` raw pointers it compiles and is UB, reported by Miri in tests |
| SPARK | Use after move: compile-time error. Use after free: a failed null-dereference proof, since `Unchecked_Deallocation` sets the pointer to null |
| Vale | Use after move rejected; use after free compiles and halts at run time (`unsafe-fast` reads freed memory) |
| Koka | No move exists; correct, and pays a full spine copy with no diagnostic |
| OxCaml | No move for ordinary values (GC); a second use of a `unique` value is rejected |
| Effekt | No move exists; the scope form (a capability outliving its handler) is rejected; use after close is `EBADF` at run time |
| Idris 2 | No free exists; use after move of a linear value is a compile error; unrestricted values are kept alive by the GC or counts |
| Agda | Neither exists; the nearest rejection is using an *erased* value at run time (`[DefinitionIsErased]`); a handle used after `withFile` fails at run time in Haskell |
| Rocq | Inexpressible in Gallina; in `heap_lang` the program runs but no proof completes; in CompCert's semantics it is undefined behaviour, so the compiler theorem says nothing; use after move in λRust is a type error |
| F* | Low\* and Pulse: rejected at compile time (the liveness or the points-to was consumed by `free`). ML tier: nothing is freed |
| Dafny | Accepted and works: there is no free or move; what the verifier tracks is *rights* (writing outside `modifies` fails) |
| Haskell | Neither exists for ordinary values; linear arrows reject a second use; linear-base pools make use after `deconstruct` the same multiplicity error |
| Racket | Not expressible; use after *close* is a run-time exception; with the FFI, `free` then `ptr-ref` is undefined behaviour |
| P | A value used after `send` is fine (the receiver got a copy); a send to a halted machine is silently dropped; to `null` the checker reports an assertion failure |
| Cedar | Not expressible: no ownership |
| TLA+/Quint | Not a mistake the language can make; modelled as data, the checker finds it with a counterexample |
| Ur/Web | Not expressible in Ur; FFI C that keeps a `uw_malloc` pointer past a request reads memory the reset has reused, and nothing rejects it |
| Elixir | Neither exists; "use after send" works because the receiver got a copy; using an ETS table after `:ets.delete/1` raises at run time |
| Julia | Accepted and correct for ordinary values (aliasing, no move); only raw pointers without `GC.@preserve` give a use-after-free |
| Terra | Compiles; no trap unless the C library or a sanitizer catches it; under the RAII proposal a moved-from value reads as zero |
| Flix | Ordinary values: no free or move. Region data used after its scope: rejected at compile time (E6794); region data in a spawned thread: rejected by the spawn rule |
| Links | Ordinary values fine; a session endpoint used twice is rejected at compile time |
| PureScript | No move or free; an `ST` cell escaping is rejected (`EscapedSkolem`); an array used after `unsafeThaw` silently sees mutation |
| Nix | Impossible in the language; the store refuses to delete a live path; the real hazard is a path the scanner missed, which fails after copying to another machine |
| CUE | Neither exists; the nearest is unifying conflicting values, which gives bottom ("conflicting values 2 and 1"), not a dangling reference |

### 4.7 Summary

**W** works; **W\*** works but aliasing or reuse is unchecked; **C** rejected at compile time (workaround exists); **R** fails or traps at run time; **SC** silently copies; **L** can leak (or stay open) if the programmer forgets.

| Task | TS | Lean | Rattle | Bend 2 | Vine | Blood | Unison | Ship | Zig | Scala | Python | C# | Wing |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 In-place map | W\* | W / SC if shared | W | W | W | W | SC once, W\* | W / SC if aliased | W\* | W\* (Array) | W\* (NumPy) | W\* | W\* |
| 2 Closure twice | W | W | W | C | C unless `fn*` | W (literal as argument; kept as a `fn` value, captures copied) | W | W | C (no closures) | W | W | W | W |
| 3 Parent pointers | W | C → arena; L via `IO.Ref` | W (Weak); L if strong | C → arena | C → zipper | C → indices | W | W | W\* (arena) | W | W | W | W |
| 4 File closed | L | L (escape) | W | L | W (checked) | W | L on `Abort`/`Throw` | W | L | W (CC rejects escape) | L without `with` | L without `using` | — |
| 5 Share immutable | W (one thread); SC across Workers | W (marking walk) | W | W (counted) | SC (lazy) | W (borrowed in `scope`; `Shared` beyond it) | W; SC across machines | SC across domains | W\* | W | W | W | SC |
| 6 Use after move | R (buffers) | W (copies) | C | C | C | C | R (handles) | C | W\* (UB) | W / C with `consume` | R (views) | W\* (pools UB) | W |

Batch A, same marks:

| Task | Rust | Swift | Hylo | Vale | Koka | OxCaml | ATS | Move | SPARK | Effekt |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 In-place map | W | W / SC if shared (`UniqueArray`: W) | W (old compiler) | W | W / SC if shared | W\* (array); list reuse not compiled | W | W | W (proved) | W\* (array); list allocates |
| 2 Closure twice | W | W | W (not compiled in `hylo-new`) | W | W | W | W (linear closure freed by hand) | W (Aptos, if `copy`); C for linear captures | C → access-to-function | W |
| 3 Parent pointers | W (Weak); L if strong | W (`weak`); L if strong | C → indices | W (checked back-edges) | C → zipper; L via `ref` | W | W\* (library casts) | C → indices / ids | C → formal tree | W on JS; L on LLVM |
| 4 File closed | W; L via `forget` | W (deinit fallback) | W (checked) | W (checked); not on panic | L (escape); twice under multi-shot | L (escape) | W (checked); exceptions unverified | W (checked + rollback) | W (proved) | L on other aborts; twice under multi-shot |
| 5 Share immutable | W | W (atomic counts) | W (Specified) | — (no threads) | W (marking walk, atomic) | W | W (GC) / W\* (locked RC) | W (frozen object) | W (constant) | W (one thread) |
| 6 Use after move | C | C | C | C (move) / R (free) | W (copies) | C (`unique`) / W | C | C | C (move) / C proof (free) | — (scope form C; handles R) |

Batch B, same marks, plus **M** = not a program in the language; expressed as a model the checker explores, and **—** = not expressible. F* is split by tier.

| Task | Idris 2 | Agda | Rocq | F* Pulse/Low\* | F* ML (OCaml/Cherry) | Dafny | Cedar | TLA+/Quint | P | Haskell | Racket |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 In-place map | W (linear array) / SC or reuse by backend (lists) | C → allocates | C → allocates; W persistent arrays | W (proved) | Cherry W / SC if shared; OCaml copies | W\* (array, frames) | — | M | W (local); copy through calls | W (`ST`, linear) / allocates (pure) | W\* (vector) |
| 2 Closure twice | W; C if bound at quantity 1 | W | W | W (spec permits repeat calls) | W | W | — | W (operator argument, not storable) | C → machine | W | W |
| 3 Parent pointers | W (`IORef`) on Chez; L on RefC | C → `Fin n` arena | C → arena | W; L if not freed (affine) | L (Cherry refs) / W (OCaml) | W (GC targets); L on Rust/C++ | W (host entities, acyclic) | M | C → id map | W (knot-tied, immutable) | W |
| 4 File closed | W (`withFile`); C for linear handles | W\* (host `withFile`) | M (ITrees) | W (proved on every exit; extraction pending for exceptions) | L | W (provable per method); L for callers | — | M | M (monitor) | W (`bracket`); L for lazy results | W (`call-with-…*`, custodians) |
| 5 Share immutable | W on Chez; — on RefC/JS | W (host) | W (host) | W (split permissions) | W; Cherry atomic counts | W (host threads) | — | M | SC (deep copy per send) | W | W (threads); SC across places |
| 6 Use after move | C (linear) / W | W (nothing moves) | — (Gallina); C proof (Iris) | C proof | W (nothing freed) | W (nothing freed) | — | M | W (copies); R (null machine) | W / C (linear arrows) | R (closed port) |

Batch C, same marks.

| Task | Ur/Web | Links | PureScript | Elixir | Julia | Terra | Nix | CUE | Flix |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 In-place map | C → allocates (region-freed if output-only) | C → allocates | W\* (`unsafeThaw`) / one copy (`withArray`) | C → allocates (tuples reused when proved dead); W\* `:atomics` | W\* | W\* | C → allocates | C → allocates | W\* (region array); lists allocate |
| 2 Closure twice | W (specialised away on the server; C if chosen at run time) | W; C for a linear capture | W | W | W | C → staged or hand-built `{fn, env}` | W | W (experimental functions) | W |
| 3 Parent pointers | C → SQL table (server); W browser | C → ids | W (`Ref`s) | C → ids | W | W\* (manual free) | W (knot-tied, immutable) | C (structural cycle) → ids | W (region structs) |
| 4 File closed | W via FFI cleanups (no file API) | — (no file API); W for channels (`End` linear) | W (`bracket` in `Aff`); L in `Effect` | W (owner exit, even under `:kill`) | W (do-block) | W (`defer`); L on `longjmp` | — (no handles) | — (tasks only) | L (no `finally`) |
| 5 Share immutable | W (start-up constant) | W (one process); SC across tiers | W (one thread); SC across workers | SC (terms copied); W binaries, `persistent_term` | W\* (mutable `Vector`, unchecked) | W\* | W (store path) | W | W |
| 6 Use after move | — (Ur); W\* FFI C | W; C for endpoints | W; C (`ST` escape) | W (copies) | W; UB via raw pointers | W\* (UB) | — | — | W; C (region escape) |

---

## 5. Cross-cutting requirements from our other research

Each memory-model family checked against what the new language is already known to want. **F** = fits, **S** = strains, **X** = conflicts, **?** = no evidence. Families: **GC** tracing GC (TS, Unison, Ship base, OxCaml base, Scala, C#, Wing, Effekt-JS); **RC** RC with reuse (Lean, Koka, Python; Swift ARC and Effekt-LLVM are RC without reuse); **Own** ownership + borrows (Rattle, Rust, SPARK, Move); **Aff** affine/linear by default or by kind, with linear proofs (Bend 2, Vine kinds, ATS, Austral); **MVS** mutable value semantics (Blood, Hylo, Swift); **Modes** modes/capabilities over a GC (Ship, OxCaml, Scala CC, C# `ref struct`); **Gen** single ownership + run-time-checked references (Vale; new column with Batch A); **Logic** ownership and aliasing proved in a program logic rather than typed (F*'s Pulse and Low\*, Dafny's frames, Iris; new column with Batch B); **Nets** (Vine, HVM); **Man** manual + arenas (Zig). Batch B also joins existing families: **GC** gains Haskell, Racket, Agda, extracted Rocq, Idris 2 on Chez and Dafny's five GC targets; **RC** gains F*'s Cherry and Idris 2's RefC (both with reuse) and Dafny's Rust/C++ backends (without); **MVS** gains P (value semantics by eager deep copy, no copy-on-write). Batch C adds two columns: **Req** per-request heaps reset as a unit, with nested regions placed by type and long-lived state outside the heap (Ur/Web, [§3.19](#319-per-request-heaps-with-no-gc-and-no-rc)); **Iso** per-process heaps with copy on send (Elixir/BEAM, [§3.20](#320-isolation-as-the-memory-model-per-process-heaps)). It also joins existing families: **GC** gains Julia, Flix, PureScript, Links, CUE and the Nix evaluator; **Man** gains Terra; **Modes** gains Flix's regions in the sense of confining mutation (still over a GC). All marks are this page's judgement *(analysis)* over the evidence column; the **Gen** column rests on one archived language, the **Logic** column on F* and Dafny, whose GC-free code is written in a separate tier or fork, and the **Req** and **Iso** columns on one language each.

| Requirement | GC | RC | Own | Aff | MVS | Modes | Gen | Logic | Req | Iso | Nets | Man | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Closure serialization: `code` = (body hash, captures) | F | F | S | F | S | F | S | S | S | F | ? | S | Unison ships any closure by hash but loses sharing (#3449) and fails on "foreign value"; Wing copies captures into each bundle and loses identity; Ship never encodes functions; borrowed captures point into the sender's stack ([primer §12.9](../memory-concepts.md#129-closure-serialization)); a linear capture shipped is a move; Blood's closure literals cannot be stored, and the storable form (`fn(T) -> R`) copies its captures into a counted cell, so a kept closure owns its captures (nothing in Blood serializes one); Zig's args tuple copies pointers unchecked. Batch A: Aptos Move stores closures and serializes them as function name + BCS of the captures, which may not be references and whose abilities decide whether the closure may be stored; Hylo's closure type exposes its environment and only `sink`-captured closures escape; Rust, Swift, Koka, OxCaml (except `Marshal` to an identical binary), Effekt and SPARK serialize none; a generational reference means nothing on another machine *(analysis)* Batch B: Haskell's `StaticPtr` ships a code key plus serializable data, valid only between processes of the same binary, with top-level free variables since GHC 10.0; Racket serializes closures only through `serial-lambda` or the web server's whole-program transformation; Pulse closures carry pointers, never permissions, so a shipped one would need its ownership re-established on arrival *(analysis)*; F*, Dafny, Idris 2, Agda and P serialize none Batch C: the BEAM ships a closure as module + function index + MD5 of the whole module + captured terms; any edit to the module invalidates it, sharing is lost, and a different loaded version fails with `badfun`; Links ships a server continuation to the browser as `Marshal`ed frames (code id + locals), unauthenticated and named by IR ids a recompile renumbers; Ur/Web serialises a link's target arguments and free variables into URLs but refuses functions, XML and blobs; Julia sends lowered code only for REPL-defined lambdas; Terra's staged functions save to object files with Lua-allocated data baked in as raw addresses ([§3.22](#322-memory-across-stages-and-deployments)) |
| `cap` linear and never captured into a shipped closure | X | X | F | F | F | F | F | F | X | S | F | X | Linear opaque types: Vine `File`/`IO`, Rattle default, Blood `linear` (plus `std.Unsafe` as a capability `main` is never granted), Ship `uses = Must` + `escape Never`; Scala's capture sets express "never captured" (`any.except[Control]`); Bend's handles are only affine; GC/RC languages have nothing. Batch A: Move abilities (a capability type without `copy`/`drop`, destroyed only by its module; a closure capturing it has neither ability); Hylo's non-`Deinitializable` types; Vale's `linear`; ATS linear views; SPARK's `Needs_Reclamation`; Effekt's capture sets express "captures no live handler" (`spawn` requires `at {io, async, global}`); OxCaml's `Handler.t @ local` cannot escape; Rust has no linear types Batch B: Pulse's exact transfer at every exit and `defer` checked to `emp` make a resource that cannot be silently dropped on any path, and its closures capture values, not permissions; Idris 2's linear handles (`Socket st`) and a local function seeing linear variables at quantity 0; Haskell linear arrows (library-level); P's permission types on machine references are capabilities but freely duplicable Batch C: Links' session endpoints are linear and its control-flow linearity makes a continuation capturing one linear (opt-in); Elixir ties resources to an owning process rather than a linear value; Ur/Web, Julia, Terra, Flix, PureScript, Nix and CUE have nothing linear |
| Three stages (comptime / deploy / runtime) | F | F | S | F | F | F | S | ? | F | F | ? | F | Wing: the boundary is a copy taken after all preflight code ran; Zig: comptime memory frozen into rodata; Lean: imported modules are persistent compacted regions; a borrow cannot outlive its stage, so cross-stage values must be owned copies (analysis). Move: storage is the only memory that outlives a transaction, and only `store`/`key` values may enter it ([move storage](../languages/move/storage.md#what-this-offers-a-language-for-infrastructure)) Batch B: quantity 0 (Idris 2) and `@0` (Agda) are a checked compile-time-only stage for values: an erased index exists for the checker and nowhere at run time, and using one at run time is an error *(analysis: the same mechanism could mark deploy-only values)*; Rocq's extraction mappings cross from proof to program unchecked Batch C: Terra's generated code runs without its generator's collector, and a pointer from the generating process baked into saved code is the cross-stage hazard; Ur/Web computes top-level constants once at start-up, outside any request heap; Nix's store is a memory manager for the deploy stage, with closures, roots and conservative scanning ([§3.22](#322-memory-across-stages-and-deployments)) |
| Total runtime reflection | S | F | F | F | F | S | S | S | ? | F | F | S | Identity breaks canonical reflection on GC hosts (design §1.1); Lean's `ptrEq` is `unsafe` because it "can distinguish between definitionally equal values"; Vine: a read in a net is a rewrite ([runtime.md §3.8](./runtime.md#38-the-case-for-keeping-nets-in-play)); reflecting a linear value consumes or must copy it (analysis); Move values are trees, so "every Move value must be serializable"; Koka's `unsafe-ptr-eq` "pretends to be `:total`" Batch B: Idris 2 makes relevance, not "being a type", decide what exists at run time, so types kept at quantity ω can be matched; ghost state (F*, Dafny, Iris) and erased values are absent by design; GHC keeps type-class dictionaries but erases types Batch C: Julia keeps types at run time (every heap object carries one) but makes `isbits` values identity-free; BEAM terms have structural equality and are all serializable (`term_to_binary`); PureScript and Flix keep type-class dictionaries or erase regions |
| Effects + handlers + Layers, one-shot | F | F | F | F | F | F | F | F | F | F | F | F | One-shot fits every model ([primer §12.2](../memory-concepts.md#122-algebraic-effects-and-continuations)); Layers need scoped release with the `Exit` (effect, Ship providers); OxCaml's one-shot fibers keep its stack regions sound (Yarrow) Batch B: Racket's custodian tree is a run-time precedent for a Layer tree that can be shut down and memory-limited as a unit ([§3.18](#318-hierarchical-resource-and-memory-owners-custodians)) Batch C: Elixir's process exit is a Layer-like release of everything a subtree owned |
| Effects + handlers, multi-shot | F | F | X | X | S | S | ? | S | ? | ? | X | X | Unison, Koka and Effekt share captured values (Koka by counted frame closures, Effekt-LLVM by copying stack segments only when shared); none tracks linear resources (Koka's and Effekt's `finally` runs once per strand); Rattle/Rust/C# forbid linear or stack-only values across `await`; OxCaml stays one-shot because multi-shot "exit[s] regions multiple times"; Bend's continuations are affine; multi-shot over nets copies δs; Links' linear channel duplicated by a multi-shot handler (POPL 2024) Batch B: Racket runs multi-shot delimited continuations in production on a GC with segmented stacks, at the cost of retention through saved frames; GHC's primops copy the stack slice per resume; F*'s Pulse keeps ownership in the interpreter's preconditions so an effect tree may be duplicated safely; Idris 2 makes a continuation that captures a linear value linear Batch C: Links is where the linear-channel duplication was found and fixed (flag off by default); Flix copies frame objects per resumption on the JVM; PureScript's `Run` resumes plain functions over immutable data |
| Typed dataframes and slices (views, CoW) | S | F | F | S | F | F | F | F | X | S | X | S | Python: views as borrows, CoW as a uniqueness test, read-only as a capability, Arrow buffers as RC'd immutable data; Vine's `Array` is a tree (O(log n) index, no contiguous memory); Bend arrays are never `Data` and need `@unsafe` to share; C# splits `Span` (sync) and `Memory` (async). Batch A: Swift's `Span`/`MutableSpan` are non-escaping views checked at compile time; Hylo projects slices and column views as remote parts (Specified); Rust slices borrow; Move has no storable views Batch B: Low\*'s sub-buffers are views proved disjoint, and Pulse shares an array between tasks by splitting a read permission (exactly a typed view-as-borrow, in a logic); Haskell's unboxed vectors are struct-of-arrays and compact regions keep a large immutable table out of GC scans; Dafny's `seq` copies on every update Batch C: Julia's basic slice copies and `view` aliases (the opposite default to NumPy), aliasing unchecked except `mightalias` in broadcasting, missing values as an inline tag byte per element; Ur/Web and Links have no arrays; Elixir shares large binaries by refcount and copies everything else ([§3.4](#34-aliasing-mutation-and-in-place-update-of-immutable-values)) |
| Typed DOM / JSX on a JS target | F | S | S | S | S | F | S | S | F | ? | X | S | On JS everything becomes the host GC; static disciplines erase; count-based reuse is lost (Koka's JS backend); event handlers are closures called many times, which affine-by-default rejects (Bend); no net, Rattle, Rust or Hylo JS backend exists; Swift's `JSClosure` must be released by hand Batch B: Idris 2's and Dafny's JS backends run on the host GC; Agda's JS lists copy on cons and Dafny's JS sets search linearly; GHC's JS backend needs callbacks released by hand; F* has no JS target Batch C: Ur/Web runs the same typed HTML code under request regions on the server and the browser's GC on the client, with closures in rendered HTML released when their `<dyn>` subtree is recomputed; PureScript and Links run on the browser's GC |
| Dependent types + SMT proofs | S | F | F | F | F | S | S | F | ? | ? | S | X | Ownership makes mutation proofs local ([primer §12.10](../memory-concepts.md#1210-formal-verification)); Rattle proves heap safety but ~200 forms need hand proofs; Lean keeps memory out of the logic entirely; Bend: "proofs cannot reuse a hypothesis" unless `Data`; aliasing under GC forces alias case analysis. Batch A: SPARK and the Move Prover use ownership to model pointers as values with no heap ([§3.13](#313-proofs-and-erasure)); ATS ships dependent indices + linear views + no GC, at the price of hand-written proofs; Vale's run-time checks give a prover nothing to use Batch B: F* is the precedent: full dependent types, SMT, and GC-free C from Low\* and Pulse, but Low\*'s `modifies` reasoning "lacked any structural notion of separation" and scaled badly, and Pulse is a second checker with manual `fold`/`unfold`; Dafny's heap-in-the-logic cost VeriBetrKV enough to move 91% of its code to linear types (28% fewer proof lines); Idris 2 and Agda keep memory out of the logic; Rocq's Iris proves anything, by experts Batch C: no prover in the batch; Ur/Web's region safety is one informal sentence resting on purity |
| Canonical values, no observable identity (§1.1) | X | F | F | F | F | X | X | S | F | F | F | X | TS, Python, Scala, C#, Wing, OxCaml expose identity (`===`, `is`, reference equality, physical equality); pure RC data hides it; MVS (Hylo, Swift values) has no references; Move values are trees; Vale's design is mutable aliasing, i.e. identity Batch B: TLA+/Quint values have no identity, "exactly" this requirement, and Quint's Rust evaluator once compared differently represented equal sets as unequal; P confines identity to machines; Haskell hides it (except `StableName`); Dafny objects and Pulse pointers have identity (`pure (r == s)`), and Dafny extern classes must compare by identity or "a compiled program can contradict what was verified" Batch C: Ur/Web, Elixir, Links, CUE and Nix values are immutable with structural equality (Nix compares by pointer first as a shortcut; CUE's structure sharing must not change results); Julia's `===` is identity only for mutable objects; PureScript hides identity except through the FFI |
| Interaction nets kept open (OQ 1) | — | ? | S | F | ? | ? | ? | ? | ? | ? | F | ? | Bend 2: "inets live in it architecturally, but they don't exist at runtime"; affine ownership gave the parallelism; Vine gives linear `IO` by withholding `Fork`/`Drop` |
| Native without a GC (stated preference) | X | F | F | F | F | X | F | F | F | X | F | F | Primer [§13.1](../memory-concepts.md#131-summary-table); Ship's `forbid [Std.Effect.GC]` and OxCaml's `[@zero_alloc]` cover functions only, the GC stays; Koka, Swift, Rust, Hylo, Vale, ATS (linear code), SPARK and Effekt-LLVM ship without one Batch B: F*'s Low\* and Pulse ship GC-free C (HACL\* in Firefox and Linux) and Cherry compiles the F* compiler with RC; Idris 2's RefC runs without a GC but without threads; Dafny's Rust and C++ backends use RC and leak cycles; Haskell, Racket, Agda and Rocq need a GC Batch C: Ur/Web's server ships without a GC or RC for a whole application class ([§3.19](#319-per-request-heaps-with-no-gc-and-no-rc)); Terra ships without one by having no safety at all; Elixir, Julia, Flix, PureScript, Links, Nix and CUE need one |
| One runtime for LLVM and JS | F | S | S | S | S | F | S | S | S | S | X | S | No studied language runs RC-with-reuse on JS; Koka keeps semantics on JS and loses reuse; Effekt runs RC + segmented stacks on LLVM and GC + CPS + arenas on JS; Bend's JS arm can duplicate an affine value Batch B: Idris 2, F* and Dafny each run one source under several memory strategies chosen per target, and Dafny's leak behaviour differs by target Batch C: Ur/Web is a deployed precedent for two memory models in one source, split by tier, with the difference surfacing as server-only compile errors; PureScript keeps one semantics across JS, Erlang, Chez and Go backends |

---

## 6. Tensions

Each stated as a trade-off with evidence on both sides.

### 6.1 No GC vs closures and sharing

| For giving up the GC | Against |
| --- | --- |
| Bend 2 and Vine have no tracing anywhere; Rattle proves heap safety; Lean frees deterministically; Rust, Hylo, ATS, Move and SPARK ship without a GC | Every model without a GC or general RC restricts closures: Bend rejects `map` with a capturing function, Blood makes closure literals second-class (call arguments only), Vine needs `fn*` and copies captures, Rattle's linear captures make linear closures, Rust has three closure kinds and a `'static` bound on spawned ones, Hylo's projection captures cannot escape, ATS has four closure kinds, Move's runtime closures cannot capture references, SPARK has none ([§3.6](#36-closures)) |
| Lean and Koka show a GC-free FP language can keep unrestricted closures, using RC; Swift does the same for an imperative one; Blood shows a narrower route: RC only for the closures that must be kept (`fn(T) -> R` values copy their captures into a counted cell), none for the rest | Lean and Koka pay with silent copies whenever a closure holds a capture it would update (a capture is shared while the closure lives); Swift with atomic counts and `[weak self]` cycle-breaking; Blood with copied captures and a second closure form to learn |
| Arenas make graphs cheap (Zig, Lean, Bend, Blood's `Arena<Id, T>` and `Vec`s of indexed records, Hylo's and Move's index tables, SPARK formal containers) | Every GC-free model forbids or complicates parent pointers and shared graphs ([§3.7](#37-cyclic-and-shared-data)), except Vale's run-time-checked back-edges, which pay a check per dereference and halt on error |
| Batch B: F*'s Low\* and Pulse ship GC-free C from a full dependently typed language; Cherry and Idris 2's RefC keep unrestricted closures with counts, as Lean does | Low\* has no closures at all and Pulse's C closures are freed by hand; Pulse expresses doubly linked lists, but Low\* took "more than six months" for one; Cherry and RefC leak cycles through references; RefC has no threads |
| Batch C: Ur/Web's server runs without a GC or RC with no annotations at all, and Terra's generated code runs without its generator's collector | Ur/Web pays with closures: none may exist at run time on the server ("Anonymous function remains at code generation"), and graphs and caches move to SQL; Terra has only staged closures and hand-built environments, with no checks of any kind |

### 6.2 Static uniqueness vs invisible runtime uniqueness

| Static (Ship and OxCaml modes, Rattle and Rust `&mut`, Hylo `inout`/`sink`, Swift `UniqueArray`, Scala `consume`, [Clean](../memory-concepts.md#52-uniqueness-types-vs-linear-types-clean)) | Runtime (Lean, [Koka](../languages/koka/memory.md#6-linearity-affinity-uniqueness-in-the-types), Swift CoW, Python, pandas) |
| --- | --- |
| Ship tests `heap: 0`; explicit `*.Unique` APIs fail to compile instead of copying | One definition serves unique and shared callers: "the uniqueness property is not part of the type" (Perceus); FP² argues static uniqueness "leads to code duplication, where a single function can have multiple different implementations" |
| Erases cleanly on JS | Lean's own users needed `markLinear` (4.35), a third-party `lean-unique`, and a 2027 roadmap item for "uniqueness annotations"; Koka's `fip` is a warning and says nothing about callers |
| Ship's unannotated default silently falls back to a copy, so it shares Lean's cliff for code without modes | Python's hidden uniqueness reuse broke pandas when the interpreter changed its counts, and a wrong proof caused gh-143401 |
| OxCaml took "types first, reuse later" in ICFP 2024 and, two years on, has uniqueness checking but no compiled in-place reuse (`overwrite_` is Alpha, "Overwrite not implemented") | Swift shows the cost of keeping both: `Array` (CoW, run-time test) and `UniqueArray` (noncopyable, no test) are two families of collections |

FP² names the two embeddings exactly: "a static approach based on uniqueness typing, or a dynamic approach based on precise reference counting. We have a full implementation based on the dynamic approach in the Koka language" ([koka §6](../languages/koka/memory.md#6-linearity-affinity-uniqueness-in-the-types)). Changed with Batch A: the static side now has a production-scale cautionary data point (OxCaml), and the "both" side a production precedent (Swift). Changed with Batch B: Idris 2 shows that a static *linearity* discipline is not the static side of this tension at all. Quantity 1 says "will be used once", not "nobody else holds it", so even a fully linear Idris 2 program gets in-place update only from run-time counts (RefC) or from APIs built so that uniqueness holds by construction; F*'s Cherry, like Lean, sits on the runtime side with the same silent-copy failure. Batch C adds a third position: uniqueness inferred *statically* but never written. Elixir's compiler proves some tuples and records unshared (OTP 27) and updates them in place, with no annotation and no count; its page's verdict is "unpredictable; no way to require it", which is Lean's cliff without Lean's run-time fallback telling you nothing changed semantically ([elixir §6](../languages/elixir/memory.md#6-linearity-affinity-uniqueness-in-the-types)). Nix's evaluator shows the cost of having neither: Snix's maintainers name Lean- and Koka-style counts as the fix for quadratic `//` folds.

### 6.3 Linear resources vs multi-shot continuations

| For multi-shot | Against |
| --- | --- |
| design OQ 11: some search and backtracking handlers need it; Unison has it and ships continuations | A continuation resumed twice uses its captures twice; Unison's `Scope` refs leak between resumptions (sketch); Scala Native forbids stack addresses in `multi` |
| RC/GC make it memory-safe: Koka dups the resumption's frame closures when shared; Effekt-LLVM copies the stack only when shared and keeps `var`s correct by addressing them from stable prompts ([§3.9](#39-effects-continuations-and-async)); both run without a GC | Rattle, Rust, C# and Bend all keep linear/stack-only values out of suspensions; OxCaml stays one-shot so its regions stay sound; Koka and Effekt close a file once per strand; making `cap` linear (§5.1) and multi-shot handlers coexist needs control-flow linearity in the types (POPL 2024) |
| Koka's `linear effect` and `raw ctl` already separate one-shot operations from general ones in the type | Shared resumptions silently disable Koka's in-place reuse for everything they captured |
| Racket runs multi-shot delimited continuations in production on segmented stacks, with `dynamic-wind` re-running entry and exit code on each re-entry; F*'s Pulse makes duplicating an effect tree safe by keeping ownership out of it, in the interpreter's preconditions | Racket pays with a GC and retention (a saved continuation keeps every frame alive); Idris 2 must make a continuation that captures a linear value linear, which is why its linear bind follows only actions that cannot throw |
| Batch C: PureScript's `Run` and Flix's copied frames run multi-shot handlers on a GC with nothing to track, because nothing captured is linear | Links shows what the fix costs in practice: control-flow linearity is another kind on effect rows plus new syntax (`xlin`, `lindo`, `=@`), its errors are about kinds rather than effects, and it ships disabled by default (still so on the 2026 branch), so the default build still segfaults on the published example |

### 6.4 Native model vs JS target

| For one model everywhere | For a different strategy per target |
| --- | --- |
| Static disciplines erase on JS for free ([§3.14](#314-other-targets-especially-javascript)) | Count-based reuse has no JS precedent; emulating counts costs a field and a write per copy *(primer assessment)* |
| One semantics (design §2) | Bend, Scala, Koka and Effekt already run different memory strategies per target; Batch B adds Idris 2 (GC or RC by backend), F* (GC, RC or proved manual memory, chosen at extraction) and Dafny (GC or RC by target) |
| F*'s erased specifications cost nothing on any target ("Static guarantees … are erased and cost nothing on any target") | Dafny's leak behaviour changes with the target (cycles collected on five, leaked on two); Idris 2's threads exist only on Chez; F*'s Rust output adds bounds checks Pulse already proved unnecessary |
| Koka keeps its semantics on JS by skipping Perceus, so one Core feeds both targets | Bend's divergence (an affine value duplicated on JS, WONTFIX #872) shows per-target strategies can break semantics, not just performance; Koka had to add a run-time multi-shot check before in-place TRMC on JS |
| Batch C: PureScript keeps one memory semantics (immutable values, no identity, scoped release) on JS, Erlang, Chez and Go | Ur/Web runs regions on the server and a GC in the browser from one source, and the split is visible: the same function compiles for the client and is rejected for the server if it keeps functions as data |

### 6.5 Annotation burden vs inference

| Inference (Bend share/borrow, Lean borrow, Ship and OxCaml mode inference within a file, C# declaration-form contexts, SPARK move/borrow/observe from the access-type kind, Rust lifetime elision and closure capture modes, Swift ARC for copyable code) | Explicit (Rattle and Rust lifetimes where elision fails, Blood `mut`/`move` at both ends and `from { p }` on returned views, Hylo conventions and `.copy()`, ATS `!T >> U` and proof arguments, Move abilities, Vine flex marks) |
| --- | --- |
| Hylo, SPARK and Move get memory safety with no lifetime syntax at all: second-class references (parameters, projections, scoped borrows) need none | They pay in expressiveness: no returning a borrow except through Hylo subscripts or SPARK traversal functions of the first parameter, no conditional borrows (SPARK), no stored references (Move, Hylo) |
| OxCaml infers modes within a file | Interfaces must state them ("Inference does not cross file boundaries"); mode polymorphism is still Alpha |
| C# covers spans and ref returns with one keyword (`scoped`) | C#'s model "is still effectively binary": it cannot relate two returnable inputs |
| Bend counts only types it finds shared | Bend's whole-program share inference corrupted memory twice when a fact was missed ("both C lanes died 'bend: error 8'"); performance changes when a distant binder becomes shared |
| Lean infers borrows | Koka's borrow inference "does not work cross-module" ([primer §4.4](../memory-concepts.md#44-perceus-precise-optimised-rc-koka)); a content-addressed store compiles definitions separately (analysis) |
| Rattle keeps the checker untrusted, so a clever search costs completeness, not soundness | "a lifetime may not live long enough" appears 193 times across Rattle's 445 expected-error files; Rust's flow-sensitive checker (Polonius) has been in progress since 2018 and is not on stable |
| Batch B: Pulse infers frames, so untouched memory is never mentioned; Dafny lets aliasing be arbitrary with no lifetime syntax ("highly-aliased code that would require run-time checks or unsafe code in Rust") | Pulse's `fold`/`unfold` and recursive-predicate lemmas are hand-written; Dafny's frames, `Repr` sets and `fresh(Repr - old(Repr))` are on every mutating method, and a missing frame surfaces as an unrelated postcondition failure; Haskell's linear arrows are "always declared, never inferred" and Idris 2 has no quantity polymorphism, which kept linearity out of its Prelude |

### 6.6 Verification benefits of ownership vs their cost

| Benefit | Cost |
| --- | --- |
| With exclusive `&mut`, a call is "take a value, return a new value" for the prover ([primer §12.10](../memory-concepts.md#1210-formal-verification)); Rattle needs no prophecy variables | Rattle: every raw-pointer function proved by hand; ~200 safe forms with no generated proof; `Rc` is proved "only for safety and results" |
| SPARK and the Move Prover show it in industrial use: pointers and references become values, verification conditions stay first-order, no separation logic | SPARK: no cycles or DAGs without library models; prophecy annotations through borrows. Move: no stored references at all; the verifier itself is trusted code |
| ATS proves raw-pointer code safe at zero run-time cost, with dependent indices | Every proof is written by hand; "the code in ATS is a lot more verbose than its counterpart in C"; the library falls back to casts for complex structures |
| Pure functional code gets the same locality with no ownership (Lean, Koka) | Lean's prover then cannot see performance: copies are invisible to proofs |
| **Measured with Batch B**: on VeriBetrKV, moving 91% of the code from Dafny's dynamic frames to linear types gave "28% fewer lines of proofs and 30% shorter verification time overall"; F*'s authors write that F* "should have retained support for affine types" for Rust-style code; the Linear Dafny group went on to build Verus on Rust's ownership | Mariposa measured the linear version as "only slightly more stable"; the fork was never merged into Dafny; Linear Dafny kept dynamic frames for the 9% that is aliased, behind a trusted `BoxedLinear` |
| Batch B: separation logic gets locality without ownership *types*: Pulse's frame rule and permissions keep proofs local and allow aliasing Rust cannot express (doubly linked lists) | A second checker and specification language beside the types; affine, so leaks remain; only a borrow-checkable subset of Pulse extracts to Rust |

### 6.7 Arenas and regions vs a general heap

| Arenas / regions | General heap |
| --- | --- |
| Request-scoped work fits exactly (Zig per-request arena; Workers/Lambda invocations); one free; cycles free. **Changed with Ur/Web:** a production framework runs its whole server this way, with no GC fallback, no RC and no annotations ([§3.19](#319-per-request-heaps-with-no-gc-and-no-rc)) | Memory held until the region ends: MLKit leaked badly under pure region inference ([primer §7.1](../memory-concepts.md#71-region-inference-toftetalpin-mlkit)). Ur/Web does not contradict MLKit's result; it sidesteps it by forbidding long-lived in-memory data, which costs a database round trip for every cache and session, and its peak memory is the request's |
| Scala Native's `SafeZone` checks escape with capture sets (undocumented, experimental); Blood's `provide { std.mem.Arena } { … }` is a checked lexical region: a per-thread bump arena rewound at block exit, an escaping slice or view a compile error ("a slice or view leaves the `Arena` block that supplies it: return an owned value", Verified), and `needs { Arena }` makes the requirement part of a function's signature (15 `provide` + 46 `needs` in apps, 142 + 0 in toolchain packages) | Zig's arena is unchecked; Blood's escapes must be copied out, and a long block accumulates memory until it exits |
| OxCaml's regions are checked stack regions inside a GC language: function and loop bodies free their `local` values on exit, `exclave_` returns into the caller's region **[OxCaml · Stable]**; Rust 1.100 stabilised per-collection allocators (`Vec::new_in`), so a typed arena is now a type parameter; SPARK's secondary stack is a compiler-managed LIFO region for unknown-size results | OxCaml: tail calls end regions (`[@nontail]` needed), and a long-running region grows the local stack; Rust: the allocator becomes a parameter of every collection; Effekt's `region` is a scope for variables, not a memory arena (on JS `newRegion` returns the enclosing arena) |
| Batch B: F*'s Low\* pushes and pops stack frames as proof-level regions that become C braces; Haskell's compact regions keep a large immutable value in one GC-invisible block, freed when the last pointer into it dies; Racket's custodians are owner regions with memory limits, by reachability | Low\*'s heap regions "serve only to logically partition the heap" ("we do not support freeing heap objects en masse"); compact regions are same-binary only, hold no functions or mutable objects, and free all-or-nothing; custodians need a tracing GC to define reachability |
| Batch C: Ur/Web's nested regions placed by type free render-style sub-computations in O(1); Elixir frees a whole process heap at exit; Flix and PureScript type regions that confine mutation | Ur/Web's nested regions help only when the result is pointer-free; Elixir's long-lived processes still need in-process collection; Flix's and PureScript's regions free nothing ([§3.21](#321-four-meanings-of-region)) |

### 6.8 "Safe code can still leak"

| Claimed safety | Leaks that remain |
| --- | --- |
| Rattle: verified programs | "Nothing rules out a leak" |
| Lean: pure data cannot cycle | `IO.Ref` + closure cycles; sticky counts are "an intentional, bounded leak" |
| Vine: Allocated = Freed | Vicious circles, detected only after the run |
| Bend: no cycles | Leaked handles; past compiler bugs leaked cells |
| Blood: single owners, linear `Shared` | Arena growth inside a long block, ids nobody reclaims, FFI memory (Inferred) |
| Rust: memory-safe | `Rc` cycles, safe `mem::forget`, `Box::leak`: "*unsafe* code cannot rely on destructors to be run in order to be safe" (Nomicon) |
| Swift, Koka, Effekt-LLVM: no use-after-free | RC cycles (`ref` cells, class graphs), sticky counts (Koka), never-resumed continuations |
| Vale: no ownership cycles | Logical leaks; leaks on panic (no destructors run) |
| ATS: linear values must be consumed | Non-linear values without a GC; exceptions skipping frames (unverified) |
| Move: values without `drop` cannot be discarded | Abandoned storage; Sui `object::delete` orphans dynamic fields ("it will never be accessible again") |
| SPARK: absence of leaks **proved** | Named access-to-constant allocations (flagged), non-SPARK code, `Auto_Reclaimed` cycles ("not verified by GNATprove"), program exit |
| GC languages | Reachable garbage: listeners, caches, warm Lambda module state (Wing), detached fibers (effect); Batch B: Haskell's space leaks through unevaluated thunks, Racket's saved continuations |
| F* Pulse and Low\*, Iris: memory safety proved | Affine logics: "Pulse's separation logic is *affine*"; Low\* code in `ST` may `malloc` and never free and still verify; `Pulse.Lib.Mutex` has no `free`; Iris leaks "not ruled out unless a linear variant is used" |
| Idris 2 RefC, F* Cherry, Dafny's Rust/C++: no use-after-free | Cycles through references ("Reference cycles … leak; this is acceptable", Cherry); RefC's saturated counts are immortal; Dafny's `--raw-pointers` never frees anything |
| P: no data references at all | Unbounded queues; machines are never freed, only halted |
| Ur/Web: everything freed at request end | Start-up globals, FFI `malloc`, per-client message buffers for clients not yet timed out; heaps never shrink after a large request |
| Elixir: isolation, no use-after-free | **Binary leaks** (a small slice keeps a large refcounted binary alive until every holder GCs), unbounded mailboxes, never-collected atoms |
| Links: linear `End` "solves a class of memory leaks" (0.9) | Server mailboxes and callbacks for browsers that vanish without the `pagehide` beacon stay "until runtime shutdown" |
| Nix: store GC deletes only unreachable paths | Conservative scanning retains garbage in the evaluator; old generations keep everything in the store until deleted |
| Terra, Julia, Flix, PureScript, CUE | Terra: anything not freed, and JIT code is never freed. Julia, Flix, PureScript: reachable garbage (globals, closures, fibers). CUE: leaks reported in long-lived Go hosts |

Changed with Batch A: the table no longer has only negative entries. SPARK proves leak freedom per program, and Move's Borrow Checker paper proves absence of leaked locations for a formalized subset, but both carve out named exceptions; no input proves leak freedom without exceptions ([§8.1](#81-what-no-studied-language-does)). Batch B confirms that proving memory *safety* and proving leak freedom are separate: F*'s Pulse and Iris prove the first per program and deliberately not the second, because both logics are affine. Batch C adds a different kind of bound rather than a proof: Ur/Web and Elixir make a leak's lifetime that of its request or process, so a leak in ordinary code cannot outlive the unit that caused it, and Links shows the gap that remains when per-client state lives on a persistent server.

### 6.9 Must-consume values vs abnormal exit

New with Batch A. A linear value must be consumed on every path; panics, traps, exceptions and dropped continuations are paths the type checker does not see, and every Batch A language with must-consume values answers differently:

| Answer | Who | Cost |
| --- | --- | --- |
| Make leaks safe, so nothing may rely on a destructor | Rust (`mem::forget` safe since the 2015 "leakpocalypse"; `thread::scope` joins in the scope function instead of a guard's drop) | No guaranteed cleanup; scoped async tasks and some FFI patterns impossible |
| Exit the process without destructors | Vale (`panic` → `exit(1)`, "the compiler deliberately does not destroy locals"); Hylo (`Builtin.trap()`); Swift (a trap runs no `deinit`) | Resources rely on the OS; the author proposes a separate `onException` per linear type (Design only) |
| Roll back the whole transaction | Move (abort "evaluates to the pre-state") | Requires an atomic unit; not available to long-lived processes |
| Prove the cleanup path | SPARK (leak checks at the end of scope whichever way it is left; `finally` may not raise); Batch B: F*'s Pulse ("This exact-transfer check applies to **all gotos**, including ordinary `return`, `break`, and `continue`"; a raised exception carries an ownership protocol for its payload, so the handler receives the resources) | Exceptions must be listed and proved; `Storage_Error` is still unanalysed. Pulse: native exceptions are verified but "Extraction of native exceptions is not yet supported" |
| Keep linear values off paths that can abort | Idris 2 (`Control.App`'s linear bind `bindL` follows only actions that cannot throw; `IO` has no exceptions) | Linear code cannot call anything that may fail |
| Unwind dynamically, with an owner tree for what unwinding misses | Racket (`dynamic-wind` post-thunks on exceptions, aborts and continuation jumps; `kill-thread` does not unwind, so custodian shutdown closes what a killed thread held) | Two cleanup models; no static check |
| Unwind to a known point and run every registered cleanup | Batch C: Ur/Web (an error `longjmp`s to the request start; pending cleanups run first-in first-out, transactional callbacks are told whether a retry follows, and the heap reset frees everything) | Only at request granularity; FFI code must register its cleanups |
| Release everything the failed unit owned | Batch C: Elixir (a process killed with `:kill` runs no `after`, but its heap is freed and its files, ports and tables close because they belong to it) | Only at process granularity; cleanup inside a process still needs `after` |
| Cancel the linear resources in the discarded continuation | Batch C: Links (raising an exception cancels every endpoint in the discarded continuation; a peer blocked on a cancelled endpoint raises) | Only for channels; nothing for other resources |
| Unknown | ATS (`longjmp` exceptions; "whether the checker rejects a `$raise` while linear values are live was not established"); Batch C: Terra (whether `defer`red calls run when a Lua error unwinds through Terra frames was not found) | — |

*(analysis)* For the new language the same question returns in two forms: an effect handler that aborts a computation (does not resume) is an abnormal exit for every linear value the computation holds, and a multi-shot resumption is a duplicating one ([§6.3](#63-linear-resources-vs-multi-shot-continuations)). Vale's page asks it directly ([vale assessment](../languages/vale/assessment.md#questions-it-raises)): "What happens to a linear value in an aborted continuation?"

### 6.10 Ownership in the types vs ownership in a logic

New with Batch B. The provers put ownership beside the type system, in a logic the verifier checks, rather than in the types the compiler checks.

| Ownership in a logic (Pulse, Low\*, Dafny frames, Iris) | Ownership in the types (Rust, Move, SPARK, Rattle, Linear Dafny) |
| --- | --- |
| Aliasing is allowed and reasoned about: Pulse expresses doubly linked lists "safely … but not in Rust"; Dafny verifies "highly-aliased code that would require run-time checks or unsafe code in Rust" | Every program gets the discipline for free, with no specification written; checks are fast and decidable ("with no SMT solving", Linear Dafny) |
| One logic covers memory, resources, locks and concurrency (Pulse invariants, Iris ghost state), and a type system can be proved sound inside it once (RustBelt) | F* dropped affine types in 2015 for complexity and its authors now regret it for Rust-style code; Dafny's largest user moved 91% of its code to linear types for proof size and speed |
| No lifetime syntax, no borrow-checker errors | A specification on every stateful function; manual `fold`/`unfold` (Pulse); frame errors that point at the wrong place (Dafny); proof instability under SMT (Low\*) |
| Erased completely: "no additional runtime checks" in the C | Leaks are not excluded (both logics are affine); trust extends to the SMT encoding and Z3 |

*(analysis)* The two meet in the hybrids: Linear Dafny (linear types for the unaliased majority, frames for the rest), Rust's verifiers (types give the uniqueness, the prover uses it, [§3.13](#313-proofs-and-erasure)), and RustBelt (types interpreted as logical predicates, proved once). For a language that wants both SMT proofs and native code without a GC, the question is which side carries the common case.

### 6.11 Long-lived state in memory vs outside it

New with Batch C. Three Batch C languages decide where state that outlives one unit of work lives, and each choice moves cost somewhere else.

| State outside the process's memory | State kept in memory |
| --- | --- |
| Ur/Web: everything long-lived is in SQL, so the server needs no GC, no RC and no frees, and a retry is a pointer reset ([§3.19](#319-per-request-heaps-with-no-gc-and-no-rc)) | Every cache, session and counter is a database round trip (or the experimental `-sqlcache` flag, or FFI); in-memory structures shared across requests are impossible |
| Links 2006: suspended server computations live in the browser as serialised continuations; "no state whatsoever is maintained on the server" | The payload is unauthenticated, unbounded and tied to one compiled program; Links 2019 moved to a persistent server for session-typed channels, and must then free per-client state when browsers vanish, which it cannot always detect |
| Nix: everything is an immutable store object, so drift, rollback and sharing are solved by construction | Mutable state (`/var`, database schemas) is outside the model entirely: "NixOS does not have any mechanism to deal directly with mutable state"; rollback cannot undo a schema change |
| Elixir: state lives *in* memory, but in an owning process, so its lifetime and its release are the process's | Every boundary is a copy, and data placement (which process, ETS, `persistent_term`) becomes the architecture |

*(analysis)* Alchemy's own runtimes already sit on the left side: a Lambda invocation or Worker request has no reliable in-memory state across invocations, and durable state lives in a database or a Durable Object. A memory model that assumes it can, as Ur/Web's does, run native code with no GC, no RC and no annotations; one that wants Elixir-style long-lived actors (Durable Objects are the nearest platform analogue) needs per-actor reclamation as well.

---

## 7. Options available

A catalogue of coherent packages. None is recommended. "Native without a GC" means no tracing collector on LLVM; "On JS" is what the package becomes on a JS host.

### 7.1 Perceus-style RC with reuse

```koka
// Koka (real, primer §4.4, from the Koka book): FBIP map compiles to an in-place loop when unique
fun map( xs : list<a>, f : a -> e b ) : e list<b>
  match xs
    Cons(x,xx) -> Cons( f(x), map(xx,f) )
    Nil        -> Nil
```

| | |
| --- | --- |
| Buys | No annotations; deterministic freeing; pure semantics with imperative speed when unique; immutable data cannot cycle; simple FFI (objects never move) |
| Costs | Count traffic; silent O(n) copies; thread-shared objects never exclusive again (Lean); cycles through mutable cells leak |
| Precedent | Lean 4, [Koka](../languages/koka/memory.md) (Perceus, frame-limited reuse, `fip`/`fbip` checks, first-class constructor contexts); hidden reuse in CPython; Batch B: F*'s [Cherry](../languages/fstar/memory.md#cherry-reference-counting-inserted-by-the-compiler) (Lean's scheme and counts, borrow inference per monomorphized instance, publication marking; the default `fstar.exe` is Cherry-compiled C), Idris 2's [RefC](../languages/idris2/memory.md#refc-compiler-inserted-counts-eager-drops-run-time-reuse) (same-constructor reuse only, decided during C emission). RC without reuse: Swift ARC, Effekt-LLVM, Dafny's Rust and C++ backends |
| Unproven | RC-with-reuse on JS (no precedent; Koka's JS backend skips Perceus); borrow inference across modules (Koka's is off by default and "does not work cross-module!"; Cherry's runs whole-program over monomorphized instances, so it needs no separate compilation); proof that RC insertion is correct (Lean proves only the counter arithmetic; Koka's garbage-free theorems are on paper, about the algorithm; Cherry is tested under AddressSanitizer, not verified); `fip` as an error rather than a warning, and with multi-shot handlers |
| Native without a GC? | Yes |
| On JS | Semantics preserved on the host GC; in-place reuse lost unless counts are emulated |

### 7.2 Ownership and borrows, with certificates

| | |
| --- | --- |
| Buys | No GC, no RC; data-race freedom; heap safety provable; borrow checker kept out of the trusted base (Rattle) |
| Costs | Lifetimes; linear-by-default friction (`derive(Drop)`, `while let`, `unreachable!()` arms); graphs via `Rc`/`Weak` or indices |
| Precedent | Rattle; [Rust](../languages/rust/memory.md); [SPARK](../languages/spark/memory.md) (move/borrow/observe inferred from the access-type kind, no lifetimes, leak freedom proved); [Move](../languages/move/memory.md) (second-class references, re-checked on bytecode at publish); Linear Dafny (`linear`/`shared` modes beside dynamic frames, a research fork, [dafny §6](../languages/dafny/memory.md#6-linearity-affinity-uniqueness-in-the-types)) |
| Unproven | Fit with a purely functional, dependently typed surface; algebraic handlers (Rattle, Rust, SPARK and Move have none); Rust's aliasing model for `unsafe` is still not normative. Batch B evidence on the proof side: Linear Dafny measured 28% fewer proof lines than dynamic frames on the same system, but was never merged |
| Native without a GC? | Yes |
| On JS | No precedent in the inputs; Rust reaches JS only through Wasm linear memory and handles, where ownership ends at the boundary (TS page) and wasm-bindgen frees forgotten wrappers through a `FinalizationRegistry` ([rust §15](../languages/rust/memory.md#15-other-targets)) |

### 7.3 Affine by default, with share and borrow inference

| | |
| --- | --- |
| Buys | No GC; counts only where sharing exists; frees compiled into matches; fork/join parallelism and GPU from ownership |
| Costs | Closures callable once; whole-program inference; a missed fact corrupts memory; hot types pay on every node |
| Precedent | Bend 2 |
| Unproven | Separate compilation; verified runtime ("the C runtime is unverified") |
| Native without a GC? | Yes |
| On JS | Host GC, no counts; one arm "may duplicate an affine value" |

### 7.4 Linear by default with copy and drop as traits

| | |
| --- | --- |
| Buys | Must-use resources for free (`IO`, `File`); polymorphism through ordinary trait resolution; a `cap` kind is a type with neither impl |
| Costs | A flex mark on every data type; silent forks when a value is reused |
| Precedent | Vine (on nets), Rattle (trait-decided kinds), [Move](../languages/move/memory.md#6-linearity-affinity-uniqueness-in-the-types) (a type with no abilities is linear; `copy`, `drop`, `store`, `key` switch restrictions off; only the defining module destroys a value), [Austral](../memory-concepts.md#57-austral-a-minimal-specified-design) |
| Unproven | This discipline on a conventional λ runtime with a heap *(analysis: nothing in it depends on nets; Move shows it on a heap-free VM, Rattle with a heap)*; a type that is linear in some contexts and not others (Move needs two types) |
| Native without a GC? | Yes (needs a freeing mechanism underneath: drops, RC, or nets) |
| On JS | Erases |

### 7.5 Mutable value semantics with linear resources

| | |
| --- | --- |
```blood
// Blood (Real: std/box.blood, Blood 0.0.4 std-store): a borrow may be returned when its lender is named
/// A read of the boxed value where it lies, so no copy is made.
pub fn std.Box.view<T>(b: std.Box<T>) -> view T from { b } {
    b.slot[0u64]
}
```

| | |
| --- | --- |
| Buys | No GC; no lifetime variables (a returned view names its lender parameter, `-> view T from { p }`); no RC on ordinary values (`str`, `Vec`, `buf`); borrows that cannot outlive their lender; imperative surface that is observationally pure (design OQ 22); structurally derived `Discard`/`Storable`/`Portable`/`Shareable` give `linear` resources and data-race freedom from the same vocabulary; checked lexical arenas; fork tasks that borrow without copying |
| Costs | Explicit clones where sharing would be natural (8,980 in app code; thermite 1.4 s vs 0.6 s, measured before `from` existed); no reference values, so trees by index; views chosen by a conditional have "no legal spelling yet"; no views stored in long-lived structs; closure literals second-class, kept closures copy their captures; `Shared` needs explicit `share`/`release` |
| Precedent | Blood (Anomaly); [Hylo](../languages/hylo/memory.md) (four conventions, projections, must-consume by omitting `Deinitializable`, no RC and no CoW in its library); [Swift](../languages/swift/memory.md) (MVS over ARC + CoW, with `~Copyable`/`~Escapable` layered on); [Mojo](../memory-concepts.md#84-mojo) (primer only); [P](../languages/p/memory.md) (value semantics by eager deep copy over a host GC, no linear resources; see [§7.19](#719-isolation-by-eager-deep-copy)) |
| Unproven | Blood's compiler source is private (a prebuilt 0.0.4 binary and the std source are public; the generated code was read from IR templates and disassembly, not run); whether small read parameters pass by address (Unknown); how resumable continuations would interact (Blood and Hylo have none; Swift's are one-shot); Hylo's closures, collections and concurrency are not in its current compiler, and it has no benchmark of Hylo programs |
| Native without a GC? | Yes (Claimed for Blood, no collector found; Blood keeps a narrow, explicit RC for recursive-enum and closure-environment cells and `Shared<T>`; Swift uses RC for CoW buffers) |
| On JS | Static parts erase; copy-on-write needs count emulation (Blood and Hylo have no CoW and no JS backend; Swift runs ARC in Wasm linear memory; Hylo's 2021 paper suggests "inout parameters as writeable keypaths" on managed runtimes) |

### 7.6 Modes over a GC

| | |
| --- | --- |
| Buys | Zero required annotations in implementations (OxCaml requires modes in `.mli` interfaces for cross-file use); stack allocation where proven; in-place reuse where proven (Ship only; OxCaml's is not compiled); `@ shared` race freedom (Ship: immutable sharing only; OxCaml: shared mutable state through capsules, proved for the calculus); allocation as an effect (`forbid [Std.Effect.GC]`) or a checked attribute (`[@zero_alloc]`) |
| Costs | Still a GC: pauses, headroom, a runtime; silent copy fallbacks |
| Precedent | Ship, [OxCaml](../languages/oxcaml/memory.md) (nine axes, regions with `exclave_`, `[@zero_alloc]`, data-race freedom proved for the calculus), Scala capture checking, C# `ref struct`; Batch C: [Flix](../languages/flix/memory.md)'s read/write region effects (a GC'd discipline that confines mutation, see [§7.23](#723-regions-that-confine-mutation-and-free-nothing)) |
| Unproven | A GC-free subset beyond leaf kernels (Ship documents no explicit free of a unique buffer; OxCaml "cannot … free heap memory deterministically"); in-place reuse from uniqueness (OxCaml: Alpha, not compiled after two years); mode polymorphism (Alpha); modes on Ship's JS backend |
| Native without a GC? | No, except a `forbid GC` subset |
| On JS | Modes erase; host GC |

### 7.7 Generational references

| | |
| --- | --- |
| Buys | Free aliasing and cycles; use-after-free becomes a trap |
| Costs | Fat references; a check per dereference; failure is a crash, not a compile error |
| Precedent | [Vale](../languages/vale/memory.md) (shipped 0.2, 2022; 32-bit generations by default); [slot maps](../memory-concepts.md#92-slot-maps-and-generational-indices) as a library (Rust `slotmap`); Effekt's generational I/O handles; Blood uses generation checks only on library handles that can be closed under you (`std.rt.ReadView`, `std.hot` slots), not on ordinary values ([§3.17](#317-run-time-checked-references-generational-references-and-group-borrowing)) |
| Unproven | Vale is archived; its successor Valen uses group borrowing and has generational references "temporarily disabled", with "normal" (non-probabilistic) ones and reference counting planned back on top of group borrowing; the elision tools (regions, inline data, hybrid-generational memory) were prototyped or abandoned (HGM after 31–32 attempts); no benchmark against another language; multi-shot interaction unknown |
| Native without a GC? | Yes |
| On JS | Checks redundant on a GC |

### 7.8 Interaction nets

| | |
| --- | --- |
| Buys | No GC or counts anywhere; implicit parallelism; deterministic interaction counts; Allocated = Freed as a leak/deadlock detector |
| Costs | Per-core overhead (~50–100× native, unverified estimate); sharing is copying; vicious circles; dup-of-dup hazard for multi-shot |
| Precedent | Vine; HVM lineage (Bend 2 appendix) |
| Unproven | LLVM or JS backend; algebraic handlers over nets |
| Native without a GC? | Yes |
| On JS | No backend; "an interpreter in JS would be slow" |

### 7.9 QTT quantities on binders

| | |
| --- | --- |
| Buys | One annotation for erasure and linearity; types checked at quantity 0, so a linear value can appear in its own type; erasure stated in signatures and checked ("m is not accessible in this context"), which Idris 2's author ranks as the most valuable feature; linear protocols (typestate, session types) as libraries |
| Costs | A quantity on every non-default binder; no quantity polymorphism (Idris 2: so linearity stayed out of the Prelude); linear paths cannot throw; an implementation needs unification that respects quantities (Idris 2 #3367 reads an erased value at run time); quantity 1 is linear, not unique, so it licenses no in-place update by itself |
| Precedent | [Idris 2](../languages/idris2/memory.md) (own page since Batch B); [Agda](../languages/agda/memory.md) (the 0/ω fragment only, explicit `@0`, implicits not erased by default; `Quantity1` unexposed; a formalised erasure calculus); Haskell's multiplicities on arrows instead of binders; Bend 2's `-`/affine/`+` (with "certify-once", which QTT forbids). Contrast: Move puts linearity on the type, ATS on the sort, Hylo on a trait conformance ([§3.5](#35-linearity-affinity-uniqueness-in-the-types)) |
| Unproven | "Using linearity for memory management" is still an open question in Idris 2's docs; Batch B confirms no Idris backend uses it: quantities are dropped before code generation, and RefC's reuse comes from counts. Keeping quantities in the backend IR (so a backend could skip counts for linear-and-unique values) needs uniqueness as well as linearity and validation after optimisation, and no studied language does it |
| Native without a GC? | Not by itself; needs one of 7.1–7.5 underneath (Idris 2's RefC is 7.1 underneath, with linearity erased) |
| On JS | Erases |

### 7.10 Manual allocation with arenas and regions

| | |
| --- | --- |
| Buys | Every allocation visible; request-scoped arenas; testable OOM; no runtime |
| Costs | Nothing checked (Zig); or region annotations ([Cyclone](../memory-concepts.md#72-cyclone-explicit-regions-in-a-safe-c)); memory held until the region ends |
| Precedent | Zig; Scala Native `Zone`/`SafeZone`; TigerBeetle static allocation; Blood's checked lexical arena as a capability (`needs { std.mem.Arena }` / `provide { std.mem.Arena } { … }`, escapes a compile error), alongside manual `SlabArena`; Rust's per-collection `Allocator` (stable 1.100); OxCaml's checked stack regions; ATS manual `malloc`/`free` made safe by views (see [§7.12](#712-linear-proofs-of-ownership-views)); F*'s Low\* `push_frame`/`pop_frame` stack regions, proved matched by the `Stack` effect (heap regions are logical only); Haskell's compact regions (one GC-invisible block per value, freed all at once); Batch C: Terra (manual `malloc`/`free` with `defer`, unchecked), Ur/Web's request heap and nested regions ([§7.21](#721-per-request-heap-reset-with-long-lived-state-outside-memory)) |
| Unproven | Checked regions in a pure functional language beyond request-scoped code (MLKit needed a GC fallback; Blood's are checked but sit in an imperative value-semantics language; **changed with Ur/Web:** a pure language runs region-only in production when long-lived state is kept out of the heap) |
| Native without a GC? | Yes |
| On JS | Arena = `ArrayBuffer`, or let the host GC collect |

### 7.11 Hybrids

| Hybrid | Precedent | What it buys | What is unproven | Native w/o GC / on JS |
| --- | --- | --- | --- | --- |
| Static uniqueness where provable, RC fallback | FP² (both embeddings), Lean's 2027 plan, `lean-unique` (checks uniqueness after RC insertion, "existing theorems apply unchanged"); Swift (CoW `Array` beside noncopyable `UniqueArray`); Koka's Perceus paper names "unique types" to remove uniqueness checks as future work | Guaranteed in-place where annotated; unannotated code still runs | Closures and library summaries are the limits `lean-unique` lists; Swift keeps two collection families | Yes / static part erases, RC part loses reuse |
| Linear `cap` only, RC or GC for `data` | design OQ 21 option A; effect (Layers RC'd over a GC); C# lesson "give exactly these an affine/linear type"; Swift (ARC data, opt-in `~Copyable` handles); Move (hot potatoes and capability objects beside ordinary `copy, drop` data) | Resources checked; data unannotated | Multi-shot handlers holding a `cap` | Depends on `data` strategy |
| Different strategy per target | Bend (C vs JS), Scala (Native vs JS), Koka (Perceus on C, host GC on JS), Effekt (RC + segmented stacks on LLVM, GC + CPS + arenas on JS), TS page option "a tracing GC for the JS target"; Batch B: Idris 2 (Chez/JS GC, RefC counts), F* (OCaml GC, Cherry RC, or proved manual C, chosen at extraction), Dafny (GC on five targets, RC on Rust/C++) | Each target uses its natural model | Semantic divergence (Bend #872); Koka's run-time multi-shot check for TRMC on JS; leak behaviour that differs by target (Dafny); features that exist on one backend only (Idris 2 threads on Chez) | Yes / host GC |
| Different strategy per tier, one source | Ur/Web (request regions on the server, the browser's GC on the client); Links (OCaml GC and JS GC, with server state shipped to the client) | Each tier uses what its platform gives | Programs legal on one tier and not the other ("too higher order" on the server only) | Yes (server) / host GC |
| Tiers in one language: functional code on GC/RC, low-level code with proved manual memory | F*: ML-style F* (OCaml or Cherry) beside Low\*/Pulse, meeting at extraction; Haskell's linear-base pools for foreign memory beside the GC heap | The common case needs no specifications; hot or GC-free code gets them | Two (or three) languages to learn; F*'s tiers share no memory model | Low-level tier yes / no JS target in F* |
| Linear types for the unaliased majority, a logic for the aliased rest | Linear Dafny (`linear`/`shared` modes, `BoxedLinear` into frames-verified heap objects) | Fast, SMT-free checking where possible; arbitrary aliasing where needed | Never merged; "only slightly more stable"; the trusted `BoxedLinear` boundary | Yes (C++ backend) / — |
| Strategy per region | [Verona](../memory-concepts.md#75-reference-capabilities-pony-and-verona) | GC, RC or arena chosen per isolated region | Research stage | Partly / ? |
| Ownership by default, narrow RC where ownership cannot reach, arenas as an effect | Blood: single owners and views for ordinary values; counted cells for recursive enums and kept closures; a linear `Shared<T>` for shared data; `provide { Arena }` blocks. Rust: ownership with library `Rc`/`Arc`/`RefCell` as the run-time escape. SPARK: a strict ownership core with verified library aliasing models (explicit memory map with footprints, RC with weak handles) | Closures and recursive data without a GC; RC cost paid only where it appears | Blood: cell cycles ruled out only because enums are immutable (Inferred), no published evaluation. Rust: two mental models, panics instead of compile errors. SPARK: RC cycles not verified | Yes / no JS backend |
| GC by default, avoided per function | OxCaml: stack regions, unboxed layouts, `[@zero_alloc]`, static data-race freedom, all opt-in over the OCaml 5 GC | A safe default with checked GC-free hot paths | Never "no GC"; the minor collector still stops every domain | No / modes erase |
| Allocation as an effect | Ship `forbid [Std.Effect.GC]`; F*'s Low\* `Stack` effect (no heap allocation, hence "no memory leak"); OxCaml `[@zero_alloc]` (an attribute checked after optimisation, not an effect); Blood's `needs { std.mem.Arena }` (where allocation goes, not whether) and run-time `@budget(max_heap_allocs = N)`; Koka's `fip(n)` (at most n allocations, if arguments are unique) | A checked no-allocation subset, function by function | Generic code needs effect polymorphism (OxCaml: "all indirect calls are considered to be allocating"); no statically checked bounded (non-zero) budgets except Koka's conditional `fip(n)`, which is a warning | Subset only / erases |

### 7.12 Linear proofs of ownership (views)

New with Batch A. Ownership of each memory location is a linear proof term (`a @ l`), threaded through code and erased before compilation; allocation returns a proof plus a capability to free ([§3.2](#32-who-frees-and-what-the-compiler-inserts)).

| | |
| --- | --- |
| Buys | Memory safety for raw pointers, pointer arithmetic and manual `free` at zero run-time cost; C data layout; cyclic shapes describable as proofs over addresses; typestate through `!T >> U`; dependent indices in the same language |
| Costs | Proof plumbing on every pointer-using signature; hand-written proofs, no automation beyond linear arithmetic; untracked `praxi` axioms; a second, GC'd style for non-linear values; errors printed as internal constraint terms |
| Precedent | [ATS](../languages/ats/memory.md) (ATS2, shipping since 2013, effectively frozen; ATS3 pre-release); Rattle's separation-logic proofs are the automated, kernel-checked relative |
| Unproven | Complex structures proved rather than cast (the library uses casts); a usable error story (the ATS3 rewrite exists mainly to flatten the learning curve) |
| Native without a GC? | Yes for linear code; non-linear values need Boehm or leak |
| On JS | ATS's JS/Python backends drop views and pointers; the linear discipline is unused there |

### 7.13 No heap: tree-shaped values and durable storage

New with Batch A. The language has locals, a stack and a typed durable store, and nothing else; references are second-class paths that are never stored ([§3.1](#31-where-values-live)).

| | |
| --- | --- |
| Buys | No GC and no visible RC; no cycles; every value serializable; references eliminated in proofs; leaks of linear values are compile errors; storage cost visible and charged |
| Costs | Graphs, parent pointers, iterators and views become ids or indices; no recursive types; no returning references into storage; storage that is never reclaimed (orphans, abandoned data) |
| Precedent | [Move](../languages/move/memory.md) (Aptos, Sui), with [storage.md](../languages/move/storage.md) for durable-type upgrades |
| Unproven | Outside a transactional VM: Move relies on transaction rollback for cleanup and on gas for bounds |
| Native without a GC? | Yes (the VMs are Rust) |
| On JS | No precedent; nothing in the model depends on the host *(analysis)* |

### 7.14 Leak freedom as a proof obligation

New with Batch A. Every assignment, end of scope and deallocation generates a proof obligation that no owned memory or resource is lost; the same machinery covers files through a "needs reclamation" predicate ([§3.8](#38-resources-that-are-not-memory)).

| | |
| --- | --- |
| Buys | Deterministic, GC-free resource safety checked before run time, for memory and non-memory resources alike; the closest the inputs come to "a leak-freedom guarantee" |
| Costs | Explicit `Close`/`Free` on every path, error paths included; no cycles or sharing without library models whose cycles are not verified |
| Precedent | [SPARK](../languages/spark/memory.md#3-who-frees-and-when); Move's must-consume abilities and its proved absence of leaked locations for a formalized subset; ATS's linear values |
| Unproven | In a language with closures and handlers (SPARK has neither); through `finally` on exceptional paths (no test found). F*'s Pulse has closures and exceptions and checks exact ownership transfer at every exit, but its logic is affine, so it stops short of leak freedom (`drop_` is a proved operation) |
| Native without a GC? | Yes |
| On JS | Erases (a proof obligation has no run-time form) |

### 7.15 Continuations as reference-counted stacks

New with Batch A. Each handler runs on its own counted stack segment; capturing a continuation unlinks segments, resuming a unique one relinks them, resuming a shared one copies; mutable variables are addressed relative to stable prompts so copies stay correct ([§3.9](#39-effects-continuations-and-async)).

| | |
| --- | --- |
| Buys | Multi-shot handlers on native code without a GC; O(1) one-shot capture and resume; correct backtracking of local state |
| Costs | A custom stack runtime; re-entrant resumption is a run-time panic; nothing for linear resources in a continuation; RC cycles leak |
| Precedent | [Effekt](../languages/effekt/memory.md#10-effects-continuations-and-async) (LLVM backend, ICFP 2025); Koka's counted closure-chain resumptions are the stackless relative; Chez Scheme's segmented stacks under Racket are the GC'd relative (capture splits a segment, with one-shot `call/1cc` promoted to multi-shot when captured) |
| Unproven | Performance against other handler implementations (the ICFP 2025 tables were not read); multi-threaded runtimes (counts are non-atomic) |
| Native without a GC? | Yes |
| On JS | Effekt uses CPS and snapshottable arenas instead |

### 7.16 Separation logic as the ownership system

New with Batch B. Ownership is a resource in a function's pre- and postconditions (`pts_to r #p v`), split and joined by fractional permissions, with frames inferred; the programmer allocates and frees by hand, and the verifier proves every access owned ([§3.13](#313-proofs-and-erasure), [§6.10](#610-ownership-in-the-types-vs-ownership-in-a-logic)).

| | |
| --- | --- |
| Buys | No GC and no RC, with no checks in the output; aliasing allowed (doubly linked lists, back pointers); data-race freedom and invariants for shared mutable state; exact ownership transfer at every `return`, `break` and `raise`; the same code extracts to C, OCaml or (a borrow-checkable subset) Rust; no linear or ownership types in the language |
| Costs | A specification on every stateful function; manual `fold`/`unfold` and hand-written predicate lemmas; a second checker beside the type checker; affine, so leaks are allowed; trust in the SMT encoding, Z3 and unverified extractors |
| Precedent | F*'s [Pulse](../languages/fstar/memory.md) (PulseCore proved sound in F*; a DPE implementation and a verified generational GC for OCaml written in it); its predecessor Low\* (region model and `modifies`, deployed as HACL\* and EverParse, now frozen); Iris and VST in Rocq as the logics where such reasoning is proved about other languages |
| Unproven | Pulse's native exceptions extracted to code ("not yet supported"); leak freedom; scale beyond the authors' own libraries (HACL\* is being re-implemented in Pulse) |
| Native without a GC? | Yes |
| On JS | No F* JS target; the specifications would erase *(analysis)* |

### 7.17 Heap in the logic: dynamic frames

New with Batch B. The language frees nothing and leaves reclamation to the target; the verifier models the heap and proves, from `reads`/`modifies` sets that are ordinary (often ghost) values, what each call may touch ([dafny §5](../languages/dafny/memory.md#frames-instead-of-ownership)).

| | |
| --- | --- |
| Buys | Arbitrary aliasing expressible; no lifetimes or ownership types; errors only where frames matter; one memory-free semantics for seven targets |
| Costs | Every frame is an SMT obligation, so verification slows as heaps grow (VeriBetrKV moved 91% of its code off it); frame errors surface as unrelated postcondition failures; values copy on every update; leaks and cycles behave per target |
| Precedent | [Dafny](../languages/dafny/memory.md) (Kassios's dynamic frames; IronFleet, AWS authorization); F*'s Low\* (`modifies`, `loc_disjoint`) |
| Unproven | Native code without leaks: the RC targets leak cycles and `--raw-pointers` has no deallocation statement |
| Native without a GC? | Only by leaking (Rust/C++ backends) |
| On JS | Host GC; Dafny's JS runtime pays BigNumber integers and linear-search sets |

### 7.18 Hierarchical resource owners with memory limits

New with Batch B. Resources are registered with a run-time owner (a custodian) that is current when they are created; owners form a tree; shutting one down closes everything below it, and an owner can be given a memory limit enforced by reachability accounting ([§3.18](#318-hierarchical-resource-and-memory-owners-custodians)).

| | |
| --- | --- |
| Buys | Kill-a-subsystem cleanup independent of lexical scope; per-tenant or per-request memory budgets; a run-time model of a Layer or deployment tree *(analysis)* |
| Costs | Runtime support for accounting; a second cleanup model beside scoped `dynamic-wind`; objects reachable from two owners are charged to one "arbitrarily"; a killed thread does not unwind |
| Precedent | [Racket](../languages/racket/memory.md#custodians) custodians (plus phantom bytes so foreign allocations count against limits) |
| Unproven | Without a tracing GC: reachability accounting would have to become allocation-site accounting *(analysis)* |
| Native without a GC? | Not as shipped |
| On JS | No precedent |

### 7.19 Isolation by eager deep copy

New with Batch B. Every value transfer (assignment, argument, return, message) copies; only compiler-made temporaries are moved; the only identity-bearing things are actors ([p §3](../languages/p/memory.md#3-who-frees-and-when)).

| | |
| --- | --- |
| Buys | No aliasing of data, so data-race freedom and actor isolation by construction; a direct SMT encoding of values (no heap to model); interleaving only at messages is sound for checking; no annotations |
| Costs | O(size) per transfer and per send, invisible in the source; no sharing of large read-mostly values (a server actor or a host-level escape); no closures or recursive data in P; unbounded queues |
| Precedent | [P](../languages/p/memory.md) (PChecker, PEx, PObserve, PVerifier); the same meaning with copy-on-write is Swift's and Lean's ([§7.5](#75-mutable-value-semantics-with-linear-resources)); Batch C: Elixir copies only at process boundaries, not on every assignment ([§7.22](#722-per-process-heaps-with-copy-on-send)) |
| Unproven | Production performance: P's backends are checkers; no measurement of its copy cost exists; why its user-facing `move`/`swap` was removed is unverified |
| Native without a GC? | P's 2013 C runtime freed machines by hand; today's backends use the host GC |
| On JS | No target |

### 7.20 A verified runtime as a stated hypothesis

New with Batch B. The compiler is proved correct assuming the memory manager meets a written specification; the collector is verified separately against that specification.

| | |
| --- | --- |
| Buys | A precise trusted base for memory ("terminates … or runs out of memory", given `runtime_input_spec`); verification of FFI clients against the collector's spec (VeriFFI) |
| Costs | The specification must be strong enough for its clients; CertiCoq's was not, and the strengthened one exposed bugs in the C collector, including "a corner case unlikely to have been uncovered in testing" |
| Precedent | [CertiRocq](../languages/rocq/memory.md#3-who-frees-and-when) (generational copying collector in C, VST proofs 2019 and 2026); F*'s Pulse-written verified GC for OCaml (a top-level "reachable sub-graph isomorphism" theorem) |
| Unproven | A verified RC runtime with reuse (Cherry and Lean's are tested, not verified; [§8.1](#81-what-no-studied-language-does)) |
| Native without a GC? | No: the verified runtimes are collectors |
| On JS | — |

### 7.21 Per-request heap reset with long-lived state outside memory

New with Batch C. Each worker allocates a request's data into a private bump heap and resets it when the request ends, aborts or retries; sub-expressions of pointer-free type run in nested regions freed in O(1); nothing in memory may outlive a request, so long-lived state is in a database or computed once at start-up ([§3.19](#319-per-request-heaps-with-no-gc-and-no-rc)).

| | |
| --- | --- |
| Buys | No GC, no RC, no frees, no annotations; transactional retry undoes memory in constant time; thread-private heaps with no synchronisation in generated code; no pauses; a fit with per-invocation runtimes *(analysis)* |
| Costs | No in-memory state across requests (every cache is a store round trip); server code must be first-order after optimisation (no run-time closures); heavy allocation within one request is a poor fit; heaps never shrink; work redone after growth |
| Precedent | [Ur/Web](../languages/urweb/memory.md) (ICFP 2015; TechEmpower; a production app at ~10 MB resident) |
| Unproven | Workloads other than "querying data sources and rendering the results"; a formal account of the region scheme (the argument is informal); closures that survive to run time under the scheme |
| Native without a GC? | Yes |
| On JS | Ur/Web uses the browser's GC for the same source's client code |

### 7.22 Per-process heaps with copy on send

New with Batch C. Each lightweight process owns its heap and collector; messages are copied; large immutable blobs are shared off-heap by reference count; a process's exit frees its heap and closes the resources it owns ([§3.20](#320-isolation-as-the-memory-model-per-process-heaps)).

| | |
| --- | --- |
| Buys | No global pause; no write barrier (immutable heap); data-race freedom on all values without types; deterministic, exact release on cancellation and crash; per-owner memory budgets; the same code sends to another machine |
| Costs | A copy per message and loss of sharing; special shared kinds for large data, each with its own leak or update cost (binary slices, `persistent_term` global scans); data placement is architecture; still a GC inside each process |
| Precedent | [Elixir](../languages/elixir/memory.md) on the BEAM (Armstrong's thesis, 2003, states the design); Racket places (separate heaps, messages copied); P's machines ([§7.19](#719-isolation-by-eager-deep-copy)) |
| Unproven | Per-process heaps managed by RC or regions instead of tracing (the Elixir page's option; acyclic immutable heaps make RC cycle-free) |
| Native without a GC? | Not as shipped; possible in principle *(analysis)* with short-lived processes (Ur/Web's reset) or RC per heap |
| On JS | No official target; Popcorn runs a BEAM, with its own heaps, in Wasm |

### 7.23 Regions that confine mutation and free nothing

New with Batch C. A lexical region types every mutable allocation; reads and writes are effects on the region; values cannot escape their region's scope; a function that mutates only inside its own region is pure; regions are erased before code generation and the GC frees as usual ([§3.21](#321-four-meanings-of-region)).

| | |
| --- | --- |
| Buys | Local mutation inside pure functions; read-only access granted by type (`Read[r]` without `Write[r]`); data-race freedom for region-local data (a spawned thread may touch only `Global`) |
| Costs | A region handle on every mutable allocation and exact effects on helpers; escape errors reported as unification failures; frees nothing, so it needs a GC or a pairing with an allocator |
| Precedent | [Flix](../languages/flix/memory.md) (0.82 read/write effects); [PureScript](../languages/purescript/memory.md) `ST`; Haskell `ST` |
| Unproven | The same regions backed by an arena freed at region end, which would have to check continuations, closures and `Global` references against the region (both Flix's and PureScript's pages name this option) |
| Native without a GC? | Not by itself |
| On JS | Erases (PureScript's `ST` compiles to a local `var`) |

### 7.24 Deployment artifacts as a heap

New with Batch C. Build outputs are immutable, hash-named objects with references; a closure (an object plus everything it references) is a complete deployment; profiles are roots, switching a generation is an atomic pointer swap, and a tracing collector deletes what no root reaches ([§3.22](#322-memory-across-stages-and-deployments)).

| | |
| --- | --- |
| Buys | Atomic upgrades and rollback; sharing of identical dependencies; safe deletion; content-addressed caching across machines |
| Costs | Disk held by old generations; references found by conservative scanning can be missed (hidden pointers); resurrection races; a daemon as trusted base; no place for mutable state, secrets or external resources with identity |
| Precedent | [Nix](../languages/nix/store.md) (Dolstra 2006; NixOS); Unison's hash-addressed code store is a code-only relative *(analysis)* |
| Unproven | Exact references from the language instead of scanning ("typed artefact values with tracked dependencies, like string context but static", the Nix page's option); combining it with resources that have identity and drift, which Alchemy's engine handles |
| Native without a GC? | Not applicable (a disk-level model) |
| On JS | Not applicable |

### 7.25 A collected generator producing GC-free code

New with Batch C. The earlier stage runs with a garbage collector and builds code for a later stage that has no collector and never calls the earlier stage's runtime; cross-stage values are converted at definition ([§3.22](#322-memory-across-stages-and-deployments)).

| | |
| --- | --- |
| Buys | Generators are easy to write; generated code runs on threads, GPUs and in saved binaries with no runtime; staged closures with environments fixed at generation time can be saved to object files |
| Costs | Terra checks nothing in generated code; two heaps meet at raw pointers (Lua can free memory Terra uses); a generator-process address baked into saved code is not rejected; JIT code is never freed |
| Precedent | [Terra](../languages/terra/memory.md) (Lua → LLVM); Zig's comptime memory frozen into rodata is the same-language relative; Wing's preflight → inflight copy is the GC-to-GC relative |
| Unproven | A type for "may cross into the later stage" that rejects references into the generator's heap (Terra has none; MetaOCaml's offline cross-stage persistence is the cited analogue) |
| Native without a GC? | Yes for the generated code |
| On JS | — |

### 7.26 Inline layout for immutable plain-data values under a GC

New with Batch C. Immutable values whose fields are all pointer-free have no header and no identity and are stored inline in registers, arrays and other objects; only mutable or pointer-holding values are heap objects; small unions get an inline tag ([§3.1](#31-where-values-live)).

| | |
| --- | --- |
| Buys | Arrays of records with no per-element allocation; dense optional columns (`Union{T, Missing}` with a tag byte); C-compatible layout; zero-cost wrapper types; GPU kernels written in the same language |
| Costs | Needs concrete types at compile time; abstract or polymorphic positions box, silently; performance depends on inference succeeding and is learned by measuring |
| Precedent | [Julia](../languages/julia/memory.md) (`isbits`, isbits unions, `Memory{T}`); C# structs and OxCaml unboxed layouts are the explicit relatives |
| Unproven | Without a GC (Julia's mutable and boxed values still need one); a static guarantee that a hot loop allocates nothing (Julia measures it) |
| Native without a GC? | No as shipped; the layout rule itself is independent of the collector *(analysis)* |
| On JS | No Julia JS target; typed arrays are the host's nearest equivalent |

---

## 8. Gaps and questions

This section is restated as it stands after all forty-two languages. Each gap keeps its evidence; the last column says which languages narrowed or filled it, in the order they arrived.

### 8.1 What no studied language does

| Gap | Where it stands | Narrowed by |
| --- | --- | --- |
| RC with in-place reuse on a JS target | Open. Koka's Perceus passes run only in its C code generator, so its JS backend loses reuse ([koka §15](../languages/koka/memory.md#15-other-targets)). The nearest JS-side substitutes are static: PureScript's "copy once, then mutate privately" (`Record.Builder`, `ST` arrays) and Elixir's compiler-proved destructive update of unshared tuples on a GC'd VM | Koka (confirmed C-only from the call graph); Batch C: PureScript and Elixir show uniqueness recovered without counts, by API or by analysis |
| Dependent types + native without a GC + algebraic effects with handlers | Open: no language has all three. ATS has dependent indices and GC-free linear code but no handlers; Koka and Effekt have handlers and GC-free native backends but no dependent types; Bend 2 has dependent types and no GC with an IO monad; F* has full dependent types and GC-free C (Low\*, Pulse) or RC (Cherry) but "No effect polymorphism, no handlers"; Idris 2 has a GC-free RC backend (RefC, experimental, no threads) with effects as libraries | Batch A (ATS, Koka, Effekt), Batch B (F*, Idris 2); Batch C adds no prover |
| Multi-shot handlers that are sound with linear resources, shipped and on by default | Open. **Corrected with Links:** the POPL 2024 fix ships in Links, behind `--track-control-flow-linearity`, off by default on `master` and the 2026 `eio` branch, and the paper's annotation-free variant is not implemented ([links §10](../languages/links/memory.md#10-effects-continuations-and-async)). Koka and Effekt ship multi-shot without a GC and do not track resources; OxCaml refuses multi-shot to keep regions sound; F*'s Pulse keeps ownership out of effect trees but has no run-time continuations | Batch A (Koka, Effekt, OxCaml), Batch B (Racket, F*, Idris 2's linear continuations), Batch C (Links: the fix exists and is opt-in) |
| Linearity used for memory management in a full (Martin-Löf-style) dependently typed language | Open. Filled for indexed dependent types by ATS; Idris 2 drops quantities before code generation on every backend; Agda never exposed its linear quantity. The goal behind the gap, full dependent types with GC-free memory, is met by F* without linearity ([§7.16](#716-separation-logic-as-the-ownership-system)) | ATS (indexed case), Batch B (Idris 2, Agda confirm open; F* meets the goal another way); Batch C: Links' linearity is "usage, not alias freedom" and buys no memory |
| A proof that compiler-inserted RC, drops or regions are correct | Open. Lean proves counter arithmetic only; Koka's garbage-free theorems are on paper about the algorithm; Swift's SIL verifier checks invariants inside the compiler; Hylo's definite deinitialization is unformalized; Rattle trusts its drop placement; F*'s Cherry is tested under AddressSanitizer. Ur/Web's region insertion is the simplest scheme in the set and its soundness is one informal sentence. The nearest verified relatives are collectors ([§7.20](#720-a-verified-runtime-as-a-stated-hypothesis)) | Batch B (CertiRocq and Pulse-written collectors); Batch C (Ur/Web adds a scheme simple enough to be a candidate, unproved) |
| A leak-freedom guarantee | Partly filled. SPARK proves absence of memory and resource leaks for verified code with named exceptions; Move rejects discarding non-`drop` values and proves no leaked locations for a formalized subset; ATS rejects leaking linear values. Affine logics (Pulse, Iris) permit leaks by design. No input guarantees it without exceptions | Batch A (SPARK, Move, ATS); Batch B (Racket's custodians detect and bound); Batch C: Ur/Web and Elixir bound every leak in ordinary code by its request or process, and Links shows what is left when per-client state lives on a persistent server |
| Closure serialization with checked linear capabilities, by content hash | Filled without the hash by Move (Aptos): abilities derived from captures, serialized as function identity plus captures. Unison ships closures by hash but checks nothing linear. Batch C adds two production formats that name code by something coarser than a definition hash: the BEAM's module + index + MD5 of the whole module (any edit to the module invalidates every closure from it) and Links' continuation frames named by IR ids (a recompile renumbers them; the payload is unauthenticated `Marshal`) | Move (filled, not by hash); Batch B (Haskell `StaticPtr`, Racket `serial-lambda`); Batch C (Elixir, Links, Julia's REPL-only code shipping) |
| Typed, checked request-scoped regions | **Changed with Ur/Web: filled for pure request-scoped code.** Ur/Web's request is the outermost region, nested regions are placed by type, and soundness comes from purity plus no server mutation, in production ([§3.19](#319-per-request-heaps-with-no-gc-and-no-rc)). Still open: request regions in a language that also keeps long-lived in-memory state and run-time closures (Blood's checked arenas are per block; OxCaml's per function; Flix's regions confine but free nothing) | Batch A (Blood, OxCaml), Batch B (Racket custodians, Low\* frames), Batch C (Ur/Web fills the narrow case) |
| A static allocation budget other than zero | Open. Ship and F*'s Low\* `Stack` effect forbid allocation; OxCaml's `[@zero_alloc]` checks zero; Koka's `fip(n)` is conditional and a warning; every non-zero budget in the set is checked at run time or build time | Batch B (Low\*, Racket); Batch C adds three more run-time or build-time budgets (Ur/Web `limit heap`, Elixir `max_heap_size`, Nix `maxClosureSize`) and Julia's practice of measuring |
| Linearity and uniqueness together in a dependently typed language | Open. Idris 2 has linearity, not uniqueness; Agda neither exposed; research points to Granule and Koka's FP²; OxCaml and Ship separate `once` from `unique` over a GC without dependent types | Batch B; nothing in Batch C |
| Zero-copy sharing of typed values between JS workers | Open. Only bytes in a `SharedArrayBuffer`; the Structs proposal is Stage 2 | Batch C: PureScript confirms workers copy by structured clone |
| Typed views-as-borrows for dataframes | Open. Python derives the requirements; Swift's `Span` and Hylo's projections are the nearest mechanisms; Low\* and Pulse give proof-level views. Julia adds the second large array ecosystem, with the opposite slicing default (copy; `view` aliases) and only a run-time overlap check; neither ecosystem checks aliasing statically, and Julia's page lists it among what "a static version would need" | Batch A (Swift, Hylo), Batch B (F*), Batch C (Julia) |
| A normative aliasing model for unsafe low-level code | Open. Rust's models are tested by Miri, not normative; Hylo states laws in prose; Rocq hosts formal models of calculi and C | Batch A, Batch B; Batch C: Terra has none |
| A type that rejects references into an earlier stage's heap in shipped later-stage code | **New with Batch C.** Terra bakes a Lua-allocated address into saved code and nothing rejects it; Links ships unauthenticated continuations; Julia ships closures by module and generated name. Wing copies at its phase boundary and Unison ships by hash, but neither types what may cross ([§3.22](#322-memory-across-stages-and-deployments)) | Wing, Unison (copy or hash); Batch C (Terra, Links) |
| Deployment closures whose references are tracked by the language, not found by scanning | **New with Batch C.** Nix finds runtime references by a conservative scan of output bytes, so a hidden hash gives an incomplete closure; its string context tracks dependencies dynamically during evaluation ([nix store §5](../languages/nix/store.md#references-are-found-not-declared)) | Batch C (Nix) |
| Per-actor heaps reclaimed without tracing | **New with Batch C.** Elixir's per-process heaps are traced; its page lists RC or regions per actor as unexplored; Ur/Web resets per request but has no long-lived actors | Batch C (Elixir, Ur/Web) |

### 8.2 Questions the design must answer, in order

Batch C adds four questions (marked †) and sharpens most of the others with its own precedents; the order runs from the defaults every program meets to the questions only some programs meet.

| # | Question | Sections bearing on it |
| --- | --- | --- |
| 1 | What is the default for an ordinary value: share (GC/RC), move (ownership/affine), copy (MVS: Swift implicitly with CoW, Hylo only by explicit `.copy()`, P eagerly on every transfer, Elixir at every process boundary), or no reference at all (Move's trees)? | [§2.3](#23-linear-vs-runtime-precisely), [§3.4](#34-aliasing-mutation-and-in-place-update-of-immutable-values), [primer §13 Q2](../memory-concepts.md#13-decision-map) |
| 2 | Who decides reuse on native: counts, compiler-placed drops, rewrites, or a request or process boundary that frees everything at once (Ur/Web, Elixir)? | [§1](#1-at-a-glance), [§3.2](#32-who-frees-and-what-the-compiler-inserts), [§3.19](#319-per-request-heaps-with-no-gc-and-no-rc), [§7](#7-options-available) |
| 3 † | Does long-lived state live in memory at all, or outside it (SQL for Ur/Web, the browser for Links 2006, the store for Nix), or in owners that free it as a unit (Elixir processes)? What does a per-invocation runtime's memory model assume? | [§3.19](#319-per-request-heaps-with-no-gc-and-no-rc), [§3.20](#320-isolation-as-the-memory-model-per-process-heaps), [§6.11](#611-long-lived-state-in-memory-vs-outside-it), [§7.21](#721-per-request-heap-reset-with-long-lived-state-outside-memory), [§7.22](#722-per-process-heaps-with-copy-on-send) |
| 4 | What does the memory model become on JS, and may semantics differ there, by target (Koka, Idris 2) or by tier in one program (Ur/Web)? | [§3.14](#314-other-targets-especially-javascript), [§6.4](#64-native-model-vs-js-target) |
| 5 | One-shot only, or multi-shot, and what happens to linear values in a continuation (control-flow linearity on by default, unlike Links)? | [§3.9](#39-effects-continuations-and-async), [§6.3](#63-linear-resources-vs-multi-shot-continuations), OQ 11 |
| 6 | Which values are linear, which affine, which unrestricted; is `cap` linear or affine; and is the discipline on the type (Move abilities), the sort (ATS), a trait conformance (Hylo), a suppressible default (Swift), a mode on uses (OxCaml), the binder (QTT, Idris 2), the arrow (Haskell), a subkind (Links), or a logic beside the types (Pulse)? And is "linear" meant to license in-place update, which needs uniqueness as well (Idris 2's `1` does not)? | [§3.5](#35-linearity-affinity-uniqueness-in-the-types), [§3.8](#38-resources-that-are-not-memory), OQ 21 |
| 7 | Are closures unrestricted (needs RC/GC sharing), restricted, split into two forms (Blood, Effekt, Move), or absent at run time on a GC-free tier (Ur/Web's server) or staged (Terra)? | [§3.6](#36-closures), [§6.1](#61-no-gc-vs-closures-and-sharing) |
| 8 | Is uniqueness visible in types, invisible at run time, inferred statically but never written (Elixir), or both? | [§6.2](#62-static-uniqueness-vs-invisible-runtime-uniqueness), [§7.11](#711-hybrids) |
| 9 | Who annotates, and can inference work definition by definition in a content-addressed store? | [§2.2](#22-who-pays), [§6.5](#65-annotation-burden-vs-inference) |
| 10 † | Which values are stored inline (Julia's `isbits` rule, C# structs, OxCaml layouts), and is a slice of an array or dataframe a borrow, an eager copy (Julia), or a copy on write (pandas 3)? | [§3.1](#31-where-values-live), [§3.4](#34-aliasing-mutation-and-in-place-update-of-immutable-values), [§7.26](#726-inline-layout-for-immutable-plain-data-values-under-a-gc) |
| 11 | How are cycles handled: impossible in pure data, leaked through cells, indices, weak edges, or moved to an external store (Ur/Web's SQL, Nix forbids them in the store)? | [§3.7](#37-cyclic-and-shared-data) |
| 12 | Does the prover see memory (Rattle, ATS, F*'s Low\* and Pulse, Dafny's frames), see only ownership so it can ignore the heap (SPARK, Move), or nothing (Lean, Idris 2, Agda)? | [§3.13](#313-proofs-and-erasure), [§6.6](#66-verification-benefits-of-ownership-vs-their-cost) |
| 13 | How do values cross stages and machines: copy, move, hash, or a coarser code identity (the BEAM's module hash, Links' IR ids)? | [§3.6](#36-closures), [§5](#5-cross-cutting-requirements-from-our-other-research) |
| 14 † | What may an earlier stage put into shipped later-stage code, and how are references into the earlier stage's heap rejected (Terra rejects none)? | [§3.22](#322-memory-across-stages-and-deployments), [§7.25](#725-a-collected-generator-producing-gc-free-code) |
| 15 † | How are deploy-stage artifacts named, referenced and collected: hash-named with references found by scanning (Nix) or tracked by the language? | [§3.22](#322-memory-across-stages-and-deployments), [§7.24](#724-deployment-artifacts-as-a-heap) |
| 16 | How do threads share: marking (Lean, Koka), immutability only (Ship), `Send`/`Sync` (Rattle, Rust), structurally derived `Portable`/`Shareable` (Blood), isolation regions (Swift), portability + contention modes (OxCaml), fractional permissions (Pulse), copying every message (P, Elixir), or region effects that keep spawned code to a global region (Flix)? | [§3.10](#310-concurrency-and-data-race-freedom), [§3.20](#320-isolation-as-the-memory-model-per-process-heaps) |
| 17 | Request-scoped regions for Workers and Lambda: placed by the programmer and checked (Blood's `provide { Arena }`), placed by the compiler from types with the request as the outermost region (Ur/Web), or unchecked (Zig)? And which of the four meanings of "region" is meant? | [§3.21](#321-four-meanings-of-region), [§6.7](#67-arenas-and-regions-vs-a-general-heap), [§7.10](#710-manual-allocation-with-arenas-and-regions), [§7.21](#721-per-request-heap-reset-with-long-lived-state-outside-memory) |
| 18 | Is allocation an effect, is there a budget (per function at compile time, per request or process at run time), and is OOM fatal (Bend), a typed error (Zig), or a restart with a bigger heap (Ur/Web)? | [§3.2](#32-who-frees-and-what-the-compiler-inserts), [§3.12](#312-failure-modes) |
| 19 | What ownership protocol crosses the FFI and the TS boundary? | [§3.11](#311-escape-hatches), [§3.14](#314-other-targets-especially-javascript) |
| 20 | Is leak freedom a goal, and if so proved (SPARK), rejected only for linear values (ATS, Move), bounded by a request or process (Ur/Web, Elixir), or explicitly not a safety property (Rust)? | [§6.8](#68-safe-code-can-still-leak), [§7.14](#714-leak-freedom-as-a-proof-obligation) |
| 21 | What happens to a must-consume value on a panic, an aborted handler, or a dropped continuation? | [§6.9](#69-must-consume-values-vs-abnormal-exit) |
| 22 | Is any run-time memory check wanted (Vale's generations, Swift's dynamic exclusivity, Rust's `RefCell`, Julia's `mightalias`), or only where the prover leaves an access open? | [§3.17](#317-run-time-checked-references-generational-references-and-group-borrowing), [§7.7](#77-generational-references) |
| 23 | Does ownership live in the types (checked by the compiler for every program) or in a logic (proved per program, allowing aliasing), and which carries the common case? | [§6.10](#610-ownership-in-the-types-vs-ownership-in-a-logic), [§7.16](#716-separation-logic-as-the-ownership-system), [§7.17](#717-heap-in-the-logic-dynamic-frames) |
| 24 | What owns a resource at run time: a value (linear), a lexical scope (Layers, `bracket`), an owner tree with a memory budget (custodians), or a process whose exit releases it (Elixir)? | [§3.18](#318-hierarchical-resource-and-memory-owners-custodians), [§3.20](#320-isolation-as-the-memory-model-per-process-heaps), [§7.18](#718-hierarchical-resource-owners-with-memory-limits) |
| 25 | Should quantities or uniqueness survive into the backend IR, so the code generator can use them, and how would optimisations preserve them? | [§3.13](#313-proofs-and-erasure), [§7.9](#79-qtt-quantities-on-binders) |

---

## 9. Contradictions and gaps noticed while reducing

**Scope.** An unrelated open-source language, jkindrix/blood, shares Blood's name and uses generational references; it is out of scope here. Generational references are covered through Vale's own page since Batch A ([§3.17](#317-run-time-checked-references-generational-references-and-group-borrowing)); for Anomaly's Blood they appear only on a few library handles.

Each entry below was re-checked against the current text of the file it names on 2026-12-20. Entries that no longer hold are listed under "Resolved since".

### 9.1 Disagreements between documents

| Item | Detail |
| --- | --- |
| memory-concepts §10: OxCaml's unique overwriting "hasn't been implemented yet" | Not a contradiction, but Ship (built on OxCaml-style modes) does drive in-place `filter`/`map`/`reverse` today |
| Bend's `base.bend` calls handles "linear (Type)" | The checker treats `Type` as affine |
| Scala's reference: `consume` "enforce[s] linear access" | Affine by the definitions in concepts.md |
| Wing's 2023 spec shows `Object.freeze` equivalents | Emitted code contains no `Object.freeze` |
| Zig 0.17.1 reference calls `std.testing.allocator` "a global FixedBufferAllocator" | It is a `SafeAllocator`; `DebugAllocator` is deprecated in 0.17 |
| Vale's own sources: the 2023 generational-references post describes random 64-bit generations; the 2021 post a per-slot generation in an allocator that never returns memory | The shipped default backend (`resilient-v3`) uses a 32-bit global counter and plain `malloc`/`free` ([vale §3](../languages/vale/memory.md#3-who-frees-and-when)); this page follows the source code |
| SPARK's own sources: AdaCore's 2024 white paper says SPARK has no dynamic allocation in its safe subset and that "the language design forbids the use of null pointers" | The User's Guide supports allocation and `Unchecked_Deallocation` under ownership, and null dereference is a proof obligation; this page follows the User's Guide |
| Hylo page: Swift's "yielding borrow / yielding mutate" accessors (SE-0474) are "accepted, not shipped as of the last status update" | The Swift page lists a `yielding mutate` accessor (SE-0474) beside SE-0507's `mutate` accessor (Swift 6.4) as ways to yield in place, without stating SE-0474's shipping status; unresolved |
| OxCaml page vs [ship/memory.md](../languages/ship/memory.md#ship-vs-oxcaml-vs-ocaml-5): Ship's note places OxCaml's `shared` "on the uniqueness/contention side" | In OxCaml `shared` is on the contention axis only; Ship's `@ shared` is a different, deeply immutable mode on its locality axis ([oxcaml modes](../languages/oxcaml/modes.md#where-ship-differs-from-oxcaml)) |
| Hylo's papers measure MVS with copy-on-write (Swift, Swiftlet) and propose `@implicitcopy` | Hylo's own library copies eagerly with no count, and `@implicitcopy` appears in no compiler source (Specified); MVS performance evidence therefore does not describe Hylo's implementation |
| Move dialects: Aptos 2.4 `public struct` lets other modules unpack a type | The Resources paper's guarantee "a resource type can only be created or destroyed by procedures inside its declaring module" now holds only for types not marked public ([move §12](../languages/move/memory.md#12-escape-hatches)) |
| Idris 2 page's correction names this page's line "Linear Haskell and Idris 2 already run on GC'd back ends with linearity erased" | That sentence is in [memory-concepts.md §12.8](../memory-concepts.md#128-compiling-to-javascript-or-wasmgc)'s table, not here; this page's nearest statement (§2.3, "Idris 2 … keep their tracing GC") was wrong for RefC and is corrected. The primer's "GC'd back ends" remains imprecise for RefC (RC, linearity still erased) |
| F* overview: F* "combines … verified extraction to C/Rust without a GC" | F*'s memory, runtime and overview "Limitations" pages say Custard, Cherry and KaRaMeL are "tested, not proved", and Low\*'s translation to C is "a paper proof about a model"; the headline sentence is read here as "extraction of verified code". Unresolved wording |
| Agda pages: the overview lists "three kinds of 'doesn't matter'" (irrelevance, `Prop`, `@0`); the memory page's correction to the primer says Agda erases "by four" mechanisms | The fourth is automatic (forcing and erasable-type analysis); this page says "three user-visible mechanisms plus automatic forcing and erasable-type analysis" |
| Idris 2 page calls Chez's collector generational "general knowledge, not from the Idris docs" | Racket's page (from the Chez User's Guide) adds that it is "mostly copying" and marks old generations in place; consistent, more precise |
| Links' own sources name the control-flow-linearity flag two ways: `core/basicsettings.ml` has `track_control_flow_linearity` (`--track-control-flow-linearity`), `CHANGES.md` 0.9.8 says `--control-flow-linearity` | This page follows the source; both agree the check is off by default |
| Flix's 2022 principles paper: the effect system "tracks reads and writes to mutable memory, but it does not distinguish between them", the region itself is the effect (`\ r`), "Destructive Operations are Marked" with `!`, and "only immutable values can be sent over channels" | Since 0.82 (2026-12-17) reads and writes are separate effects and a region is a type of kind `Region`; the 2026 library no longer follows the `!` convention; `Channel.send` places no constraint on what is sent, so a `Global` `Ref` can cross ([flix §11](../languages/flix/memory.md#11-concurrency)). This page follows 0.82 |
| Elixir's efficiency guide: a process is "338 words when spawned"; its binary-handling chapter "has not yet been updated to describe the implementation in Erlang/OTP 27" | The OTP 27 guide's own shell session measures 327 words; the binary chapter's author says "practically speaking, not much has changed". This page uses 327 |
| Terra's 2013/2014 papers describe lazy type checking, and its website says "An escape is evaluated when a Terra function is _compiled_" | Changed in 2016; the Terra page follows the current compiler ([terra metaprogramming §7](../languages/terra/metaprogramming.md#7-when-type-checking-happens-the-papers-are-out-of-date-here)) |
| Ur/Web's ICFP 2015 paper does not say why `page` and `xbody` count as pointer-free for region placement | The code suggests rendered HTML goes to the page buffer, not the heap (unverified on the Ur/Web page); this page's §3.19 quotes the list without explaining it |
**Resolved since** (the named file now agrees with the language page):

- design.md §12 no longer says Rattle makes "leaks impossible": it now reads "leaks are not ruled out".
- runtime.md §1.1 no longer says "Rattle: no GC, no RC": it now notes that `std` ships `Rc`/`Arc`.
- runtime.md §1.1 now describes Unison's memory (GHC's tracing GC in the interpreter and JIT).
- runtime.md §1.1 now lists Scala Native's collectors (Immix, Commix, Boehm, or none).
- runtime.md §1.1 now says Ship's "domain-to-thread mapping [is] undocumented".
- memory-concepts §5.4 now calls Bend 2's binder marks "a related but weaker idea" than QTT.
- memory-concepts §11 prose now says nets are affine, not strictly linear.
- memory-concepts §12.2 Unison row now says affine handlers run without capture "in both the interpreter and the JIT".
- README's language table now lists thirteen languages, Wing included.
- The old Blood entry "`region` has no code use" no longer applies: `region` was renamed, and `provide { std.mem.Arena }` has 15 uses in apps and 142 in toolchain packages.
- design.md open question 21 no longer says Blood's `linear` kind is "used twice": it now describes `linear` as an opt-in kind on an affine default.
- design.md §12's Blood row no longer says "No RC, no GC", "Mechanism unpublished" or "Revisit when Blood publishes": it lists the parameter modes, arenas and the narrow reference counts.
- runtime.md §1.1's Blood row no longer says "zero RC" or "inferred mutable value semantics", and §2.3 no longer says "Mechanism unpublished".
- runtime.md §2.1's Blood snippet is now the real `provide { Arena } { … }` block from std, not the retired `region r { … }` sketch.
- memory-concepts §12.2's Nets row now says "affine: erasers may drop".
- memory-concepts' intro now counts all 42 language folders and links each technique to the folder that covers its language.
- The Batch A pages' corrections to memory-concepts.md have been applied there (each page now titles the section "Corrections applied to other pages"): Rust (Polonius dates and the top-10,000-crates nuance, `async_drop` on nightly, `thread::scope`, wasm-bindgen's `FinalizationRegistry`, stable per-collection allocators); Swift (escaping captures go into counted heap boxes, Wasm on linear memory, `Ref`/`MutableRef` outlive a call, SE-0571); Hylo (`hylo-new` status, tour-only error texts, no CoW in its library, projection captures checked at compile time); Vale (32-bit counter, exit status 14 not a segfault, linearity opt-in, what the 10.84% measures); Koka (0-means-unique counts, `fip` warnings and borrowed function parameters, evidence-passing JS backend, Perceus in the C backend only); OxCaml (`staticity` and `externality` axes, stop-the-world minor GC, overwriting type-checks but is not compiled); ATS (§12.11 now distinguishes full dependent types and names ATS2; erasure covers more than the left of `|`); Move (relevant types ordinary in Move); SPARK (ownership as a proof device since 2020 in §12.10); Effekt (the PLDI 2026 citation is Lexa, not Effekt).
- The corrections aimed at this page are applied here: the 10.84% Vale figure is labelled as Vale-against-itself in [§3.15](#315-performance-evidence-and-how-far-to-trust-it); the Valen row of [§7.7](#77-generational-references) records the plan to add generational references back; [§8.1](#81-what-no-studied-language-does) now names Move for leak freedom and closure serialization; [§3.13](#313-proofs-and-erasure) no longer repeats "not in any shipping" dependently typed language.
- Batch B corrections aimed at this page are applied here: Idris 2's (linearity is erased on every backend, RefC included) in [§2.3](#23-linear-vs-runtime-precisely), which no longer says Idris 2 "keep[s] its tracing GC"; Rocq's refinement of RustBelt (λRust, sequential consistency, then RustBelt Relaxed and the `Arc::get_mut` race) in §3.13's Rust row, which said "model of the type system".
- The Batch C pages' corrections to memory-concepts.md are applied there: Ur/Web (§7.1 now names it as a deployed region-only exception for request-scoped pure code); Elixir (§3.3: generational GC without a write barrier on the BEAM; §12.6: share-nothing isolation as a data-race-freedom row; §3.7: deterministic release by an owning process); Flix (§7: a region in Flix confines mutation and frees nothing); Links (§12.2: the control-flow-linearity fix is opt-in and off by default). With them, `memory-concepts.md` has been corrected from all forty-two folders.
- Batch C corrections aimed at this page are applied here: Links' (the fix is shipped but disabled by default) in [§3.9](#39-effects-continuations-and-async), the Layers paragraph after it, [§6.3](#63-linear-resources-vs-multi-shot-continuations) and the multi-shot row of [§8.1](#81-what-no-studied-language-does), which named "Links fix (research)" as the nearest shipping example. Vale's second correction (Valen plans non-probabilistic generational references *and RC* on top of group borrowing) now appears in both [§3.17](#317-run-time-checked-references-generational-references-and-group-borrowing) and [§7.7](#77-generational-references); its first (the 10.84% figure) was applied with Batch A. Ur/Web's and Elixir's corrections aimed at the primer's conclusions are also reflected here: [§6.7](#67-arenas-and-regions-vs-a-general-heap) no longer reads MLKit's result as covering every region-only runtime.
- The Batch B pages' corrections to memory-concepts.md are applied there: Idris 2 (RefC, `unsafePerformIO` and the world token, §5.4), Agda (unexposed `Quantity1`, implicits not erased by default in §5.4; four erasure mechanisms in §12.11), Rocq (RustBelt on λRust and RustBelt Relaxed, §12.10), F* (Pulse removes the GC without linear types, §12.11), P (MVS without copy-on-write, §8), Haskell (static pointers are binary-specific and top-level since GHC 10.0, §12.9; linear-base off-heap pools, §5.3).

### 9.2 Unverified claims that carry weight

| Claim | Why it matters |
| --- | --- |
| Blood: "no garbage collector" (Claimed; no collector found in std or the runtime IR templates, Verified by absence); nothing was executed, so every Blood rule rests on static inspection of the prebuilt compiler, std source and app code | Blood was the only MVS precedent among the original thirteen; Batch A adds Hylo (compiler pre-release, much of its memory model Specified or in the retired compiler) and Swift (MVS over ARC) |
| Blood: `fn`-value environments are reference counted (Inferred, medium, from `@__blood_cell_alloc` in the IR); cloning a recursive enum retains its cell instead of deep-copying (Inferred, medium); RC cells cannot cycle (Inferred, medium) | Decide whether Blood's "RC only where ownership cannot reach" hybrid ([§7.11](#711-hybrids)) is really leak-free and as cheap as it looks |
| Blood: a struct holding a slice is a borrowed type whose lender is tracked like a `view` (Inferred, medium; the rule was not seen) | Whether views can live in data structures at all |
| Ship: whether `@ unique` in-place rewrites run on the JS backend, and under `forbid [Std.Effect.GC]` | Would be the only precedent for static uniqueness surviving a JS target |
| Ship: whether `Std.Share.share` copies, and where | Decides whether modes give zero-copy cross-thread sharing |
| Vine: closure-copy ordering; `.try` with an open `File` rejected | Rosetta 2 and 4 rest on them |
| Unison: the predicted output of the multi-shot `Scope` sketch | The clearest illustration of the multi-shot hazard |
| Bend: whether a freed node is deliberately reused (LIFO free list only) | Whether Bend has Lean-style reuse |
| Vine 50–100× per-core overhead | An estimate from one example, used in nets discussions |
| Python: mimalloc "written for Koka and Lean's runtimes" | Supports the allocator convergence noted in §3.10; the Koka page confirms Koka links mimalloc but does not confirm the origin claim |
| Hylo: data-race freedom from exclusivity, and structured `spawn` with `let` captures of the spawning frame | Specified only; the old prototype passed raw pointers into spawned closures; Rosetta 5 for Hylo rests on it |
| Hylo: whether returning a `let` parameter is rejected, and its exact message | The "cannot escape" rule is Implemented as an access check, but the message is unverified |
| Vale: the shipped 32-bit generation counter and free-time increment have no overflow or retirement handling | Decides whether the "about 2^-32" figure holds over long runs |
| Swift: SE-0571 (`@once` linear closures) outcome; `UniqueArray`'s exact API; whether non-escaping closure contexts are always stack-allocated | Swift's first linear values; Rosetta 1 and 2 for Swift |
| OxCaml: whether `borrow_` ships in 5.4.0+ox9; how GC scans local stacks | The borrowing story for unique values |
| ATS: whether the checker rejects `$raise` while linear values are live; whether a linear closure may capture and free a linear value | Rosetta 2 and 4 for ATS; the abnormal-exit row of [§6.9](#69-must-consume-values-vs-abnormal-exit) |
| Move: VM call-depth and value-depth limits; whether nodes cache deserialized storage across transactions | Rosetta 5 and the "stack overflow bounded" claim |
| SPARK: whether a leak check is discharged through `finally` on the exceptional path; which release first ships the `SPARK.Pointers` units | Rosetta 4 for SPARK; availability of the aliasing models in [§7.11](#711-hybrids) |
| Effekt: whether a resumption stored in a `ref` it captures leaks on LLVM; which types are unboxed after monomorphization; the ICFP 2025 performance tables (not read) | Effekt's leak row and the performance claim behind [§7.15](#715-continuations-as-reference-counted-stacks) |
| Koka: the multi-shot reading in [§3.9](#39-effects-continuations-and-async) ("reuse is silently disabled" for captured data while a resumption is shared) is the Koka page author's reading of the runtime, not a statement from the papers | It is the basis of the tension row about Koka in [§6.3](#63-linear-resources-vs-multi-shot-continuations) |
| Racket: the cost of segmented-stack capture and reinstatement (from the published Chez design, not measured); whether Racket CS uses `call/1cc` internally; whether places get independent collections | [§3.9](#39-effects-continuations-and-async)'s claim that capture is cheap, and [§7.15](#715-continuations-as-reference-counted-stacks)'s GC'd relative |
| P: when and why the user-facing `move`/`swap` were removed; whether the 2013 queue de-duplication was removed; when a halted machine's object becomes unreachable | [§7.19](#719-isolation-by-eager-deep-copy)'s "users did not want to write it" reading, and P's leak row |
| F*: Cherry's benchmarks are the authors' own ports on one machine; native exceptions in Pulse verify but do not extract; the book trails the system | [§3.15](#315-performance-evidence-and-how-far-to-trust-it)'s nearest same-program comparison; the Pulse rows of [§6.9](#69-must-consume-values-vs-abnormal-exit) and Rosetta 4 |
| Rocq: sections 5–8 of the 2026 verified-GC paper were not read; whether CertiRocq's Wasm backend reuses the C collector; whether persistent arrays are safe under OCaml 5 domains | [§7.20](#720-a-verified-runtime-as-a-stated-hypothesis) |
| Dafny: Dafny→Rust "at most 22% slower" is from a workshop abstract; Linear Dafny's "only slightly more stable" is Mariposa's measurement, not re-run | The Dafny rows of [§3.15](#315-performance-evidence-and-how-far-to-trust-it) and [§6.6](#66-verification-benefits-of-ownership-vs-their-cost) |
| Idris 2: Chez's GC being generational is "general knowledge" on the page; Idris2-rc2's ownership-analysis RefC is from a search summary | Idris 2 rows in §1 and §7.1 |
| Haskell: one linear-arrow error text is "from memory of GHC's format"; pointer tagging and `BlockedIndefinitelyOnMVar` from general knowledge | §3.16 omits that error text for this reason |
| Agda: whether a compiled coinductive `repeat a` is a heap cycle or an unfolding chain; the agda2lambox Rust target's memory strategy | Agda's §3.7 row |
| Ur/Web: why the XML types count as "not leaky"; whether the optimiser keeps a given top-level value as a shared global rather than inlining it; the region scheme has no formal proof | [§3.19](#319-per-request-heaps-with-no-gc-and-no-rc) and Rosetta 5 for Ur/Web |
| Elixir: that a full atom table is fatal to the node (general knowledge on the page); exact ETS-after-delete and closed-file error texts; AtomVM's and Popcorn's memory management | Elixir's §3.12 and §3.14 rows |
| Julia: the release in which immutable structs with pointer fields became storable inline; Bumper.jl and AllocCheck.jl descriptions (general knowledge); Wasm compilers' memory models (announcements only) | §3.1's Julia row; §3.2's "measure allocations" practice |
| Terra: whether `defer`red calls run when a Lua error unwinds through Terra frames; whether Lua callbacks from non-main threads are rejected or merely unsafe; Wasm as a working target | §3.8, §6.9 and Rosetta 4 for Terra |
| Nix: that Snix's `Rc` model leaks cyclic values (no cycle collector found); that snixbolt is Wasm with the same model; absolute peak memory of a NixOS evaluation (none published) | §3.7's Nix row and Rosetta 3 |
| Flix: whether the `Region` object is allocated without `spawn`; whether a `resume` stored in a `Global` ref can outlive its region; whether the JDK closes a leaked writer's descriptor through a `Cleaner` | §3.9's Flix row; Rosetta 4 for Flix |
| Links: the exact error text for a twice-used endpoint (only the test-suite regex was captured) | Rosetta 6 for Links |
| PureScript: the `unsafe-reference` package (not read); the C++ backend's memory strategy | §3.11 and §3.14 rows |
| CUE: `libcue`'s ownership rules (not read) | §3.14's CUE row |

### 9.3 Each page's "Corrections to other pages", consolidated

| Page | Correction (abridged) |
| --- | --- |
| TS + effect | Layer memo entries are reference counted (`observers`); v4 stream chunks are plain arrays and `Stream.fromArray` aliases the caller's array; `Effect.gen` abandons a failed generator, so `finally`/`using` inside it do not run |
| Lean 4 | `markLinear` + `LEAN_ABORT_ON_NONLINEAR` (4.35) adds a run-time check; C is emitted from LCNF since 4.30; user `@&` honoured on ordinary definitions since 4.30; thread-shared objects are never exclusive; *Counting Immutable Beans* now read in full (8-byte header, mimalloc); FPIL's "no cycles" holds only for pure code |
| Rattle | Running out of heap can be ruled out by a `limited_to … all_but runs_out_of_heap` spec; `std` ships `Rc`/`Arc`/`Weak`; heap contracts come from `core`, `alloc`, `heap`, `global`, `std`; loans are first checked with flows merged, then path by path |
| Bend 2 | Since 2.0.39 a hot type counts every node; the heap bank takes a spinlock on the host; handles are affine, not linear; no public HVM5 repository; sharing and borrowing are inferred, unlike types |
| Vine | Speedup formula is 100·log₁₀(Total/Depth) centibels; `hello_world` snapshot is 291 interactions / 704 B; default heap 4 GiB on 64-bit, 1 GiB on 32-bit; host registers file IO and other extrinsics; a last use is a move, not a fork |
| Blood | (Applied on 2026-12-20 to the sibling Blood pages and to design.md and runtime.md.) A prebuilt compiler (Blood 0.0.4) and the std source **are** public (`anomalyco/crypt` release `toolchain-3e3a92ed-6ad85ad3a`); `crypt` and `baku` add to the public repos; "zero RC" holds for `str`/`Vec` only (cells and `Shared<T>` are atomically counted); `region { .. }` is retired for `provide { std.mem.Arena } { .. }`, and `Arena` is a service (Real); `inout` is retired for `mut`, and `view` is a type modifier, not a parameter mode; a `std.Unsafe` capability exists, never granted to `main`; `shareable extern service` marks thread-safe C bindings; the page's own old claims (no `Box`, borrows cannot be returned, closures cannot be stored, `linear` used twice, `defer` on `fail` unknown) are withdrawn |
| Unison | Callback type is `FFI.Func` (rename reverted in 2.0.2); Chez and Racket were one line of work, removed July 2025; affine handlers avoid capture in the interpreter too |
| Ship | "Domain = OS thread" is unverified; `#expect.allocates` counts heap words incl. headers; platforms listed vs archives published; `share` makes "any copy cost" visible |
| Zig | `Io.Evented` is an alias per OS; std has a task API (`io.async`, `Group`, …); `main` gets both `gpa` and `arena`; `DebugAllocator` deprecated in 0.17; the reference is stale on pass-by-value |
| Scala 3 | `consume` is affine; reach capabilities dropped in 3.10.0; whether 3.8.x already uses `any` is unverified |
| Python | CPython does uniqueness-based in-place updates internally; the incremental GC was merged and reverted during 3.13; newer free-threading overhead figures; Polars 2.x; small-int cache −5 to 1024 |
| C# | CS4014 vs retired CS1998; `ref` parameters are return-only by the C# 11 spec; IL verification likely not performed on modern .NET (unverified); POH, regions and DATAS missing from runtime.md |
| Wing | None |
| Rust | Polonius dates (nightly-2026-08-06, not in 1.101); 2–3× worst case found outside the top 10,000 crates; `async_drop` exists on nightly; `thread::scope` as the sound scoped-thread design; wasm-bindgen frees through a `FinalizationRegistry`; per-collection allocators stable in 1.100 |
| Swift | Escaping captured `var`s silently move to counted heap boxes; escaping closures capture `var`s by reference; `Ref`/`MutableRef` and `Span` outlive a call (6.4); SE-0571 brings the first linear values; Wasm SDK on linear memory; Embedded Swift has existentials |
| Hylo | `hylo-new` v0.0.11 (2026-12-15) is current and the old compiler is `hylo-old`; the primer's error texts are the tour's, not a compiler's; "ASAP destruction" is Mojo's term; Hylo's `Array` has no CoW and no count; captures are projections checked at compile time; no reference types at all |
| Vale | Shipped default: 32-bit global counter, exit 14 (segfault only with `--fast_crash`); linearity opt-in, linear style an optimisation; the 10.84% figure compares Vale modes; Valen plans generational references and RC on top of group borrowing |
| Koka | Unique objects have count 0 (`rc <= 0` test); `fip` takes borrowed function parameters and fails with warnings; the JS backend uses evidence passing, not CPS; Perceus confirmed C-only from the call graph; resuming a finalized resumption is fatal |
| OxCaml | `staticity` and kind-only `externality` axes; `Multicore.spawn` not found (docs show `Parallel.fork_join2`); overwriting type-checks and fails in `Translcore`; minor GCs stop every domain; Ship's page: `borrow_` exists, `shared` is contention-only, interfaces need modes |
| ATS | A shipping DML-style dependently typed language runs linear code with no GC; the library implements complex linear structures with casts and non-linear values need an optional Boehm GC; erasure covers static arguments, `prval`, `prfun`, `fold@` |
| Move | This page's §8.1: Move is the closest to a leak-freedom guarantee, and Aptos function values are a production example of closure serialization with checked linear captures; perspectives/overview.md: evidence for durable data across type changes; relevant types are ordinary in Move |
| SPARK | Storage pools and controlled types are Ada features SPARK excludes; two distinct 2018/2020 papers; AdaCore's 2024 white paper contradicts the User's Guide on allocation and null; stack pointers are allowed since the guidance was written; the proof model has no addresses; SPARK belongs in the primer's §12.10 |
| Effekt | The primer's PLDI 2026 citation is Lexa, not Effekt; Effekt's JS runtime restores state under multi-shot with snapshottable arenas |
| Idris 2 | The primer omits RefC (RC, eager drops, run-time reuse since v0.8.0, no tracing GC); `unsafePerformIO` manufactures a fresh world, so `%World` linearity is library-level; this page's "Linear Haskell and Idris 2 … linearity erased" holds for every Idris backend, including RefC |
| Agda | The primer's "`@0` erasure without linearity" should add the unexposed `Quantity1` and that implicits are not erased by default; Agda erases by four mechanisms (`@0`, irrelevance, `Prop`, forcing/erasable types), not one |
| Rocq | RustBelt proves λRust (a core calculus) under sequential consistency; RustBelt Relaxed found `Arc::get_mut`'s race; concepts.md: Rocq's impredicative `Prop` is safe because of the elimination restriction, not definitional proof irrelevance (only `SProp` has it) |
| F* | Rattle's overview omits F*'s three tiers and calls Low\* prior art whose claim reaches C (it is a paper proof about a model, with KaRaMeL trusted, and superseded by Pulse); F* specs are not "twins" of code (perspectives/type-systems.md); the primer's §12.11 should name Pulse as a GC-free dependently typed tier without linear types; F# extraction still exists (csharp memory) |
| Dafny | Rattle's overview "GC (Dafny)" holds for five of seven targets (Rust and C++ use RC and leak cycles; `--raw-pointers` never frees); Z3 is the only usable solver, not just the default |
| Cedar, TLA+/Quint | None for the primer; TLA+ adds a gap for design.md §3: an explicit-state `Checked` verdict over fingerprints is probabilistic, and its bound should include the collision estimate |
| P | The primer's MVS section ("Implementations avoid real copies with copy-on-write and by passing in place") is not true of P, which clones eagerly |
| Haskell | Static pointers are valid only between processes of the same binary, and since GHC 10.0 `static e` needs top-level free variables; linear-base uses linearity to manage memory outside the GC heap |
| Racket | The Chez collector is not purely copying: objects in the oldest generations can be marked in place (`in-place-minimum-generation`) |
| Ur/Web | The primer's MLKit conclusion ("pure inference is not enough on its own") has a deployed exception for request-scoped pure code with an external store; design.md §12 omits "per-request arena + persistent state outside the heap" |
| Links | The primer's §12.2 and this page: the POPL 2024 fix ships behind a flag that is off by default, and the annotation-free variant is not implemented |
| PureScript | The TS memory page's "identity is JS identity" for PureScript holds only through the FFI or `unsafe-reference` |
| Elixir | The primer's write barrier is not unavoidable in generational GC (the BEAM has none, because terms are immutable); share-nothing isolation is missing from its data-race table; release can be deterministic per process under a tracing GC |
| Julia | Terra's staging comparison: values do reach Julia's generator when lifted into types (`Val{3}`, `NTuple{N}`); its `esc` hygiene opt-in is confirmed |
| Terra, Nix, CUE | None aimed elsewhere; Terra notes three out-of-date statements in its own sources |
| Flix | The primer's definition of "region" (freed as a unit) does not cover Flix's; pages quoting Flix's pre-0.82 effect syntax are out of date |
| Vale (second correction, applied with Batch C) | Valen plans non-probabilistic generational references and RC back on top of group borrowing |

Eleven of the original thirteen pages (all but Blood and Wing) title this section "Corrections applied to other pages": their corrections have been applied to the sibling pages, which is why most of the earlier §9.1 entries moved under "Resolved since". Wing has none to apply. Blood's corrections have now been applied too: to its sibling pages (overview, runtime, type-system, effects), and to the Blood statements in design.md and runtime.md, so the Blood rows of §9.1 moved under "Resolved since". All ten Batch A pages also title the section "Corrections applied to other pages"; their corrections to memory-concepts.md are applied there, and those aimed at this page are applied here (both recorded under "Resolved since"). Two remain outside this page and the primer: the OxCaml page's corrections to [ship/memory.md](../languages/ship/memory.md) (listed in §9.1) and the Move page's to [perspectives/overview.md](./overview.md), left to that perspective's pass. All ten Batch B pages also title the section "Corrections applied to other pages". Their corrections to the primer are applied there (recorded under "Resolved since"); Racket's refinement about in-place marking has no target there, since the primer makes no claim about Chez's collector; the two aimed at this page (Idris 2's, and the RustBelt precision from Rocq's) are applied here. Outside this page and the primer remain: F*'s corrections to the Rattle pages, [perspectives/type-systems.md](./type-systems.md) and the C# memory page, Dafny's to the Rattle overview, Rocq's to [concepts.md](../concepts.md), and TLA+'s gap for [design.md §3](../design.md#3-principles). All nine Batch C pages also title the section "Corrections applied to other pages". Their corrections to the primer, to design.md §12 (Ur/Web's per-request option) and to sibling pages (PureScript's to the TS memory page, Julia's to Terra's staging comparison) are applied there; the ones aimed at this page (Links', and Vale's second, which earlier batches had applied only to §7.7) are applied here. With Batch C every one of the forty-two folders' corrections aimed at this page or the primer has been applied.

---

## 10. Sources

Language memory pages (all read in full for this reduction; Batch A pages also read with their overviews and the extra pages [oxcaml/modes.md](../languages/oxcaml/modes.md), [vale/successor.md](../languages/vale/successor.md), [move/storage.md](../languages/move/storage.md) and [spark/levels.md](../languages/spark/levels.md)): [TypeScript + effect](../languages/typescript-effect/memory.md), [Lean 4](../languages/lean4/memory.md), [Rattle](../languages/rattle/memory.md), [Bend 2](../languages/bend2/memory.md), [Vine](../languages/vine/memory.md), [Blood](../languages/blood/memory.md) (Anomaly's language only; the 2026-12-20 rewrite built on the public Blood 0.0.4 toolchain, the std source and ~1,439 public `.blood` files), [Unison](../languages/unison/memory.md), [Ship](../languages/ship/memory.md), [Zig](../languages/zig/memory.md), [Scala 3](../languages/scala3/memory.md), [Python](../languages/python/memory.md), [C# / F#](../languages/csharp/memory.md), [Wing](../languages/wing/memory.md); Batch A: [Rust](../languages/rust/memory.md), [Swift](../languages/swift/memory.md), [Hylo](../languages/hylo/memory.md), [Vale](../languages/vale/memory.md), [Koka](../languages/koka/memory.md), [OxCaml](../languages/oxcaml/memory.md), [ATS](../languages/ats/memory.md), [Move](../languages/move/memory.md), [SPARK](../languages/spark/memory.md), [Effekt](../languages/effekt/memory.md); Batch B (memory pages and overviews read in full, and the extra pages [tla/practice.md](../languages/tla/practice.md), [haskell/liquid-haskell.md](../languages/haskell/liquid-haskell.md), [racket/rhombus.md](../languages/racket/rhombus.md) and [cedar/policies-as-types.md](../languages/cedar/policies-as-types.md) searched for memory material, of which only the MongoDB state-count figure was used): [Idris 2](../languages/idris2/memory.md), [Agda](../languages/agda/memory.md), [Rocq](../languages/rocq/memory.md), [F*](../languages/fstar/memory.md), [Dafny](../languages/dafny/memory.md), [Cedar](../languages/cedar/memory.md), [TLA+/Quint](../languages/tla/memory.md), [P](../languages/p/memory.md), [Haskell](../languages/haskell/memory.md), [Racket](../languages/racket/memory.md); Batch C (memory pages read in full, with the extra pages [nix/store.md](../languages/nix/store.md), [julia/arrays-and-dataframes.md](../languages/julia/arrays-and-dataframes.md) and [links/tiers.md](../languages/links/tiers.md) read in full, and [terra/staging-compared.md](../languages/terra/staging-compared.md), [terra/metaprogramming.md §12](../languages/terra/metaprogramming.md#12-cross-stage-values-that-do-not-travel), [elixir/runtime.md §5](../languages/elixir/runtime.md#5-distribution-and-what-a-serialized-closure-is), [urweb/typed-web.md](../languages/urweb/typed-web.md), [nix/modules.md](../languages/nix/modules.md), [flix/datalog.md](../languages/flix/datalog.md) and [cue/contrast.md](../languages/cue/contrast.md) searched for memory material; the overview pages were being rewritten as short tours while this pass ran, so evidence comes from the memory and research pages): [Ur/Web](../languages/urweb/memory.md), [Links](../languages/links/memory.md), [PureScript](../languages/purescript/memory.md), [Elixir](../languages/elixir/memory.md), [Julia](../languages/julia/memory.md), [Terra](../languages/terra/memory.md), [Nix](../languages/nix/memory.md), [CUE](../languages/cue/memory.md), [Flix](../languages/flix/memory.md).

Primer: [memory-concepts.md](../memory-concepts.md) (Perceus, FP², uniqueness vs linearity, QTT, Granule, ATS, Austral, Rust, regions, MVS, Mojo, Vale, OxCaml, second-order consequences, decision map). Since Batch A, its Rust, Koka, Swift, Hylo, Vale, OxCaml and ATS material is superseded by those languages' own pages wherever they disagree; it remains the only source here for Clean, Granule, Austral, Cyclone, Mojo, Pony/Verona and slot maps. Since Batch B its Idris 2 (QTT) and Linear Haskell material is superseded the same way by those languages' pages. Since Batch C it has been corrected from all forty-two folders, including the Ur/Web exception to its MLKit conclusion, the BEAM's barrier-free generational GC, share-nothing isolation, Flix's meaning of "region" and the opt-in status of Links' control-flow linearity.

Design documents: [README](../README.md), [concepts.md](../concepts.md), [design.md](../design.md) (§1, §5.1, §7, §8, §11.4, §11.5, §12, §14, open questions 1, 11, 21, 22), [AGENTS.md](../../../AGENTS.md) (reconciler doctrine, read through the Nix store page's comparison), and the earlier perspectives [runtime.md](./runtime.md) (§2 superseded here) and [type-systems.md](./type-systems.md) (format).

Primary sources are cited on each language page and in the primer; none were re-fetched for this reduction.
