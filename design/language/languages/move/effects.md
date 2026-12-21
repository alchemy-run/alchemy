# Move: effects, errors and concurrency

Move has no effect system, no exceptions, no async and no threads. A function can do three observable things: compute, read and write chain storage (directly on Aptos, through objects passed in on Sui), and **abort**. An abort cannot be caught; it discards every change the transaction made, so the transaction is the unit of atomicity and the only error handler is "the whole thing did not happen". Termination is guaranteed by **gas**, a budget the VM decrements per instruction and per byte of storage. Concurrency exists only outside the language: the chain runs many transactions in parallel, either by detecting conflicts at run time (Aptos Block-STM) or from the objects each transaction declares (Sui). Inside the language, the effect-like annotations are `acquires` (Aptos, now optional), hot-potato values that must be discharged before the transaction ends, and the prover's `modifies`/`reads_of` frames. Back to [overview](overview.md).

Snippets are **(real)** (copied or lightly abridged; trailing comments sometimes ours) or **(sketch)**.

## Errors are aborts

`abort` takes a `u64` code (or, since Aptos 2.4, a UTF-8 message of at most 1024 bytes). "There is no mechanism for 'catching' or otherwise handling an `abort`" (Aptos Move Book, "Abort and Assert"). Checked arithmetic, out-of-bounds indexing, failed casts, missing resources and failed `assert!` all abort.

**(real, Aptos Move Book)**

```move
module 0x42::example {
  const EMPTY_VECTOR: u64 = 0;
  const INDEX_OUT_OF_BOUNDS: u64 = 1;

  public fun rotate_three<T>(v: &mut vector<T>, i: u64, j: u64, k: u64) {
    let n = vector::length(v);
    assert!(n > 0, EMPTY_VECTOR);
    assert!(i < n, INDEX_OUT_OF_BOUNDS);
    vector::swap(v, i, k);
    vector::swap(v, j, k);
  }
}
```

The VM reports "the module that produced the abort (address and name), the abort code, and the abort message". The type of `abort` is "any type", so it can sit in any expression position.

### Making codes readable

The two dialects solved the same problem differently.

| Dialect | Mechanism | Encoding |
| --- | --- | --- |
| Aptos ≥ 2.4 | `abort b"msg"`, `assert!(c, b"fmt {}", x)`, `assert_eq!`, `assert_ne!` | Fixed code `0xCA26CBD9BE0B0000` plus the message |
| Sui | "Clever errors": `#[error] const EIsThree: vector<u8> = b"…"` used as an abort code | A tagged `u64` packing line number, constant-name index and constant-value index |

**(real, Sui Move Reference, "Clever Errors")**

```move
#[error]
const EIsThree: vector<u8> = b"The value is three";

public fun double_except_three(x: u64): u64 {
    assert!(x != 3, EIsThree);
    x * x
}
```

```
0x8000_0007_0001_0000
  ^       ^    ^    ^
  |       |    |    +-- Constant value index = 0 (b"The value is three")
  |       |    +-- Constant name index = 1 (EIsThree)
  |       +-- Line number = 7 (line of the assertion)
  +-- Tag bit = 0b1000_0000_0000_0000
```

"Their value may change due to any changes in the source file (e.g., due to auto-formatting …)". There is no `Result` in the framework's public APIs on either chain; recoverable failures are usually `Option` returns or `try_` functions. The Aptos standard library now has a `std::result` module (when it was added was not checked), and `std::reflect::resolve` returns a `Result`.

### Errors in the specification language

