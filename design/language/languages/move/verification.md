# Move: verification

Move has two layers of checking. The first is the **bytecode verifier**: a set of static analyses run on chain before any module is published, which re-establishes type safety, resource safety (abilities) and reference safety on the bytecode itself, so the source compiler is outside the **trusted computing base** (TCB: the code that must be correct for the guarantees to hold). The second is the **Move Prover**: an automatic, SMT-based verifier for functional properties written in the **Move Specification Language** (MSL) as `spec` blocks beside the code. The prover translates bytecode to the Boogie intermediate verification language and calls Z3 (or cvc5). Its speed and reliability come from Move's design: references never alias and can be removed, global storage is a type-indexed map rather than a heap, and generics can be monomorphized. In 2026 the Aptos prover gained proof hints, lemmas, higher-order specifications, a prophecy encoding for `&mut`, weakest-precondition spec inference driven by coding agents, and an experimental Lean backend; on Sui, Asymptotic's Sui Prover and Certora's Sui Prover play the same role. Back to [overview](overview.md).

Snippets are **(real)** (copied or lightly abridged from the cited source; trailing comments sometimes ours) or **(sketch)**. Nothing was run; prover output is quoted from the documentation and papers.

## The specification language

MSL is "a subset of the Move language" plus quantifiers, `old`, ghost state and specification functions. "While the Move programming language at this point is stable, the subset represented by MSL should be considered evolving" (Aptos Move Book, "Move Specification Language").

### Where specs go

**(real, Aptos Move Book, "Move Specification Language")**

```move
module addr::M {
  struct Counter has key { value: u8 }

  public fun increment(a: address) acquires Counter {
    let r = borrow_global_mut<Counter>(a);
    spec {
      // spec block targeting this code position
    };
    r.value = r.value + 1;
  }

  spec increment { /* function spec */ }
  spec Counter { /* struct invariants */ }
  spec schema Schema { /* reusable group of conditions */ }
  spec fun f(x: num): num { /* helper function */ }
  spec module { /* module-wide pragmas, invariants, ghost variables */ }
}
```

Specs may also live in a separate `spec addr::M { … }` module compiled with the code. The type system differs from Move's in three ways: integers not used bitwise are all `num`, "an arbitrary precision _signed_ integer type"; "The Move types `&T`, `&mut T`, and `T` are considered equivalent"; and there is a `type` type for quantifying over types.

### Function contracts

| Clause | Meaning |
| --- | --- |
| `requires P` | Precondition; callers must prove it. "`requires` should be avoided for public APIs" because unverified callers can still call |
| `aborts_if P [with code]` | The function aborts under `P` (with that code) |
| `aborts_with c1, c2` | The set of codes it may abort with |
| `ensures P` | Postcondition on non-aborting termination; `old(e)` reads the pre-state, `result` the return value |
| `modifies global<T>(a)` | Frame: what the function may change |
| `invariant P` (in a function spec) | Shorthand for `requires P; ensures P` |

### `aborts_if` is a biconditional

"If this value is false (the default), the function aborts _if and only if_ the combined aborts condition is true." So the abort behaviour of a function is specified exactly, and an unlisted abort is a verification error. **(real, Aptos Move Book)**

```move
spec increment {
  pragma aborts_if_is_partial = false; // This is the default
  aborts_if !exists<Counter>(a);
  aborts_if global<Counter>(a).value == 255;
}
```

`pragma aborts_if_is_partial` turns it into "if it aborts, this is why", which the book warns against for finished public functions: new abort paths "will nevertheless silently pass verification". A function with no `aborts_if` at all has unspecified abort behaviour; `aborts_if_is_strict` makes that mean "never aborts". The Aptos framework's `coin.spec.move` uses `pragma aborts_if_is_partial` at module level.

### Struct invariants: mutation is unpack and repack

"A struct invariant is checked by the Move Prover whenever the struct value is constructed (packed). While the struct is mutated (e.g., via a `&mut Counter`) the invariant does _not_ hold … we consider mutation as an implicit unpack, and end of mutation as a pack." The borrow rules make "end of mutation" well defined. A `&mut S` passed into a public function of `S`'s own module is treated as packed on entry and exit, because outside code cannot mutate `S` except through that module.

