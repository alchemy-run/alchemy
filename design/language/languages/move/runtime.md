# Move: runtime and compilation

Move source compiles to a compact, typed, stack-based bytecode. The bytecode, not the source, is what is published, re-verified on chain by the bytecode verifier, stored, upgraded under compatibility rules, and executed by the Move VM, an interpreter written in Rust that meters gas per instruction and per byte of storage. There is one target: the Move VM inside a blockchain node (Aptos, Sui and other forks each ship their own VM). There is no native code generation, no JavaScript or Wasm target, and no user FFI; "native" functions exist only in the framework. Values cross the boundary to clients as **BCS** (Binary Canonical Serialization), and on Aptos even closures are serialized, by function name plus captured values. In 2026 both chains are reworking their VMs: Aptos announced "MonoMove", a replacement engine, and Sui restructured its runtime around a translation step and arenas. Back to [overview](overview.md).

Snippets are **(real)** (copied or lightly abridged; trailing comments sometimes ours) or **(sketch)**.

## Pipeline

```mermaid
flowchart LR
  S[.move source + specs] --> C[Compiler]
  C --> B[.mv bytecode modules + metadata]
  B --> P[Publish transaction]
  P --> V[On-chain bytecode verifier + linker]
  V --> St[Stored code]
  St --> L[Loader + caches]
  L --> I[Interpreter + gas meter]
  I --> W[Write set / effects]
  S -. specs .-> MP[Move Prover]
```

| Stage | Aptos | Sui |
| --- | --- | --- |
| Compiler | "Compiler v2", default since Aptos CLI v6.0.0; "unifies the architectures of the Move compiler and the Move Prover" (shared `move-model`) | `move-compiler` in `external-crates/move`, Move 2024 edition |
| IRs | AST → typed `move-model` → stackless bytecode (used by optimizations and the prover) → file-format bytecode | Expansion → naming → typing → HLIR → CFGIR → bytecode |
| Bytecode versions | `VERSION_MAX = VERSION_10`, with a constant named for language 2.5 already present | Sui's own versioning in its fork |
| Publish check | Verifier + compatibility check against the previous version | Verifier + Sui verifier passes + upgrade policy |
| Execution | Move VM (+ Block-STM) | Move VM, rewritten with a "jit" translation layer |