The prover treats aborts as a first-class behaviour: `aborts_if P with code` and `aborts_with codes` describe them exactly, and `EXECUTION_FAILURE` stands for VM-level aborts (overflow, division by zero). An unlisted abort is a verification error by default (see [verification.md](verification.md#aborts_if-is-a-biconditional)). That is the closest Move gets to a typed error row.

## Transactions as the unit of atomicity

An abort "reverts all changes made to global state by the current transaction". The Resources paper relies on this for linearity: values left in locals when an abort fires are not lost, because "an aborting transaction script evaluates to the pre-state of the script, at which point all resources reside safely in global storage."

Sui transactions are **programmable transaction blocks** (PTBs): a list of commands (`MoveCall`, `SplitCoins`, `TransferObjects`, `Publish`, `Upgrade` …) whose results feed later commands; "Transaction either succeeds or fails as a whole" (Sui Move Book). Aptos transactions call one `entry` function or run a script.

**(real, Sui Move Book, "What is a Transaction")**

```
Inputs:
- sender = 0xa11ce
Commands:
- payment = SplitCoins(Gas, [ 1000 ])
- item = MoveCall(0xAAA::market::purchase, [ payment ])
- TransferObjects(item, sender)
```

## Must-use obligations: the hot potato as an effect

A value with no abilities must be consumed before the function returns, and a PTB must consume every such value before it ends. That makes a hot potato an obligation that has to be discharged inside the transaction, which is what effect systems express with handlers or linear capabilities. The flash loan is the canonical case. **(real, Sui Move Book, "Entry Functions")**

```move
/// A hot potato: no `store`, no `drop`. Once issued, the transaction
/// cannot succeed until it is destroyed by calling `repay`.
public struct Loan { amount: u64 }

public fun issue(bank: &mut Bank, amount: u64): (Balance<SUI>, Loan) {
    assert!(bank.holdings.value() >= amount);
    let loaned = bank.holdings.split(amount);
    (loaned, Loan { amount })
}

public fun repay(bank: &mut Bank, loan: Loan, repayment: Balance<SUI>) {
    let Loan { amount } = loan;
    assert!(repayment.value() == amount);
    bank.holdings.join(repayment);
}
```

Sui v1.62 added a static rule for non-public `entry` functions: their arguments must not be "entangled" with an outstanding hot potato. The verifier tracks **cliques** of values used together in a transaction and counts unpaid hot values in each. **(real, Sui Move Book, "Entry Functions")**

```text
// Invalid transaction
// Input 0: Coin<SUI>
0: book::example::hot(Input(0));
// cliques: { Input(0), Result(0) } => 1
1: book::example::spend(Input(0)); // INVALID, Input(0)'s clique has a count > 0
2: book::example::cool(Result(0));
```

A shared object taken by value sets its clique's count to infinity, because it "can force behavior in the rest of the transaction much like a hot potato does" while its obligation "is not visible in the type's abilities". Obligations that the types don't show have to be approximated pessimistically.

## Gas: a resource bound as an effect

Every instruction, call, byte loaded and byte stored costs gas; a transaction that runs out aborts (and still pays). Gas is why there is no unbounded loop problem and, per the borrow-checker paper, why there is no GC: "The unpredictable nature of GC does not mix well with the precise accounting required by gas metering."

| Dialect | Model |
| --- | --- |
| Aptos | Instruction gas + storage gas + payload gas; "storage gas has by far the largest effect on base gas"; schedule on chain at `0x1::gas_schedule::GasScheduleV2` |
| Sui | Computation cost + storage fee; deleting objects earns a storage rebate (CLI output shows "Storage Rebate" and "Non-refundable Storage Fee"); orphaned dynamic fields earn none |

Gas also creates side channels. Aptos documents "undergasing" against on-chain randomness: if the losing branch costs more gas, an attacker sets a gas limit that makes it abort and retries until they win. The fix suggested is to make "better outcomes use more or the same gas as worse outcomes" or to commit the random result in one transaction and act on it in another (Aptos security guidelines).

## Determinism and ambient inputs

Move has no I/O. Inputs are the transaction arguments, the `signer`s, storage, and a few system values provided as explicit arguments or objects.

| Ambient input | Aptos | Sui |
| --- | --- | --- |
| Sender | `&signer` parameter | `ctx.sender()` on `&mut TxContext` |
| Time | `timestamp` module | `&Clock` shared object (`0x6`) |
| Randomness | `#[randomness]` entry functions, `randomness::u64_range` | `&Random` shared object |
| Fresh ids | Object addresses from creator + counter | `object::new(ctx)` |
| Epoch | `reconfiguration` | `ctx.epoch()` |

On Sui these are ordinary parameters, so a function's signature lists what it may observe (an informal capability-passing effect discipline). On Aptos, `&signer` is the main explicit one.

## Concurrency: none in the language, a lot in the runtime

Move code is sequential. "A Move function's results and effects are fully determined by its arguments and the pre-state of global storage; there is no in-language concurrency or other source of non-determinism" (2026 higher-order paper). Parallelism comes from executing transactions concurrently.

| | Aptos | Sui |
| --- | --- | --- |
| Strategy | Dynamic: Block-STM "execute[s] speculatively; if two of them collide, the engine re-executes the later one. The committed result must still match executing the block in the preset consensus order" | Static: "Every transaction explicitly specifies the objects it operates on" |
| What developers declare | Nothing | Input objects (owned, shared, immutable) |
| Ordering | Whole block in consensus order | Owned and frozen objects: "fast path", no consensus. Shared: ordered "per object, not globally" |
| Contention tools | Aggregators (parallelizable counters) | Splitting state into owned objects; "party" objects |

Block-STM reports "up to 110k tps in the Diem benchmarks and up to 170k tps in the Aptos Benchmarks, which is a 20x and 17x improvement over the sequential baseline with 32 threads", and "up to 50k tps and 80k tps" under contention (paper abstract, 2022; authors' measurements).

Sui's split is a direct consequence of ownership in the type system plus runtime ownership records: an address-owned object cannot be touched by anyone else, so a transaction that uses only such objects "skip[s] full sequencing". The Sui Lutris paper describes the protocol that combines this consensus-free path with consensus for shared objects.

## Reentrancy and the module lock

Before Aptos 2.2, reentrancy was impossible: "the dependency relationship among modules is acyclic by construction" and there were no function pointers, so "all stack frames belonging to procedures in a module must be contiguous" (2019 whitepaper). Function values reopen it. Aptos resolved it in the VM, not the type system. **(real, Aptos Move Book, "Functions")**

```move
module 0x42::caller {
  use 0x42::callee;
  struct R{ count: u64 } has key;
  fun calling() acquires R {
     let r = &mut R[@addr];
     // This callback is OK, because `R` is not accessed
     callee::call_me(r, |x| do_something(x))
     // This callback will lead to reentrancy runtime error
     callee::call_me(r, |_| R[@addr].count += 1)
     r.count += 1
  }
}
```

"The Move VM dynamically detects reentrancy of a module and _locks_ all resources declared in that module." `#[module_lock]` on a function makes any reentry abort, which "is not the default behavior because it is too strong for typical patterns of higher-order programming". The security guide adds a TOCTOU warning: a stored function value that captured a checked amount may run later, after the state it was checked against changed.

## Resources and cancellation

There are no files, sockets or locks. "Resources" in Move's sense are values, and their cleanup is ordinary code: unpack and destroy. There is no destructor, `defer`, `finally` or scope-exit hook; because aborts roll back everything, none is needed for correctness. Cancellation does not exist (a transaction either runs to completion or aborts). The pattern for "acquire, use, release" is a hot potato returned with the resource, as in `Promise` on [type-system.md](type-system.md#capabilities-witnesses-and-hot-potatoes).

## Handlers and continuations

None. There are no effect handlers, generators, coroutines or first-class continuations, and no plans for them were found in either dialect's 2026 material.

## Events

Events are a write-only output channel: `event::emit(MyEvent { … })` with `copy + drop` payloads. They cost no storage, are indexed off-chain, and cannot be read by Move code (Sui Move Book, "Events"; Aptos `0x1::event`). They are the only output that is neither state nor an abort.

## How this maps onto effect-system vocabulary

| Effect concept | Move |
| --- | --- |
| Failure effect | `abort` (uncatchable), specified by `aborts_if`/`aborts_with` |
| State effect | Global storage (Aptos, annotated by `acquires`, framed by `modifies`), objects by `&mut` (Sui) |
| Capability passing | `&signer`, `&mut TxContext`, `&Clock`, `&Random`, `&AdminCap` parameters |
| Linear obligation | Hot potato |
| Resource bound | Gas |
| Atomic region | The transaction (Sui: the whole PTB) |
| Async, concurrency, handlers | None |

## Options a new language could take

| Option | Gain | Cost |
| --- | --- | --- |
| Transaction-wide rollback instead of exceptions | Linear values cannot leak on error; no cleanup code; trivially atomic | Only works where a transaction boundary exists; useless for long-running processes and infrastructure that touches external systems |
| Exact error specification in the verifier rather than the type | Errors proved, not just typed | No type-level error rows for callers |
| Capabilities as explicit parameters (`&Clock`, `&Random`, `&AdminCap`) | Signatures say what a function may observe or do; easy to map to IAM | No inference; threading is manual |
| Obligations as abilities-free values | Protocols enforced statically | Pessimistic rules when obligations are not visible in types (Sui shared objects) |
| Declared read/write sets (Sui) vs inferred (Aptos Block-STM) | Declared: scheduling and least privilege from types. Inferred: no burden | Declared sets are wider than actual use; inferred needs speculation and re-execution |
| Gas metering as the termination argument | Totality without a termination checker | Costs are part of semantics; gas side channels |
| Runtime reentrancy lock for dynamic dispatch | Keeps borrow semantics sound with callbacks | Run-time aborts instead of static errors; partial protection by default |

## Sources

- Aptos Move Book: [abort-and-assert](https://aptos-labs.github.io/move-book/abort-and-assert.html), [functions](https://aptos-labs.github.io/move-book/functions.html) (function values, reentrancy check, `#[module_lock]`), [global-storage](https://aptos-labs.github.io/move-book/global-storage.html) (`acquires`), [move-versions](https://aptos-labs.github.io/move-book/move-versions.html)
- Sui Move Book: [what-is-a-transaction](https://move-book.com/concepts/what-is-a-transaction), [entry-functions](https://move-book.com/move-advanced/entry-functions) (cliques, v1.62), [hot-potato-pattern](https://move-book.com/programmability/hot-potato-pattern), [fast-path-and-consensus](https://move-book.com/object/fast-path-and-consensus), [events](https://move-book.com/programmability/events), [epoch-and-time](https://move-book.com/programmability/epoch-and-time), [randomness](https://move-book.com/programmability/randomness), [hello-sui](https://move-book.com/your-first-move/hello-sui) (gas output); Move Reference [clever-errors](https://move-book.com/reference/abort-and-assert/clever-errors)
- Aptos docs: [execution](https://aptos.dev/network/blockchain/execution) (Block-STM), [base-gas](https://aptos.dev/network/blockchain/base-gas), [move-security-guidelines](https://aptos.dev/build/smart-contracts/move-security-guidelines) (undergasing, reentrancy, TOCTOU)
- [Block-STM paper](https://arxiv.org/abs/2203.06871) (abstract numbers); [Sui Lutris](https://arxiv.org/abs/2310.18042) (abstract)
- [Resources paper](https://arxiv.org/abs/2004.05106) (abort and resource safety), [Borrow Checker paper](https://arxiv.org/abs/2205.05181) (gas vs GC), [2019 whitepaper](https://diem-developers-components.netlify.app/papers/diem-move-a-language-with-programmable-resources/2020-05-26.pdf) (no reentrancy), [2605.10007](https://arxiv.org/abs/2605.10007) (determinism)
- AIP-112: https://github.com/aptos-foundation/AIPs/blob/main/aips/aip-112-function-values-the-move-vm.md
