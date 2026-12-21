# SPARK (and Ada): runtime, compilation, targets, interop

SPARK has no runtime of its own: a SPARK program is an Ada program compiled by GNAT, the Ada front end of GCC, or by GNAT-LLVM, the same front end on LLVM. Evaluation is strict and imperative. The run-time library comes in profiles from "light" (no tasking, no exception propagation, a trivial allocator) to the full Ada runtime, and SPARK programs are routinely built against the smallest ones for bare-metal targets. Proof of absence of run-time errors lets the program be compiled with checks removed (`-gnatp`). There is no garbage collector, no closure representation, no serialization in SPARK (Ada streams are excluded), no JavaScript target and no maintained WebAssembly target. Interop with C is first-class through `Import`/`Export` with `Convention => C`, with contracts on the imported subprograms acting as assumptions.

Back to [overview](overview.md). The memory model is on [memory](memory.md).

**(real)** marks code or text copied from the SPARK User's Guide (UG), SPARK Reference Manual (SPARK RM) or test suite in `AdaCore/spark2014`; **(sketch)** marks code written for this page.

---

## 1. Compilation pipeline

```text
                         ┌──────────────── gnatprove ────────────────┐
Ada/SPARK source ─ GNAT front end ─┬─ gnat2why: flow analysis, WhyML ─ Why3 ─ SMT
                                   │
                                   ├─ GCC back end (GIGI → GENERIC → GIMPLE → RTL) ─ object code
                                   └─ GNAT-LLVM (front-end tree → LLVM IR) ─ object code / bitcode
```