```move
// (real, Aptos Move Book)
spec Counter {
  invariant value < 128;
}
```

### Global invariants

A global invariant constrains all of storage. It is assumed when storage is read and asserted right after any instruction that could break it. **(real, TACAS 2022 paper, Fig. 2)**

```move
module Account {
  spec transfer {
    let from_addr = Signer::address_of(from);
    aborts_if from_addr == to;
    aborts_if bal(from_addr) < amount;
    aborts_if bal(to) + amount > Limits::max_u64();
    ensures bal(from_addr) == old(bal(from_addr)) - amount;
    ensures bal(to) == old(bal(to)) + amount;
  }

  spec fun bal(acc: address): u64 { global<Account>(acc).balance }

  invariant forall acc: address where exists<Account>(acc):
    bal(acc) >= AccountLimits::min_balance();

  invariant update forall acc: address where exists<Account>(acc):
    old(bal(acc)) - bal(acc) <= AccountLimits::max_decrease();
}
```

`invariant update` relates the state before and after each update. Invariants that are temporarily broken (publishing several resources in sequence) are handled with `pragma disable_invariants_in_body` (assume at entry, prove at exit) or `delegate_invariants_to_caller` (illegal on public functions "since the Move Prover does not know all the call sites"). `[isolated]` invariants are not assumed on read, for speed.