The compiler infers `move` vs `copy` for locals, so user code rarely writes them. The 2020 description was liveness-based ("emit a `move` for the last usage of a variable and a `copy` for all other uses", [Resources paper](#sources), §6.1); the current Aptos rule is ability-based: "Any value with the `copy` ability is given a `copy` … Any other value is given a `move`", with a `copy` silently turned into a `move` when the compiler proves the source is dead (Aptos Move Book, "Local Variables and Scope").

## Bytecode and the VM

The bytecode is a typed stack machine. **(real, [Borrow Checker paper](#sources), §2)**

| Source | Bytecode |
| --- | --- |
| `x = &y` | `BorrowLoc⟨y⟩; StoreLoc⟨x⟩` |
| `x = &y.f` | `BorrowField⟨f, y⟩; StoreLoc⟨x⟩` |
| `x = *y` | `CopyLoc⟨y⟩; ReadRef; StoreLoc⟨x⟩` |
| `*x = y` | `MoveLoc⟨y⟩; BorrowLoc⟨x⟩; WriteRef` |

Storage, packing and closures are instructions: `Pack`, `Unpack`, `MoveTo`, `MoveFrom`, `MutBorrowGlobal`, `ImmBorrowGlobal`, `Exists`, and on Aptos `PackClosure(fun, mask)` and `CallClosure(sig)`. Every call names its target by a handle, so before 2.2 "all procedure calls in Move are statically determined — there are no function pointers or virtual calls" (2019 whitepaper).

The VM state is a call stack of frames with fixed locals, one operand stack shared by all frames, and global storage. **(real, [Borrow Checker paper](#sources), §2.1)** "Move has no global variables, no heap, and cannot access the filesystem or network." A program terminates successfully only with empty call and operand stacks.

**Evaluation strategy**: strict, call-by-value (values are moved or copied), left-to-right since 2.0 ("The (a) arguments to a function call and the (b) operand expressions in a binary operation are both evaluated from left to right", Aptos `move-versions`). Macros and inline functions are the exception: their arguments are substituted as expressions.

### Natives and FFI

Natives are Rust functions registered by the node (hashing, signatures, BCS, vector primitives, storage tables, randomness). User packages cannot declare new natives: there is no FFI. Natives are modelled for the prover in the Boogie prelude (`native.bpl`) or as `pragma intrinsic` specs. On Sui, `object::delete` and dynamic-field operations are natives, which is where the "orphaned child" escape from linearity comes from ([storage.md](storage.md#dynamic-fields-and-orphans)).

### Interop with clients

Transactions carry BCS-encoded arguments to `entry` (and on Sui, `public`) functions. Allowed argument types are restricted: Sui "pure" arguments are primitives, `String`, `vector`, `Option`, `ID`; objects are passed by id. Aptos 2.4 allows `public` structs and enums with `copy` and without `key` as transaction arguments. Off-chain SDKs (TypeScript, Rust, Python and others) decode BCS using published module ABIs.

## Gas metering

The VM charges per instruction, per call, per byte loaded and written, and per dependency loaded; the schedule is on chain and changed by governance (Aptos) or protocol versions (Sui). Recent examples from release notes:

| Change | Where |
| --- | --- |
| "charges each Publish or Upgrade command in a transaction 1 SUI, plus 0.01 SUI per module and 0.01 SUI per dependency" | Sui protocol 143 (2026) |
| "updates how generic instantiations are charged" | Sui protocol 147 (2026-12) |
| `closure_materialization.{base,per_byte}` gas parameters | Aptos PR #20228 (closure storage format V2) |

Determinism matters more than speed: every validator must compute the same gas. The borrow-checker paper names this as the reason Move has no GC (see [memory.md](memory.md#3-who-frees-and-when)).

## Serialization of values and closures

"Every Move value must be serializable" because structs go to storage (Aptos Move Book, "References"). References and tuples are not values that can be stored, so every storable value is a finite tree, and BCS encodes it canonically: no maps, no pointers, fixed field order.

**Closures (Aptos).** A storable function value is "based on an *upgrade persistent* (public) function, where all captured arguments are storable as well". The VM serializes it as the function's identity and its captured values, and links it lazily: "deserialized closures need to be resolved and linked against code *lazily*, the first time they are executed" (AIP-112). The 2026 V2 format removed VM type layouts from storage. **(real, PR #20228 description)**

```
V1: [v1, module_id, fun_id, ty_args, mask, (layout, value)*]
V2: [v2, module_id, fun_id, ty_args, mask, captured_blob: bytes]
```

"The blob is the concatenated BCS of the captured values. Layouts are never stored; they are derived from the function signature when the blob is decoded." V1 "leaks a VM-internal representation into storage and makes closure bytes non-canonical."

Three consequences for anyone designing closure shipping:

| Property | Move's answer |
| --- | --- |
| What identifies the code | Address + module + function name + type arguments (not a hash of the code) |
| What if the code changes | Upgrades keep the signature of persistent functions; the body may change: "a code upgrade may change the underlying implementation of the function, while its signature is persistent" |
| Lambdas | Lifted to private functions; storable only when the lambda "just 'delays' certain arguments" of a persistent function (currying), otherwise `copy+drop` but not `store` |

**(real, Aptos Move Book, "Functions")**

```move
#[persistent] fun add(x: u64, y: u64) { x + y }
let x = 22;
let f: |u64|u64 has copy+drop+store = |y| add(x, y);  // 1st argument captured, 2nd argument delayed
```

Sui has no runtime closures to serialize.

## Upgrades at run time

Publishing and upgrading are runtime operations with type-checked compatibility; see [storage.md](storage.md#upgrades-and-compatibility). The VM consequence: Aptos keeps one address per package and reloads code after an upgrade ("code published in the current transaction can be executed only after that transaction ends"); Sui adds a new package and keeps old ones callable, so type identity is the defining package's id.

## Targets

| Target | Status |
| --- | --- |
| Move VM in Aptos, Sui, and smaller chains | The only production target |
| Native code via LLVM | No official backend. A third-party `move-to-solana` LLVM backend existed for Solana around 2023 (not checked for current status) |
| JavaScript, Wasm | None official; the VM itself has been compiled to Wasm by third parties (not checked) |
| EVM | Not supported by either fork (no primary source found) |

## Runtime representation inside the VM

Both VMs are Rust interpreters. Values the language treats as trees are, inside the implementation, `Rc<RefCell<…>>` containers so that references can point into them. **(real, `move-language/move`, `move-vm/types/src/values/values_impl.rs`)**

```rust
/// Except when not owned by the VM stack, a container always lives inside an Rc<RefCell<>>,
/// making it possible to be shared by references.
enum Container {
    Locals(Rc<RefCell<Vec<ValueImpl>>>),
    Vec(Rc<RefCell<Vec<ValueImpl>>>),
    Struct(Rc<RefCell<Vec<ValueImpl>>>),
    VecU8(Rc<RefCell<Vec<u8>>>),
    // ... one specialized vector per primitive type
}
```

Aptos's current VM keeps this design (`NestedValues(Rc<RefCell<Vec<Value>>>)`); Sui's rewritten VM uses `MemBox<T>(Rc<RefCell<T>>)` with arenas for loaded code. Moving a value that still has references is a VM invariant violation (`"moving value … with dangling references"`), a run-time backstop for what the verifier already rules out. Details on [memory.md](memory.md#2-where-values-live).

## Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| Borrow analysis: about 1.2K–1.3K bytecodes per ms, single-threaded, 2.4 GHz laptop | [Borrow Checker paper](#sources), Fig. 2 (2022) | Authors' measurement, small codebases |
| Block-STM: up to 170k tps on Aptos benchmarks, 17× over sequential with 32 threads; 80k tps contended | Block-STM paper abstract (2022) | Authors' benchmark, transfer-like workloads |
| Aptos mainnet "block times are typically tens of milliseconds" | Aptos docs, "Execution" | Vendor documentation |
| MonoMove: 55× on collateral withdrawals, 40× vault requests, 38× perp market requests, 22× order submissions, measured on replayed Decibel mainnet transactions without Block-STM; end-to-end gains reported as 3–11× depending on outlet | Aptos Labs announcement (2026-10-06) as relayed by press | Vendor claim, not independently measured; "production qualification" as of 2026-12 |
| Prover: whole Diem framework in "a few minutes", functions "almost always" under 30 s; 1,641 Aptos framework functions in 494–526 s total solver time | TACAS 2022; prophecy note (2026) | Authors' measurement |

No published numbers were found for interpreter speed versus native code, memory use per transaction, or the cost of `Rc<RefCell>` containers.

## Memory

Move has no heap, no GC and no reference counting in the language; values live in frames, on the operand stack, and in storage, and are destroyed only by being unpacked or dropped. The VM implements references with reference-counted cells internally. See [memory.md](memory.md).

## Options a new language could take

| Option | Gain | Cost |
| --- | --- | --- |
| Ship a typed bytecode and verify it at load time | The receiver of code (a runtime, a deploy target) can check safety itself; compiler out of the TCB | Bytecode type system must be simple enough to check fast; two checkers |
| Closures serialized as (stable function identity, captured values), linked lazily | Closures can be stored and shipped without loading code; canonical bytes | Identity by name ties stored closures to upgrade rules; a content hash would tie them to exact code instead |
| Canonical binary encoding for every storable value (BCS) | Hashes and equality on bytes; deterministic storage | Rules out storable references and maps with unordered keys |
| Gas as part of the semantics | Termination and DoS resistance by construction | Implementation must be deterministic down to the gas unit; perf work changes costs |
| One interpreter target | Simplicity, determinism | No native or JS story; MonoMove shows the pressure to replace the interpreter |

## Sources

- Aptos docs: [Move on Aptos Compiler](https://aptos.dev/build/smart-contracts/compiler_v2), [Execution](https://aptos.dev/network/blockchain/execution), [Computing Transaction Gas](https://aptos.dev/network/blockchain/base-gas), [The Move Language](https://aptos.dev/network/blockchain/move)
- Aptos Move Book: [functions](https://aptos-labs.github.io/move-book/functions.html) (function values, persistent), [references](https://aptos-labs.github.io/move-book/references.html) (serializability), [move-versions](https://aptos-labs.github.io/move-book/move-versions.html) (evaluation order), [modules-and-packages](https://aptos-labs.github.io/move-book/modules-and-packages.html), [structs-and-enums](https://aptos-labs.github.io/move-book/structs-and-enums.html) (transaction arguments)
- AIP-112: https://github.com/aptos-foundation/AIPs/blob/main/aips/aip-112-function-values-the-move-vm.md; closure storage V2: https://github.com/aptos-labs/aptos-core/pull/20228
- Bytecode format: `aptos-core/third_party/move/move-binary-format/src/file_format.rs`, `file_format_common.rs` (versions, closure opcodes)
- VM values: `move-language/move/language/move-vm/types/src/values/values_impl.rs`; `aptos-core/third_party/move/move-vm/types/src/values/values_impl.rs`; `sui/external-crates/move/crates/move-vm-runtime/src/execution/values/values_impl.rs`
- [Borrow Checker paper](https://arxiv.org/abs/2205.05181), [Resources paper](https://arxiv.org/abs/2004.05106), [2019 whitepaper](https://diem-developers-components.netlify.app/papers/diem-move-a-language-with-programmable-resources/2020-05-26.pdf), [Block-STM](https://arxiv.org/abs/2203.06871)
- Sui release notes v1.85.2 and v1.86.1 (`gh release view`), Sui Move Book [what-is-a-transaction](https://move-book.com/concepts/what-is-a-transaction)
- MonoMove coverage (secondary): https://www.cryptotimes.io/2026/10/06/aptos-introduces-monomove-with-up-to-55x-faster-smart-contract-execution/ and search summaries of other outlets
