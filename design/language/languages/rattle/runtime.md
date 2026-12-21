# Rattle: runtime

The compiler pipeline from source to bytes, the proved backend, what "checked down to x86" means, the x86/Linux model, and performance. Back to [overview](overview.md). MIR as an AnTT datatype is on [metaprogramming](metaprogramming.md#9-mir-is-an-antt-data-type); the proof machinery and TCB on [verification](verification.md); incremental queries on [tooling](tooling.md#3-incremental-queries). Code is quoted from `anthropics/rattle` at commit `3237c14`.

---

## 1. The pipeline, in the compiler's source

The compiler is about 1.35M lines of Rattle (backend ~490k, proving ~220k, resolve ~61k, elaborate ~40k, borrowck ~31k, our count). Every crate has contracts and a theorem. Most are proved memory-safe and panic-free, and the backend is proved functionally correct.

```
source ─syntax─▶ AST ─resolve/typeck/traits─▶ ─elaborate─▶ typed body ─lower─▶ MIR
  (grammar-proved)       (trusted, tested)       (trusted)    (proved = Lowering.antt)
                                                                    │
        borrowck (untrusted) ─▶ derivation (untrusted) ─▶ proof-terms: goals + proof
                                                                    │
            AnTT checks crate theorem ◀── statements (how a clause is read: trusted)
                                                                    │
       prover/verdict links theorems ─▶ backend: quick | O3 | baseline ─▶ build compares ─▶ bytes
```

The proving stages (borrowck → derivation → proof-terms → statements → verdict) are on [verification](verification.md#proving-untrusted-generators-a-proved-checker).

### Front end: check, elaborate, lower

Items go through the passes in batches, "a stage at a time", because "all the passes have more code than a processor's caches hold" (`driver/src/passes/stages.rt`). Per item it checks the header and bounds, then type-checks and elaborates the body. Derives take a separate path:

```rattle
let progress = match left {
    Left::Elaborate(solved, member) => with_bodies(solved.elaborate(scratch, tested, Some(member), reads)),
    Left::Derive(known) => with_bodies(derive(known.scope(), scratch, known.item().id())),
    Left::Nothing(outcome) => outcome,
};
```

The **typed body** is MIR's structured control flow plus source types. "A body means the MIR that it lowers to", statement by statement in `body/specs/Lowering.antt`, and `lower` is proved to produce exactly that MIR. Elaboration writes every drop and drop flag. It is trusted, and the `known` crate retests its output once.

### MIR semantics

MIR has wasm-style structured control (blocks, loops, exits by depth) and is defined in AnTT ([metaprogramming](metaprogramming.md#9-mir-is-an-antt-data-type) has the datatype). Its semantics are trusted. "A function means a tree" of choices, operations and calls (after interaction trees and choice trees). Memory is bytes with per-byte provenance, and "MIR has no aliasing rules". Generics take witness arguments, so a generic function is one tree for all types. The prover quotes each crate's MIR into AnTT, so theorems talk about the exact MIR the backend compiles.

### Backend: search, then a proved check

Three code generators share "one ABI, one linker and one theorem, so their code can be mixed" (`compiler/backend/README.md`):

| Preset | Pipeline | Proved |
| --- | --- | --- |
| dev | `quick-specialize` → `codegen/quick` (registers, one walk) | "All seven steps are proved" |
| O3 | `passes/optimize` (summarize, plan, rewrite in waves) → Mid → Low → bytes | Lowering and emission meet at a `Boundary`; "Any refinement may go between them" |
| fallback | `codegen/baseline` (every value in the frame) | `IsCompiled` |

"Searches aren't trusted. Most passes search, and then a proved check accepts or refuses what they found." Register allocation is an untrusted search checked by `check_alloc`, after Rideau–Leroy. "Fuel and policy aren't trusted. Changing nothing meets every contract." The last build step recomputes the MIR the executable must be the code of, "so hints, plans and object files needn't be trusted" (`backend/build/README.md`). The general pattern is on [verification](verification.md#9-untrusted-search-proved-check).

The step that writes the executable states the theorem as a Rattle contract (`rattle/compiler/cli/rattle/src/proved.rt`):

```rattle
#[never_panics]
#[unconfined]
fn executable<level l>(arguments: &Arguments<'_>, verdict: &Verdict, sizes: RuntimeConfig, pool: &Pool)
    -> Result<Rope, String>
where
    l >= 1,
    logic l
    ensures alone {
        let it = verdict.now in
        let config = record sizes { uses_avx512 = it.uses_avx512 } in
        IfOk result (IsBuiltFrom it.limits config (map code_of it.crates) it.main)
    }
```

`IsBuiltFrom` (`compiler/backend/codegen/specs/Program.antt`) bundles both halves of the end-to-end claim:

```antt
pub record IsBuiltFrom (limits : CompilationConfig) (config : RuntimeConfig)
    (crates : List CrateCode) (main : ℕ) (bytes : List ℕ) : Type 1 where
  -- What is proved of the MIR holds of the executable.
  pub meets : (claim : Inputs → Claim {0, 0})
      → IsVerified x86_64 limits linux_calls linux_loader crates main claim
      → MeetsClaim config (program_of limits crates) main claim (file_of bytes)
  -- If the MIR never faults, the executable does only what it allows.
  pub is_compiled :
      Closed.IsClosed (program_of limits crates)
      → IsCompiledFrom config (program_of limits crates) main (file_of bytes)
```

The runtime's tables for generics are written in a small word language and compiled to x86 rather than in Rattle, because "hiding them would take a second theorem about the whole machine with threads" (`abi/tables/README.md`). Only verdict builds carry the theorem. `--unproved`, `rattle object`/`link` and crate-at-a-time builds are trusted (`build/objects/README.md`).

---

## 2. Memory allocation and concurrency

There is no GC and no RC in the language; `std` does ship `Rc`, `Arc` and `Weak` with Rust's API, proved safe as `unsafe impl Owns` types ([memory](memory.md#8-cyclic-and-shared-data)). The allocator follows mimalloc and is itself proved. `core`'s `Allocator` lends each block and "issues one right to free it" (after StarMalloc). `std`'s `Global` is total and never aborts by itself; only non-`try_` callers abort. Ownership and borrows are on [type-system](type-system.md#2-ownership-and-borrows).

Concurrency is simplified on purpose. MIR has no `Relaxed` atomics: every atomic is an acquire or a release, the only fence is `SeqCst`, and "No theorem says that `SeqCst` accesses are sequentially consistent" (`rattle/logic/README.md`). Joining a thread counts as taking a lock. `std` has no `Command`, because "the logic doesn't allow its calls"; there is also no `mmap` or `io_uring`, and thread-local destructors are best effort.

Generic layouts are computed at run time, so a type that is too large or nests too deeply can abort at run time "even in a verified program" ([metaprogramming](metaprogramming.md#6-generics-compiled-once-with-run-time-type-information)).

---

## 3. Inline assembly is proved too

An `asm fn` carries machine code as an AnTT term, plus a Rattle reference body. Both meet one contract that allows only one answer (`rattle/logic/assembly/README.md`):

```rattle
#[total]
asm fn add_scaled(to: &mut [u32], from: &[u32], scale: u32)
    requires { length to.old ≡ length from.now }
    ensures { specs.IsScaledSum to.old from.now scale to.new }
    for "x86-64-v3" { specs.in_avx2 }
{
    // The reference, in Rattle.
}
```

The verified zlib's AVX-512 inner loops are written this way. An unproved build runs the reference body.

---

## 4. "Checked down to x86": what exactly is proved

```
 .rt source ──front end──▶ MIR ──backend (proved)──▶ ELF bytes ──Linux model──▶ process behaviour
            TRUSTED          │    IsBuiltFrom ⇒ IsCompiledFrom          TESTED, not proved
                             └── contracts proved here (MIR has formal semantics)
```

### The theorem

`IsCompiledFrom` (`rattle/compiler/backend/refinement/README.md`): "Every fair run of the executable corresponds to a fair run of its MIR, unless the process is killed. Each thread makes the same system calls (apart from the runtime's own for memory, threads, and waiting), requests and replies come in the same order, and both runs end the same way."

This is a **compiler-correctness proof of the backend's source** (CompCert / Concurrent CompCert style simulations, over the x86 model's interleaved processors with per-processor store buffers), not per-build translation validation. What the model's own theorems say about x86-TSO is narrower than "the backend is proved under x86-TSO"; see [On TSO](#on-tso) below. Each build calls a proved function whose contract is `IsBuiltFrom`. Inside, most optimizer passes and register allocation use a propose-and-check structure: "a search proposes new code, and a check runs old and new" (`codegen/quick/README.md`). The checker is proved, so this is verified validation inside a verified compiler (§1).

| Backend | Proof |
| --- | --- |
| Baseline, quick, O3 (Mid and Low IRs, register allocation, emission) | `compile` ensures `IsCompiled` per function; halves compose to `IsBuiltFrom` |
| Bootstrap backend in AnTT (`rattle/bootstrap/backend`) | Same theorem, checked by plain AnTT |
| `asm fn` | Code proved against the reference's contract on the x86 model |

What it does **not** say:

- "An executable that overflows at once meets `IsBuiltFrom`, so a backend that only makes those would have this proof too." Stack overflow is allowed at any call, and only running the program shows progress. "A program that overflows its stack immediately satisfies any contract", and there is no way to state stack requirements.
- Nothing about time, memory use, side channels, or what files end up containing ("a contract about IO describes a program's system calls rather than what ends up on disk"). No liveness or constant-time properties.
- Nothing for programs with foreign code. Their foreign contracts become axioms, "no theorem covers the resulting executable", and the verdict covers only MIR. A program that foreign code calls into needs `proved = False`.
- "That it writes anything is tested, and not proved."

### What the user-facing claim looks like

The verified expression compiler's theorem is one contract (`rattle/examples/exprc/README.md`):

```rattle
pub fn compile(expr: Expr) -> Vec<u8>
    ensures { Prints result (twin.interpret expr) }
{
    link(&evaluate(expr))
}
```

```antt
pub record Ready (host : Host) (launch : Launch) : Type 0 where
  pub settings_valid : Settings.valid host.settings ≡ true
  pub launch_valid : Launch-valid launch ≡ true
  pub may_write : Passes launch.seccomp Sysno.write
  pub may_exit : Passes launch.seccomp Sysno.exit_group
  pub output_open : 1 ∈ launch.descriptors

abbrev pub Prints : (executable text : List Nat) → Type 0
Prints executable text =
    (host : Host) (launch : Launch)
    → Ready host launch
    → Correct x86Isa host Allocator.any Scope-alone writes_succeed (file executable) launch
        λ _ trace status. Wrote text trace × (status ≡ exited 0)
```

Below it, each code emitter has a Hoare triple over runs of the model, and `encode` is proved against the model's decoder:

```rattle
fn push_char(c: u8) -> Vec<u8>
    ensures runs {
        Triple (λ _. ⊤) result 1 λ before after.
          (after.stack ≡ slot c ∷ before.stack) × (rax after ≡ rax before) × (after.trace ≡ before.trace)
    }
    ensures size { length result ≤ 11 }
{ assemble(&[MovImm(Rdx, c as u64), Push(Rdx)]) }
```

---

## 5. The x86 + Linux model

`x86-model/` is a small-step semantics for any number of processors, in Lean (the source of truth) and AnTT, which mirrors it file by file. An instruction denotes a tree of requests (translate, load, pick a number), and steps of processors interleave over per-processor store buffers. A leaf can be *stuck*, where "the model stops describing the processor". Device memory, transactions, SMM and machine checks all end up there (`x86-model/x86/README.md`, `COVERAGE.md`). Decode tables come from Intel XED.

What is proved, in both Lean and AnTT:

| Theorem | Says | Limit (`x86/docs/THEOREMS.md`) |
| --- | --- | --- |
| `RunsAreEx86`, `MemoryIsEx86`, `Ex86IsTso` | Runs follow the reference memory model Ex86, which on whole cells is x86-TSO | Only for finite runs that start and end with empty buffers. "Nothing here states that runs of `x86` are x86-TSO … No outcome of a program is proved forbidden." |
| `EncodeDecodes`, `EncodeComplete` | Encoder bytes decode to the instruction | Tables shared with the decoder, "so a mistake made in both would pass the proofs" |
| `InterpreterExact` | The executable interpreter takes exactly the machine's steps | No theorem says what any particular instruction does, or that floating point is IEEE 754 |

### On TSO

The correct statement: the model's runs are proved to follow Ex86, and Ex86 is proved to be x86-TSO on whole cells, **only for finite runs that start and end with empty store buffers**. No theorem states that runs of the `x86` model are x86-TSO in general, and no program outcome is proved forbidden. On top of that come the 42 departures from x86-TSO listed in MEMORY.md (next section), and the backend's own concurrency story has no `Relaxed` atomics and no theorem that `SeqCst` is sequentially consistent (§2). Read "Concurrent CompCert style, with x86-TSO" claims about the backend with these limits.

### The claim that chips match

The **claim** that real chips behave like the model is "tested and not proved", and it is one-sided: "The model also allows runs that no chip has, so a program that refines another in the model need not match it on a chip." It rests on assumptions A1–A49, which are stronger than the manuals. MEMORY.md lists 42 departures from x86-TSO (tearing, string stores, non-temporal stores, stale TLBs, self-modifying code). The evidence:

- Two levels: `manual`, and `measured` per chip family.
- Chip tests ran on server parts only, and those tests are not in the repo.
- Haswell, Broadwell, small cores and client parts were never tested.
- "No valid profile lets stock Linux be proved correct."

### The Linux process model

The **Linux process model** (`x86-user`) runs threads over the machine's instructions, with a kernel spec taking over at system calls, faults and signals. It models Linux 6.18 ("No release is claimed to match"). 46 of 366 system calls have no entry, among them `ptrace`, `io_uring` and plain `futex_wait`. Its user-facing predicate is `Correct`:

```
Correct x86Isa h allocator scope world file launch post
```

"however Linux loads `file` on the `Host` `h`, and whatever the allocator and the world may do, the processes stay within the model, every fair run ends, and the state of the world, the trace and the status … satisfy `post`" (`x86-user/README.md`). Its assumptions are L1–L21, and U1–U13 list what the world must never do. Conformance was tested "often on an emulated processor". Those tests skip about half of the threaded programs, and "A few [refused traces] have no known cause."

The environment assumptions are long and concrete: Linux 6.18 semantics, no debugger, fds 0–2 open, no `/proc/self/mem`, no seccomp filter blocking runtime calls, only certain signals. "A program can itself cause what we assume away, and no proof checks that."

| Assumption list | Covers |
| --- | --- |
| A1–A49 | The machine; stronger than the manuals |
| L1–L21 | Linux |
| U1–U13 | What the world must never do |

The scope overall: one userspace Linux process, x86-64 only.

### The Lean/AnTT twin gap

Only the Lean version is tested, and "No check here shows that a definition means the same as its Lean twin, and the runner uses the Lean" (`x86/antt/README.md`). Rattle's proofs use the AnTT copy. The Lean `x86-demo` compiler is the counterpart of `exprc`, but its theorem is Lean-only. Its README also concedes: "Expressions have no inputs, so the theorem would also hold of a compiler that works out the value itself."

### The demos

It is executable: Linux 7.0 boots on it to a shell (with `noapic`, no ACPI/PCI, and trusted devices and loader), and GCC, CPython+NumPy, OpenJDK with JITs, nginx and Doom run. What `x86-run` proves is only `Reached` (every reported state is reachable), not correct output. The repo calls the demos weak evidence: "We ran every example but `lean` on copies of the model with rules broken on purpose, and many runs still passed. None noticed when arithmetic never set the parity flag" (`x86-examples/README.md`).

---

## 6. Performance

| Claim / figure | Source | Status |
| --- | --- | --- |
| "10x faster debug builds than Rust", "<100ms from an edit to a binary in incremental mode" | Top README, under **goals** | Aspirational; no benchmark in the repo docs we read |
| O3 backend "competitive with LLVM O3" | Top README | No direct LLVM comparison. The zlib benchmark (`examples/zlib/benchmark/README.md`) pits Rattle O3 against libdeflate and ISA-L built with GCC/Clang `-O3 -march=native -flto` + PGO. On held-out level-6 data, compression is 1.02/1.69/2.10× libdeflate and decoding 0.85/1.51/1.56× (lean-zip/faster/assembly variants), but fresh 4 KiB inputs run at 0.13–0.36×. Measured on loaded shared machines, "preliminary" |
| Ray tracer vs Embree | `examples/ray_tracer/README.md` | Render time vs Embree 4.4 (AVX-512): "taking 0.9x to 1.0x as long" on scenes with millions of shapes, "1.2x to 1.6x as long" on small ones. The README says these come "from an earlier version of the compiler"; the benchmark harness is not in the repo |
| Quick specializer cost | `backend/passes/quick-specialize/README.md` | "usually this costs about as much as copying the code"; a 1,000-term pathological chain takes 20 ms, 10,000 takes 190 ms |
| Stack cost of proofs | `backend/README.md` | A proved dev build used 3× the stack of an unproved one; at O3, short programs can overflow at recursion depth ~100 |

Build and check times (bootstrap, first build, `.dev` checks) are on [tooling](tooling.md#build-times-and-limits); AnTT's checking speed on [verification](verification.md#7-scale-mathlib-and-grh).

---

## What we take

- **Contracts in the compiler's own source.** Rattle's `executable` function promises `IsBuiltFrom` in its signature. Our deploy engine could state "the applied plan converges to the declared stack" the same way, as a law on the function that applies it.

## What we leave

- **Proving the machine-code backend.** For Lambda/Workers/JS targets our TCB is dominated by the runtime and the cloud, not codegen. A proved backend to x86 bytes is out of scope for us ([§14](../../design.md#14-compilation-and-interop)).

## Questions for us

- **What is our "MIR"?** Rattle proves contracts of an IR with formal semantics and trusts source → IR. Should our verdicts be about the elaborated kernel term, and the elaborator be trusted the same way ([§4](../../design.md#4-core-calculus))? Rattle's front-end bug list ([verification](verification.md#8-the-trusted-computing-base)) shows that this boundary needs its own testing (differential compilers, fuzzing).
- **An environment-assumption ledger.** Rattle states the conditions its theorem assumes about Linux (fds open, no `/proc/self/mem`, signals). Our reconcile laws will need the same about each cloud API (eventual consistency windows, idempotency of retries). Should `extern` contracts carry such ledgers, printed in verdicts ([open question 19](../../design.md#open-question-19-trust-boundary))?

## Sources

- Source read by the author: `rattle/compiler/driver/src/{lib,front,query,passes,passes/stages}.rt`; `rattle/compiler/cli/rattle/src/proved.rt`; `rattle/compiler/backend/codegen/specs/Program.antt` and `refinement/linux/specs/Executable.antt` (`IsCompiledFrom`); `rattle/logic/semantics/language/src/Syntax.antt`
- READMEs: `compiler/backend/README.md`, `backend/build/README.md`, `build/objects/README.md`, `abi/tables/README.md`, `codegen/quick/README.md`, `backend/refinement/README.md`, `backend/passes/quick-specialize/README.md`, `compiler/body/README.md`, `rattle/logic/README.md`, `rattle/logic/assembly/README.md`, `rattle/examples/exprc/README.md`, `examples/zlib/benchmark/README.md`, `examples/ray_tracer/README.md`, top-level `README.md`
- `x86-model/**` (read by a reading agent): `x86/README.md`, `COVERAGE.md`, `MEMORY.md`, `x86/docs/THEOREMS.md`, `x86/antt/README.md`, `x86-user/README.md`, `x86-examples/README.md`, CLAIM, GUESTS, ERRATA, run and demo READMEs
- Full list and coverage notes: [overview](assessment.md#sources)