Modularity comes from module privacy: "For each invariant, there is a defined subset of Move modules (called a *cluster*). If the invariant is proven for the modules in the cluster, it is guaranteed to hold in all other modules — even those that were not yet defined when the invariant was proven" ([TACAS 2022](#sources), §3.2).

### Schemas, `apply`, ghost variables

**(real, Aptos Move Book)**

```move
spec schema Unchanged {
  let resource = global<R>(ADDR);
  ensures resource == old(resource);
}

spec module {
  // Enforce Unchanged for all functions except the initialize function.
  apply Unchanged to * except initialize;
  global sum_of_counters: num;               // a ghost ("spec") variable
}
```

The book marks the update rules for ghost variables, `invariant pack` / `invariant unpack`, as "currently not implemented"; the framework tracks supply ghosts through `ensures` schemas instead (below).

### Abstraction

| Mechanism | Effect | Trust |
| --- | --- | --- |
| `pragma opaque` | Callers see only the spec, not the body | The body is still verified against the spec |
| `[abstract]` / `[concrete]` conditions | Use a different (simpler) meaning at call sites | "The soundness of the abstraction is the responsibility of the specifier and not verified" |
| `spec fun f(x: num): num;` | Uninterpreted function | Sound |
| `axiom forall x: num: f(x) == x + 1;` | Constrains it | Can be unsound; `--check-inconsistency` is a smoke test |
| `assume [trusted] e;` (2.4) | Fact without proof, warning emitted | Unsound if wrong |
| `pragma verify = false` | Skip a function | Not verified |
| `pragma intrinsic` | Replace the Move body with a prover-native model (vectors, tables) | Trusts the model |

### Loops

Loops need invariants, written in a `spec` block at the loop head (or after a `for` body). **(real, Aptos Move Book)**

```move
fun sum_range(n: u64): u64 {
  let sum = 0;
  for (i in 0..n spec {
    invariant i <= n;
    invariant sum == i * (i - 1) / 2;
  }) {
    sum = sum + i;
  };
  sum
}
spec sum_range {
  requires n < 1000;
  aborts_if false;
  ensures result == n * (n - 1) / 2;
}
```

### What MSL cannot say

"The Move specification language is expressive enough to represent the full Move language semantics (formal argument outstanding) with one exception: functions that return a `&mut T` type." The prover still verifies such functions; they just cannot be made opaque.

## Proofs and lemmas (Move 2.4)

When SMT gets stuck (typically on non-linear arithmetic), a `proof` block adds hints and `spec lemma` declarations state reusable facts, proved by induction through self-`apply`. **(real, Aptos Move Book, "Proofs and Inference")**

```move
spec fun sum(n: num): num {
    if (n == 0) { 0 } else { n + sum(n - 1) }
}

spec lemma monotonicity(x: num, y: num) {
    requires 0 <= x;
    requires x <= y;
    ensures sum(x) <= sum(y);
} proof {
    if (x < y) {
        assert sum(y - 1) <= sum(y);
        apply monotonicity(x, y - 1);
    }
}

fun sum_up_to(n: u64): u64 {
    if (n == 0) { 0 } else { n + sum_up_to(n - 1) }
}
spec sum_up_to {
    aborts_if sum(n) > MAX_U64;
    ensures result == sum(n);
} proof {
    forall x: num, y: num {sum(x), sum(y)} apply monotonicity(x, y);   // with triggers
}
```

| Statement | Effect |
| --- | --- |
| `assert e;` | A separate verification condition, then a fact |
| `assume [trusted] e;` | Unproved fact, warned |
| `if`/`split e;` | Case split (bool or enum) |
| `calc(a == b <= c);` | One condition per step |
| `apply lemma(args);` / `forall … {triggers} apply` | Prove the lemma's `requires` here, assume its `ensures` |
| `post …` | Check at the return point, where `result` exists |

A recursive lemma's well-foundedness is a separate concern (there is a developer note, `lemma_well_foundedness.md`, in the prover repository; not read in detail).

## Higher-order specifications (Move 2.4)

Function values broke the prover's model of static calls. The 2026 extension adds **behavioral predicates** that name another function's contract, and **state labels** that name intermediate states. **(real, Aptos Move Book, "Compositional Specifications")**

```move
fun apply_seq(f: |u64| u64 has copy, x: u64): u64 {
    f(f(x))
}
spec apply_seq {
    let y = result_of<f>(x);
    requires requires_of<f>(x) && requires_of<f>(y);
    aborts_if aborts_of<f>(x) || aborts_of<f>(y);
    ensures result == result_of<f>(y);
}
```

A closure passed to an opaque higher-order function carries its own spec inline:

```move
apply_opaque(|y| y + 5 spec { ensures result == y + 5; }, x)
```

Frames for callbacks that touch storage are declared per parameter, and the compiler checks closures against them:

```move
spec apply_mixed {
    pragma opaque;
    modifies Data[x];
    reads_of<f> Config;
    modifies_of<f>(a: address) Data[a];
    ensures ensures_of<f>(x, result);
    aborts_if aborts_of<f>(x);
}
```

```
error: function argument accesses resource `Config`
       which is not declared in `modifies_of`/`reads_of` for `f`
```

The paper's running example stores a pricing function in an AMM pool and states invariants over it (never aborts, output ≤ reserve, monotone, constant product preserved), quantified over every reachable state `S`. **(real, 2026 higher-order paper, §2)**

```move
struct Pool has key {
  reserve_x: u64, reserve_y: u64,
  pricing: |u64, u64, u64|u64 has copy, store
}
spec Pool {
  reads_of<self.pricing> *;
  invariant forall S in *, ri: u64, ro: u64, a: u64:
    S |~ !aborts_of<self.pricing>(ri, ro, a);
  invariant forall S in *, ri: u64, ro: u64, a: u64:
   S.. |~ result_of<self.pricing>(ri, ro, a) <= ro;
}
```

The prover "detects that `with_fee` violates the requirement to not abort" when a pool is built from a closure that reads a missing `Fee` resource. The authors are explicit about the limit: "we have no illusions about the scalability of compliance-side verification", and the non-linear fee variants "need in addition a one- or two-line proof hint".

## The prover pipeline

```mermaid
flowchart LR
  A[Move source + specs] --> B[Compiler v2 / move-model]
  B --> C[Bytecode pipeline: ~16 processors]
  C --> D[Boogie program + prelude]
  D --> E[Boogie]
  E --> F[Z3 or cvc5]
  F --> G[Counterexample mapped to Move source]
  B -. --lean .-> H[Verex: typed AST to Lean]
```

The processors include reference elimination, borrow analysis, spec instrumentation, loop analysis, global-invariant analysis and instrumentation, data-invariant instrumentation, and monomorphization (list from `move-prover/CLAUDE.md` in `aptos-core`). Default per-condition timeout is 40 seconds.

### Reference elimination

"These properties effectively permit the *elimination of references* from a Move program, eliminating need to reason about aliasing" ([TACAS 2022](#sources), §3.1). Immutable references become values; mutable references become read-update-write cycles. **(real, TACAS 2022 paper)**

```move
fun increment(x: &mut u64) { *x = *x + 1 }
fun increment_field(s: &mut S) { increment(&mut s.f) }
fun caller(): S { let s = S{f:0}; update(&mut s); s }
// ⟹
fun increment(x: u64): u64 { x + 1 }
fun increment_field(s: S): S { s[f = increment(s.f)] }
fun caller(): S { let s = S{f:0}; s = update(s); s }
```

When the target of a `&mut` depends on a branch, the old encoding kept a location and a field path and wrote back case by case (`Mvp::is_local`, `Mvp::is_field`); "these cases are rare in actual Move programs".

### Prophecies (default model in 2026)

The prover now encodes `&mut T` as a pair of the current value and a **prophecy** (a symbolic "final value", fixed when the borrow ends), in the style of RustHorn and Creusot (see [memory-concepts.md](../../memory-concepts.md#1210-formal-verification)). **(real, `doc/dev/prophecies/prophecy_model.md`)**

```boogie
datatype $Mutation<T> { $Mutation(v: T, f: T) }   // v = current, f = final (prophecy)
```

```text
borrow:   a := f          and   x = $Mutation(5, f)
body:     inc's contract gives  f == old(v) + 1 == 6
result:   a == f == 6
```

The motivation: it "can naturally express *free* mutations (a `&mut` obtained through a function value …) that the path-based model cannot". Measured on all 1,641 `aptos-framework` functions verified one at a time: total solver time 525.7 s (path model) vs 493.7 s (prophecy), net of Boogie start-up 72.8 s vs 40.8 s; whole-package runs are "modestly slower (≈1.2× on `aptos-stdlib`, ≈2.1× on the much smaller `move-stdlib`)". "The model's soundness has not been systematically audited."

### Monomorphization

Generic functions are verified once for a fresh type and again for every instantiation that could alias storage cells it touches, because types index storage and cannot be erased. "We believe that one of the biggest impacts, specifically on removing timeouts and improving predictability, is monomorphization": before it, every value was a member of a universal `Value` datatype and "a quantifier like `forall a: address: P(x)` … is triggered where ever `is#Address(a)` is present" ([TACAS 2022](#sources), §4).

## Why ownership makes the verification conditions simpler

The papers give three reasons, each tied to a language rule.

| Language rule | Consequence for the prover |
| --- | --- |
| References are never stored and never alias a live `&mut` | No heap, no aliasing case analysis: a call with `&mut x` is "take a value, return a new value" |
| Storage is a map from `(address, type)` (or object id) to a tree | Memory is one SMT array per monomorphized type: "Quantification over memory content works now on a one-dimensional instead of an n-dimensional Boogie array" |
| Only the declaring module may write its types | Invariants are checked only inside their cluster; foreign code can't break them |
| No dynamic dispatch (until Aptos 2.2) | Call targets are static; callee specs are looked up, not quantified |

The 2026 paper adds the comparison: "Move's resource-separated global memory and alias-free mutable reference model is not available in Dafny, as is also the case in F\*", and versus F\*'s Steel/Pulse separation logic, "its resource and reference model separates memory syntactically at compile time — separation need not be reasoned about by the SMT solver."

**(sketch)** The same Hoare triple in Dafny needs a frame, in Move it does not:

```dafny
// Dafny: c is a heap object; the prover must know nothing else changed
method Increment(c: Counter) modifies c ensures c.value == old(c.value) + 1
```

```move
// Move: c is a unique borrow; the frame is implied by the type
fun increment(c: &mut Counter) { c.value = c.value + 1 }
spec increment { ensures c.value == old(c.value) + 1; }
```

## Timeouts and proof engineering

SMT is undecidable with quantifiers; the TACAS paper describes the early prover: "incorrect programs or specifications would time out predictably enough that it was a good bet that examples that timed out were erroneous. However, localizing the error to fix it was *very* hard." After reference elimination, fine-grained invariant injection and monomorphization, "a tool that almost always completes in less than 30 seconds".

| Tool | Purpose |
| --- | --- |
| `--vc-timeout`, `pragma timeout` | Per-condition limit (default 40 s) |
| `--random-seed`, seed hand-off at 2/3 of the timeout | Different solver heuristics; a second seed races the first |
| `pragma split_vcs_by_assert` | One VC per condition, for functions with many easy conditions |
| `--check-inconsistency` | "Injects an impossible assertion into each verification target. If verification still passes, the surrounding spec is vacuous" |
| `--trace`, `TRACE(e)` | Values in counterexamples |
| `--cvc5` | Alternative solver |
| `--benchmark` | Per-function timings to a `.fun_data` file |

The 2026 prover guide is unusually candid about solver behaviour: "A condition can fail when it is checked alone although it verifies together with the others"; "The solver's 'incomplete quantifiers' answer is also printed as a failure with a counterexample, so a counterexample can also mean that the solver gave up."

## What is specified in practice

| Codebase | Size and status | Source |
| --- | --- | --- |
| Diem framework (2021) | "about 8,800 lines of Move code and 6,500 lines of specifications"; whole framework "in a few minutes"; "runs continuously with unit and integration tests" | TACAS 2022 |
| `DiemAccount` module | 2,554 lines, 64 functions, 32 invariants, 171 conditions: 7.34 s (its predecessor `LibraAccount`, with fewer specs, 9.90 s and some functions disabled) | TACAS 2022 |
| Aptos framework (2026-12) | 49 `*.spec.move` files beside 99 `.move` files in `aptos-framework/sources`; 1,641 functions in the benchmark above | `aptos-core` listing; prophecy note |
| `coin.spec.move` | 1,154 lines; nine numbered "high-level requirements", each marked "Formally Verified via …" or "Audited" | `aptos-core` |

**(real, `aptos-framework/sources/coin.spec.move`, abridged)** How requirements are traced to proofs, and where they are not:

```move
spec aptos_framework::coin {
    /// No.: 9
    /// Requirement: Utilizing AggregatableCoins does not violate other critical invariants, such as (4).
    /// Criticality: High
    /// Enforcement: Audited that no operation uses AggregatableCoin.
    spec module {
        pragma verify = true;
        pragma aborts_if_is_partial;
        /// The total value of all `Coin<CoinType>` values.
        global supply<CoinType>: num;
        apply TotalSupplyTracked<CoinType> to *<CoinType> except initialize, initialize_internal,
            initialize_with_parallelizable_supply, migrate_coin_store_to_fungible_store;
    }
}
```

The `except` lists and "Audited" entries show the usual shape of production verification: core invariants proved, migrations and cross-module refs left to review.

## Spec inference and agents

The prover has a weakest-precondition engine that derives `aborts_if`, `ensures` (via `update_field`), `modifies` and behavioral-predicate summaries from bytecode, given loop invariants. "These two tools are never combined in one session": inference writes `.exp.move` files, and the prover then verifies them from scratch.

The 2026 inference paper combined it with a coding agent (skills, hooks and an MCP server). Results on 26 targets (24 from the Aptos framework with no prior specs), four replicates each, completeness judged by six withheld mutants per target:

| Finding | Number (quoted) |
| --- | --- |
| Agent-only completeness | "99% of its runs under the frontier model and 93% under the mid-tier model" |
| Hybrid (agent + WP) cost | "11–21% lower"; on loop-free targets "36–60% of agent-only"; on loop targets "9–22% more" |
| Hardest target | An in-place `partition` whose contract "needs a permutation argument proved with lemmas"; fails under every tactic |
| False completeness | On two early-exit scans, hybrid cells "accepted the quantified contract that WP derived … and a withheld mutant on the exit path survived" |

Scoring rejected any contract containing "`pragma verify = false`, partial abort contracts, vacuous postconditions, invented preconditions". The agent skill's guidance includes "a strict prohibition on weakening abort or postconditions to silence a timeout". The 2026 "one-pager" from the prover lead frames this as a response to "LLM-driven auditing pipelines" on the attack side.

An earlier academic tool, MSG (ASE 2025), reported that it "successfully generates verifiable specifications for 84% of" its test set (abstract, truncated in the copy read; paper not read in full).

## Other verifiers

### Sui Prover (Asymptotic)

A fork of the Move Prover pipeline for Sui, released April 2025 (Sui Foundation grants). Specs are ordinary Move functions in a sibling package, run in a `spec` compilation mode. **(real, `asymptotic-code/sui-prover` README)**

```move
#[mode(spec), ext(spec(prove, target = amm::simple_lp::withdraw))]
fun withdraw_spec<T>(pool: &mut Pool<T>, shares_in: Balance<LP<T>>): Balance<T> {
    requires(shares_in.value() <= pool.shares_value());
    let old_pool = clone!(pool);
    let result = pool.withdraw(shares_in);
    let old_balance = old_pool.balance_value().to_int();
    let new_balance = pool.balance_value().to_int();
    let old_shares = old_pool.shares_value().to_int();
    let new_shares = pool.shares_value().to_int();
    ensures(new_shares.mul(old_balance).lte(old_shares.mul(new_balance)));
    result
}
```

| Feature (2025–2026 changelog) | Note |
| --- | --- |
| Loop invariants (Nov 2025), axiom and uninterpreted functions, quantifier library (sum, count, filter, find) | Spec power grew in 2025–2026 |
| Distributed solving on AWS Lambda with Redis caching | Engineering for CI time |
| Lean 4 backend (`--backend lean`, Lean v4.32.2) | Generated obligations, proofs in `lean/<Package>/<Module>_Proofs/*.lean`; "Lean renders explicitly Boogie-owned correctness obligations as trusted `axiom` declarations" |
| Claude Code plugin (`/sui-prover`) | Agent workflow |

### Certora's Sui Prover

Certora checks rules written in Move against real or modelled code. For Cetus it stated "P1": after `checked_shlw` reports no overflow, `(r >> 64) == n`. "The rule is violated on the original and the first patch, and verified on the final version. On the first patch, n = 2^192 is the only counterexample" (Certora blog, Nov 2026). Rules P1b–P4 were run "on small models built from public analyses, not on the deployed … code".

### Lean backends

Both ecosystems added Lean in 2026. Aptos's **Verex** is "a Lean-based verifier" behind `move-prover --lean`, which "hands the typed AST to Verex and skips the bytecode pipeline". A December 2026 PR reports that "most verification obligations of `move-stdlib`, `aptos-stdlib`, `aptos-framework` and `aptos-trading` verify", with 56 test regressions listed as "Known red", and an open soundness issue (#20966) in which a closure that writes memory passed to a frame-less parameter lets Verex accept a false "unchanged" claim. Proof files `foo.proof.lean` sit beside Move sources with a working editor InfoView. Status: experimental.

## Testing as evidence

| Tool | What it checks |
| --- | --- |
| `#[test]`, `#[test_only]`, `#[expected_failure(abort_code = …, location = …)]` | Unit tests; failures can name `arithmetic_error`, `out_of_gas`, `vector_error` (Aptos) |
| `test_scenario` (Sui) | Multi-transaction tests with different senders (`scenario.next_tx(attacker)`) |
| `aptos move test --coverage`, `sui move test --coverage` | Bytecode coverage |
| Gas profiling | Cost regressions |
| Withheld mutants (inference paper) | Whether a spec is complete, not just true |

## The bytecode verifier as a second line

### What it checks

The legacy `move-language/move` verifier has these passes (file names): bounds checks, duplication, signatures, instantiation loops, recursive struct definitions, ability field requirements, friends, dependencies and cyclic dependencies, constants, instruction consistency, control flow, stack usage, type safety, locals safety, reference safety, `acquires` list, limits, and a metering budget. Sui adds `struct_with_key`, `id_leak`, `global_storage_access` (forbids Aptos storage instructions), `private_generics` (internal transfer rule), `one_time_witness`, `entry_points`, `tx_context_restrictions`.

The verifier's errors are VM status codes rather than source diagnostics, e.g. **(real, `move-core/types/src/vm_status.rs`)**

```rust
POP_WITHOUT_DROP_ABILITY = 1023,
STLOC_UNSAFE_TO_DESTROY_ERROR = 1028,
UNSAFE_RET_LOCAL_OR_RESOURCE_STILL_BORROWED = 1029,
READREF_WITHOUT_COPY_ABILITY = 1050,
WRITEREF_WITHOUT_DROP_ABILITY = 1053,
GLOBAL_REFERENCE_ERROR = 1074,
UNSAFE_RET_UNUSED_VALUES_WITHOUT_DROP = 1088,
```

The borrow analysis is intraprocedural and fast: about 1.2–1.3 thousand bytecode instructions per millisecond on a 2.4 GHz laptop, single-threaded ([Borrow Checker paper](#sources), Fig. 2).

### Trust

| Component | In the TCB for safety? | For proofs? |
| --- | --- | --- |
| Source compiler | No (2019 goal, achieved) | Yes: the prover verifies the compiler's bytecode against source specs; Verex works on the typed AST instead |
| Bytecode verifier | Yes | Assumed |
| VM interpreter, loader, caches, natives | Yes | Natives modelled in the Boogie prelude |
| Boogie, Z3/cvc5, the prelude | — | Yes; no proof certificates |
| `[abstract]`, axioms, `assume [trusted]`, `pragma verify = false` | — | Yes, by the author |

The 2020 resource-safety theorem is proved for a semantics with dynamic checks; "we … leave formalization of the bytecode verifier to future work." The 2022 borrow-checker paper proves its analysis sound for a formalized subset.

### Verifier and VM bugs

| Bug | Effect | Source |
| --- | --- | --- |
| Control-flow-graph construction flaw (2023) | Locals safety, reference safety and Sui's ID-leak check could be bypassed; a value without `drop` could be discarded | Zellic, found in a pre-mainnet audit of Sui's verifier; Starcoin patched 2023-04-05, Aptos 2023-04-10; disclosed 2023-05-16 |
| VM type-cache confusion (2026) | A recycled struct-name index resolved to the wrong struct, aligning an attacker's struct with a victim's resource | Hexens, reported 2026-02-25, disclosed July 2026; Aptos only |
| Reachable `assert!` in reference-safety analysis | Node panic (availability) | CertiK write-up (not read in full) |

Both serious bugs were in implementation code around the type system, not in the type system. Neither verifier nor VM is formally verified.

## What verification did and did not catch

| Incident | Root cause | Would the type system catch it? | Would specs catch it? |
| --- | --- | --- | --- |
| Cetus, Sui, 2025-05-22, about $223M (about $162M frozen) | Wrong mask in `checked_shlw`; `<<` loses bits silently | No | Yes, given a spec: Certora's one-line property fails with a counterexample on the original and on the first patch |
| Aftermath Finance, 2026-04-29, about $1.14M | Signed fee encoded in `u256` | No (Sui has no signed types) | Yes with a "fee is non-negative" property (modelled) |
| Typus Finance, 2025-10-15, about $3.44M | Oracle update function with no caller check, outside audit scope | No | Only if someone writes "a price update that succeeds was sent by the updater" |
| Scallop, 2026-04-26, about $142,500 | One function missed a pool-id check between two arguments | No: "Move checks each argument's type, not how two arguments relate" | Yes with a relational property |
| Nemo, 2025-09-07, about $2.59M | Unaudited code shipped by a single-key upgrade | No | Not without a spec of the new code |
| Suilend (findings, not exploits) | Double rounding; liquidation bonus raising the ratio | No | Found by formal verification (Certora) |

(Rows from Certora's November 2026 post; amounts as reported there.)

The pattern: abilities and module privacy removed the asset-duplication and reentrancy classes that dominate EVM incidents, but every loss above is a value-level or authorization property that no type in Move expresses, and every one was in code without a spec.

## Comparison

| | Move Prover | Dafny ([dafny](../dafny/overview.md)) | Lean 4 ([lean4](../lean4/verification.md)) | Rust verifiers (Verus, Creusot, Prusti) |
| --- | --- | --- | --- | --- |
| Program language | The production language | Its own | Encode the program in the logic | Rust |
| Heap model | None; storage map + eliminated references | Dynamic frames | Monads | Ownership + ghost permissions or prophecies |
| Automation | SMT only, plus 2.4 hints and lemmas | SMT + hints, lemmas | Tactics, `grind`, kernel | SMT |
| Proof objects | None | None | Kernel terms | None |
| Exact errors | `aborts_if` biconditional | `requires` | n/a | `requires` |
| Higher-order effectful functions | Yes (2026: behavioral predicates, state labels) | Functions can't modify state | Yes, via monads | Verus: spec closures |

## Options a new language could take

| Option | Gain | Cost |
| --- | --- | --- |
| Make references unstorable so the prover can delete them | No aliasing in VCs; prophecies or write-back suffice | Expressiveness (see [memory.md](memory.md#17-what-it-costs-the-programmer)) |
| Exact error specs (`aborts_if` iff), with partial as an explicit opt-out | Error rows become verified, not just declared | Verbose; teams flip the pragma |
| Invariants per module, proved within a cluster | Open-world safety: new modules can't break proven invariants | Requires strong encapsulation (Move 2.4 visibility weakens it) |
| Monomorphize before SMT | Many-sorted logic, fewer timeouts | Instantiation explosion; type-indexed storage needs extra instances |
| Invariants checked after every relevant instruction, suspendable | Invariants available "almost everywhere" for other proofs | Suspension pragmas are subtle |
| Record trust per escape (`assume [trusted]`, `[abstract]`, axioms) | Auditable | Move does not aggregate them into a per-theorem report like Lean's `#print axioms` |
| SMT first, Lean behind it (Verex, Sui Prover) | Hard obligations get kernel-checked proofs | Two backends, two semantics to keep in sync; Verex soundness issue shows the risk |
| Agent + WP inference with mutant-based acceptance | Specs at lower cost; completeness measured | Loop invariants and permutation arguments remain the hard part |

## Sources

- Aptos Move Book: [spec-lang](https://aptos-labs.github.io/move-book/spec-lang.html), [spec-compositional](https://aptos-labs.github.io/move-book/spec-compositional.html), [spec-proofs](https://aptos-labs.github.io/move-book/spec-proofs.html), [prover-guide](https://aptos-labs.github.io/move-book/prover-guide.html), [unit-testing](https://aptos-labs.github.io/move-book/unit-testing.html) (all read in full)
- Move Prover source and notes, `aptos-core/third_party/move/move-prover/`: `README.md`, `CLAUDE.md` (architecture, processor list, options), `doc/dev/prophecies/prophecy_model.md` (prophecy model, status, benchmark), `src/verex.rs` (Lean backend): https://github.com/aptos-labs/aptos-core/tree/main/third_party/move/move-prover
- TACAS 2022, "Fast and Reliable Formal Verification of Smart Contracts with the Move Prover" (LaTeX source in `doc/paper21/`: intro, move, design, analysis): reference elimination, invariant injection, monomorphization, numbers
- [2605.10007](https://arxiv.org/abs/2605.10007), "Formal Verification of Imperative First-Class Functions in Move" (LaTeX `doc/higher-order-paper-26/`: intro, move, conclusion, one-pager)
- [2605.10005](https://arxiv.org/abs/2605.10005), "Combining Mechanical and Agentic Specification Inference for Move" (LaTeX `doc/inference-paper-26/v2/`: intro, evaluation, skills)
- `aptos-framework/sources/coin.spec.move` (2026-12): https://github.com/aptos-labs/aptos-core/blob/main/aptos-move/framework/aptos-framework/sources/coin.spec.move
- Verex PRs and issue: https://github.com/aptos-labs/aptos-core/pull/20746, https://github.com/aptos-labs/aptos-core/pull/20862, https://github.com/aptos-labs/aptos-core/issues/20966
- Sui Prover README, CHANGELOG_2025-2026, `skills/sui-prover/SKILL.md`: https://github.com/asymptotic-code/sui-prover
- Certora, "Sui Move Security: What the Language Guarantees and What It Misses" (2026-11-12): https://www.certora.com/blog/sui-move-security-language-guarantees-misses
- [Resources paper](https://arxiv.org/abs/2004.05106) (theorem; verifier unformalized), [Borrow Checker paper](https://arxiv.org/abs/2205.05181) (proved properties, speed)
- [2019 whitepaper](https://diem-developers-components.netlify.app/papers/diem-move-a-language-with-programmable-resources/2020-05-26.pdf) (compiler outside the TCB, verifiability goals)
- Verifier passes: `move-language/move/language/move-bytecode-verifier/src/` and `MystenLabs/sui/sui-execution/latest/sui-verifier/src/` (file listings); status codes `move-core/types/src/vm_status.rs`
- Zellic 2023 verifier bug: https://www.zellic.io/blog/the-billion-dollar-move-bug/ (via search summary; page fetch failed). Hexens 2026: https://hexens.io/research and press coverage (secondary)
- MSG, "Agentic Specification Generator for Move Programs" (abstract only): https://arxiv.org/abs/2509.24515