**(sketch, assembled from the SPARK repository's `AGENTS.md` and the GNAT-LLVM README)**

The front end is shared: GNATprove and the compiler see the same expanded tree, which is why the SPARK RM can define the dynamic semantics of SPARK in one sentence: "The dynamic semantics of SPARK and of Ada are the same, assuming appropriate Ada support for those SPARK-defined constructs." Contracts compile to run-time checks under `-gnata` or `pragma Assertion_Policy (Check)`; ghost code with an `Ignore` policy is removed before code generation.

| Back end | Status (2026-12) | Notes |
| --- | --- | --- |
| GCC | The production compiler: GNAT FSF (GCC 16.1 on Alire) and GNAT Pro | Many native and cross targets (x86-64, AArch64, ARM bare metal, RISC-V, PowerPC, ...) |
| GNAT-LLVM | Open source on GitHub, actively maintained, requires LLVM/Clang 21.1.x; the README invites users to "experiment" and calls it "additional, not replacement, GNAT ports" | GNAT Pro 26 ships an LLVM-based compiler (per AdaCore's GNAT Pro 26 release notes summary) |
| CCG (C code generator) | Part of the GNAT-LLVM line, commercial; "able to translate most of Ada into C" per an Ada Forum post | For targets with only a C compiler |
| WebAssembly | No official runtime; community AdaWebPack on old GNAT-LLVM; an open issue asks for WASI | Not a viable target today |
| JavaScript | None | — |

## 2. Run-time profiles

AdaCore renamed its bare-metal runtimes in GNAT Pro 22: `zfp`/`minimal`/`cert` became **light**, `ravenscar-sfp`/`ravenscar-cert` became **light-tasking**; the fuller Ravenscar runtime is **embedded**; the host runtime is **standard** (GNAT Pro 22 release notes; GNAT cross-platform supplement).

| Profile | Tasking | Exception propagation | Heap | Typical SPARK use |
| --- | --- | --- | --- | --- |
| light | None | None (last-chance handler) | Simple allocator; deallocation may be a no-op | Proved bare-metal code at silver: no exceptions are raised, so none need propagating |
| light-tasking | Ravenscar/Jorvik | None | Simple | Concurrent SPARK on microcontrollers |
| embedded | Ravenscar/Jorvik | Yes | Full allocator | Larger embedded systems |
| standard | Full Ada tasking | Yes | Full | Host applications; SPARK subset still applies |

SPARK's "light" story connects to proof: Yannick Moy's FOSDEM 2022 talk "Proving the Correctness of GNAT Light Runtime Library" reports proving part of the light runtime in SPARK (a search summary gives about 40 of roughly 180 units; the slides were not read). SPARKlib's unbounded formal containers need finalization, so their ghost models "cannot be enabled in the light runtime" (SPARK 26 release notes).

### The secondary stack

GNAT returns values whose size is unknown to the caller (an unconstrained `String`, an array whose bounds depend on the input) on a **secondary stack**: a per-task, last-in-first-out region the callee allocates into and the caller releases at scope exit. No heap and no GC are involved, but it is a second stack whose size must be configured. GNATprove does not analyse stack usage; the UG recommends GNATstack for the primary stack and `pragma Restrictions (No_Secondary_Stack)` "if protection against exhaustion of the secondary stack is desired", because "GNATstack doesn't analyze the secondary stack" (UG "Dealing with Storage_Error"). Details on [memory](memory.md#2-where-values-live).

## 3. Evaluation strategy

Strict, call-by-value for scalars; for composites, Ada leaves by-copy vs by-reference unspecified except for some type classes (tagged, limited, `aliased` parameters are by reference; elementary types by copy). SPARK's anti-aliasing rules make the choice unobservable, which the UG lists as a portability benefit: "the behavior of SPARK programs does not depend on the parameter passing mechanism (by copy or by reference)". Side-effect-free expressions make the unspecified evaluation order of sub-expressions unobservable too.

Elaboration (running package initialisation code before `main`) is ordered by the binder; SPARK adds `Initializes` and `Initial_Condition` contracts and requires tasks to start only after elaboration (`Partition_Elaboration_Policy (Sequential)`).

## 4. FFI and interop

C interop is through `Import`/`Export` and `Convention => C`. GNATprove cannot see the body, so the contract written on the Ada declaration is what it assumes; `Global` and `Always_Terminates` are compulsory in practice ("otherwise GNATprove assumes `null` data dependencies"). **(real, `ug__gen_imported_global/gen_imported_global.ads`)**

```ada
package Gen_Imported_Global with
  SPARK_Mode,
  Abstract_State => (State with External =>
                        (Async_Writers,
                         Async_Readers => False,
                         Effective_Reads => False,
                         Effective_Writes => False))
is
   procedure Set_Global with
     Import,
     Convention => C,
     Global => (Output => State),
     Always_Terminates;
```

Functional contracts on imported subprograms are assumed by proof and, with `-gnata`, checked at run time on every call: the C function's postcondition is tested whenever the program runs. This is the operational form of [design.md §9](../../design.md#9-proofs-and-verdicts)'s "`extern` contracts assumed and property-tested".

C strings come in two flavours in SPARKlib: `Interfaces.C.Strings` with a coarse `C_Memory` abstract state, and `SPARK.C.Strings`, where `chars_ptr` follows the ownership policy so allocation and freeing can be proved (UG "SPARK Libraries").

C++ interop goes through C. Rust interop goes through C (no SPARK-specific bridge was found).

## 5. Serialization of values and closures

Ada has stream attributes (`T'Write`, `T'Read`, `T'Output`, `T'Input`) and `Ada.Streams`; "Stream types and operations are not in SPARK" (SPARK RM 13.13). Binary formats are handled with representation clauses (exact bit layout of records) or generated parsers: RecordFlux takes a message specification and generates SPARK parsers and serializers whose proof AdaCore's RecordFlux User's Guide (2026-09) describes as reaching "gold" automatically for a valid specification (earlier material said silver).

There are no closures to serialise: Ada's subprogram values are access-to-subprogram pointers, in SPARK without captured state ([metaprogramming](metaprogramming.md#higher-order-code)).

## 6. Certification

GNAT Pro has variants for certified development (DO-178C and others). For SPARK itself the UG says: "To date, the use of SPARK has been qualified in an EN 50128 context. Qualification plans for DO-178 have been developed by AdaCore." The "Removal of Ghost Code" section exists for certification: all object code must trace to requirements, so ignored ghost code must provably not reach the binary (`nm ... | grep ___ghost_` must print nothing).

## Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| Proof of AoRTE lets the program be compiled with `-gnatp`, "which results in very efficient code comparable to what can be achieved in C or assembly" | UG, silver level | Vendor documentation; no benchmark cited |
| NVIDIA engineers compared SPARK modules with C equivalents and found the generated assembly "almost identical" | DevClass, 2022-11-08, reporting an AdaCore event | Secondary report of a vendor-hosted talk; DevClass notes AdaCore is SPARK's sponsor |
| SPARKNaCl (a SPARK rewrite of TweetNaCl, proved free of run-time errors) signs in 25.69 M cycles at `-O3` on a 32-bit RISC-V E31 core; tuning took a Sign at `-O2` "from 93.86 down to 27.43 million cycles, an improvement of about 3.4 times" without breaking the proof; "well ahead of the best results that we've seen for TweetNaCl" | Chapman, AdaCore blog, 2021-02-18 | Author's own measurements on one board; TweetNaCl numbers are in an earlier post, not re-read |
| Tokeneer: no performance figures | Woodcock et al. 2009 | — |

No independent benchmark comparing SPARK/Ada with Rust or C++ on the same workloads was found.

## Memory

Values live on the stack by default, including dynamically sized arrays and unconstrained results (on the secondary stack); the heap is used only through access types, which SPARK subjects to ownership with proved absence of leaks; there is no GC and no reference counting except in the SPARKlib `Auto_Reclaimed` pointer units. See [memory](memory.md).

## What to take (options)

- **One front end for compiler and prover**, so the verified tree is the compiled tree. Cost: the prover inherits every front-end expansion and must model it.
- **Small, proof-friendly runtime profiles** where the proof removes the need for features (no exception propagation once AoRTE is proved). A native target without a GC could start from "light".
- **Contracts on foreign functions that are both proof assumptions and run-time checks.**
- **Proof-justified check removal** as an explicit, separate build mode, with the assumptions it depends on stated.

## What to leave (options)

- A second stack for unconstrained results as an implementation trick the programmer must size; a functional language with unique ownership can return such values in the caller's region or heap.
- Dependence on a commercial vendor for the LLVM and C back ends; the open-source GNAT-LLVM is positioned as experimental.

## Questions it raises

- SPARK's "light" runtime has no exception propagation because proof makes it unnecessary. Could the target's native runtime similarly drop panic/unwind machinery for modules whose totality is proved?
- What is the target's equivalent of the `___ghost_` symbol check: a build artifact that proves erased proof terms and ghost data are absent from the shipped binary and JS bundle?

## Sources

All read 2026-12-20.

- SPARK repository (`AdaCore/spark2014`, commit `a9c89d7`): `AGENTS.md`; UG `docs/ug/en/usage_scenarios.rst` (portability, "Dealing with Storage_Error"), `source/silver_level.rst`, `source/specification_features.rst` ("Removal of Ghost Code"), `source/how_to_write_subprogram_contracts.rst` ("Writing Contracts on Imported Subprograms"), `source/spark_libraries.rst` (C strings interfaces); SPARK RM `docs/lrm/source/introduction.rst` (dynamic semantics), `representation-issues.rst` (streams), `the-standard-library.rst` (A.12); test `ug__gen_imported_global`.
- GNAT-LLVM README: https://github.com/AdaCore/gnat-llvm (LLVM 21.1.x, "experiment", "additional, not replacement").
- Web search summaries (sources named, not all opened): GNAT Pro 22 release notes on runtime renaming https://docs.adacore.com/live/wave/gnat-release-notes/html/gnat_release_note/release_notes_22.html; GNAT cross-platform supplement on runtimes https://docs.adacore.com/gnat_ugx-docs/html/gnat_ugx/gnat_ugx/gnat_runtimes.html; Ada Forum threads on GNAT-LLVM/LLVM 21 and WASM https://forum.ada-lang.io/t/gnat-llvm-in-alire-and-improved-wasm-support/4269; AdaWebPack https://github.com/godunko/adawebpack; AdaCore release notes 26 https://docs.adacore.com/live/wave/release-notes-26/html/release_notes_26/index.html.
- SPARK 26 release notes (SPARKlib logic level and light runtime): https://docs.adacore.com/live/wave/spark2014-release-notes/html/spark2014_release_note/release_notes_26.html
- Chapman, "Doubling the Performance of SPARKNaCl (again...)", AdaCore blog, 2021-02-18: https://www.adacore.com/blog/doubling-the-performance-of-sparknacl-again
- DevClass, "SPARK as good as Rust for safer coding? AdaCore cites Nvidia case study", 2022-11-08: https://www.devclass.com/development/2022/11/08/spark-as-good-as-rust-for-safer-coding-adacore-cites-nvidia-case-study/1628634 (via search summary; not opened).
- RecordFlux User's Guide (2026-09-28): https://docs.adacore.com/live/wave/recordflux/pdf/recordflux_ug/user_guide.pdf (via search summary; not opened).
- Moy, "Proving the Correctness of GNAT Light Runtime Library", FOSDEM 2022 (slides link from search; not opened).
