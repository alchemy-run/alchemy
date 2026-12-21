# Move

> A small, statically typed language for programs that hold assets in shared, durable storage. It is built around one idea: a programmer-defined type can be **linear** (its values can be neither copied nor silently thrown away), so an asset can only be moved around until the module that defined it destroys it.

Created at Facebook/Novi for Diem (Libra), 2018–2019 · first public release 2019; current as of 2026-12-20: Aptos Move language 2.4 (Aptos CLI v9.7.0) and Sui Move 2024 edition (Sui v1.86.1) · runs only on the Move VM inside a blockchain node (Aptos, Sui and smaller chains) · in production on two mainnets; the two dialects are actively developed and drifting apart.

Snippets are labelled **(real)** (copied or lightly abridged from the cited source; trailing comments are sometimes ours) or **(sketch)** (written for this page from documented forms, never compiled). Nothing was compiled or run. Sui Move syntax uses `public struct` and `let mut`; Aptos Move uses `struct` and `let`. Back to [README](../../README.md); the research assessment is [assessment.md](assessment.md).

## The pitch in one program

A flash loan on Sui: the bank lends coins inside a transaction, and the type system guarantees they come back before the transaction ends.

```move
// (real core: Sui Move Book, "Entry Functions"; module header and `Bank` declaration are sketch)
module bank::flash;

use sui::balance::Balance;
use sui::sui::SUI;

/// An object in chain storage: `key` makes it storable at the top level.
public struct Bank has key { id: UID, holdings: Balance<SUI> }

/// A hot potato: no `store`, no `drop`. Once issued, the transaction
/// cannot succeed until it is destroyed by calling `repay`.
public struct Loan { amount: u64 }

public fun issue(bank: &mut Bank, amount: u64): (Balance<SUI>, Loan) {
    assert!(bank.holdings.value() >= amount);
    let loaned = bank.holdings.split(amount);     // `Balance` is linear too: no copy, no drop
    (loaned, Loan { amount })                     // only this module can build a `Loan`
}

public fun repay(bank: &mut Bank, loan: Loan, repayment: Balance<SUI>) {
    let Loan { amount } = loan;                   // ...and only this module can unpack one
    assert!(repayment.value() == amount);         // failure aborts: every write is rolled back
    bank.holdings.join(repayment);
}
```

A borrower in another module who takes the money and forgets to repay does not compile, because `Loan` has no `drop` (real error text from the Move compiler tests, shown for a struct `R` with no abilities):

```
error[E06001]: unused value without 'drop'
  │             The local variable 'r' still contains a value. The value does not have the 'drop' ability and must be consumed before the function returns
```

Nothing here is a library feature or a runtime check. `Loan` has no abilities, so the type system forces every value of it to be consumed exactly once, and only `repay` can consume it. `Balance<SUI>` cannot be duplicated or dropped, so money is conserved by typing. The same check runs again on the bytecode, on chain, before the module is accepted, so a hand-written bytecode borrower cannot skip it either. In most languages "you must pay this back" is a convention, a runtime assertion, or an audit finding.

## What makes it different

### Four abilities decide what a value may do

Every struct declares which of `copy`, `drop`, `store` and `key` it has. With none it is linear; `copy` alone even makes it *relevant* (must be used, may be duplicated). Generic structs get only the abilities their type arguments allow. See [type-system.md](type-system.md#abilities-the-substructural-core).

```move
// (real, Aptos Move Book, "Generics and Type Abilities" and "Structs, Resources, and Enums")
struct Ignorable has drop { f: u64 }                 // affine: may be discarded, not copied
struct Pair has copy, drop, store { x: u64, y: u64 } // plain data
struct Coin has store { value: u64 }                 // linear, but may live inside stored data
struct Counter has key { i: u64 }                    // may be a root of global storage
struct Cup<T> has copy, drop, store { item: T }      // Cup<signer> has only `drop`

fun copying_resource() {
    let foo = Foo { x: 100 };                         // struct Foo { x: u64 }: no abilities
    let foo_copy = copy foo;  // error! 'copy'-ing requires the 'copy' ability
}
```

What it rejected: `error[E05001]: ability constraint not satisfied … Cannot ignore values without the 'drop' ability. The value must be used` for a bare `R{};` statement (real, compiler test `seq_cannot_ignore_resource`).

### Only the declaring module may create, open or destroy its types

Types are visible everywhere; packing, unpacking and field access are not. That turns a module's local invariants into global ones: no other code can mint a `Coin` or read its `value` field.

```move
// (real, Aptos Move Book, "Privileged Struct Operations")
module 0x2::n {
  use 0x2::m;
  fun f1(foo: m::Foo) {
    let x = foo.x;
    //      ^ error! cannot access fields of `foo` here
  }
}
```

The compiler and the on-chain verifier both reject it. The 2020 resource-safety theorem states the consequence: the resources after a run are those before, plus those packed and minus those unpacked inside their own modules. Aptos Move 2.4 lets non-`key` types opt out with `public struct` (see [type-system.md](type-system.md#move-24-visibility-modifiers-weaken-the-guarantee)).

### Obligations are values: the hot potato

A value with no abilities returned alongside something borrowed is a must-complete protocol, checked statically. Sui uses it for flash loans, borrowing from containers, and package upgrades.

```move
// (real, Sui Move Book, "Hot Potato", book::container_borrow)
public struct Promise { id: ID, container_id: ID }

public fun borrow_val<T: key + store>(container: &mut Container<T>): (T, Promise) {
    let value = container.value.extract();
    let id = object::id(&value);
    (value, Promise { id, container_id: object::id(container) })
}

public fun return_val<T: key + store>(container: &mut Container<T>, value: T, promise: Promise) {
    let Promise { id, container_id } = promise;
    assert!(object::id(container) == container_id, ENotCorrectContainer);
    assert!(object::id(&value) == id, ENotCorrectValue);
    container.value.fill(value);
}
```

The type system rejects any transaction path that takes the item and drops the `Promise`; the `assert!`s check the relation between the two arguments, which types cannot express.

### Authority is a value you hold

A **capability** is an object only its module can mint; holding or borrowing one proves permission. A **witness** is a value of a type only one module can construct, passed in to prove who is calling. Sui's **one-time witness** is a witness the runtime creates exactly once, at publish.

```move
// (real, Sui Move Book sample, "Storage Functions")
public struct Config has key { id: UID, message: String }

public fun create_and_freeze(_: &AdminCap, message: String, ctx: &mut TxContext) {
    let config = Config { id: object::new(ctx), message };
    transfer::freeze_object(config);      // now immutable and readable by everyone
}
```

The signature is the access-control policy: no `&AdminCap`, no call. It is only as strong as the cap's own abilities: "An `AdminCap` must never be frozen" (Sui Move Book). See [type-system.md](type-system.md#capabilities-witnesses-and-hot-potatoes).

### Storage is typed, and the two dialects model it differently

Aptos keeps the original model, a map from `(address, type)` to one value, with storage instructions private to the type's module. Sui replaces it with **objects**: structs with `key` whose first field is `id: UID`, owned by an address, shared, frozen or owned by another object. See [storage.md](storage.md).

```move
// (real, Aptos Move Book, "Global Storage" and "Index Notation for Storage Operators")
struct Counter has key { i: u64 }

public fun publish(account: &signer, i: u64) {
    move_to(account, Counter { i })      // aborts if this account already holds a Counter
}
public fun increment(addr: address) acquires Counter {
    Counter[addr].i += 1;                // index notation (2.0) and compound assignment (2.1)
}
```

```move
// (real, Sui Move Book, "Storage Functions")
public fun transfer<T: key>(obj: T, recipient: address);                // only T's own module
public fun public_transfer<T: key + store>(obj: T, recipient: address); // anyone, if T has store
```

On Sui `store` therefore means "the owner can move this without the module's help"; a `key`-only object is soulbound unless the module says otherwise.

### References are temporary paths, never data

`&T` and `&mut T` cannot be stored in structs or storage, cannot be returned from global storage, and need no lifetime annotations. Every value is a tree, so every value serializes, and the prover can replace references by values. See [memory.md](memory.md#5-aliasing-sharing-and-mutation).

```move
// (real, Aptos Move Book, "References")
struct Coin {}                     // no drop
fun destroy_resource_via_ref_bad(ten_coins: Coin, c: Coin) {
    let ref = &mut ten_coins;
    *ref = c;                      // not allowed--would destroy 10 coins!
}
```

The borrow checker also rejects returning a borrow of a local: `error[E07004]: invalid return of locally borrowed state … Local variable 's1' is still being borrowed` (real, compiler test).

### Errors are aborts, and the transaction is the handler

There are no exceptions to catch. `abort`, a failed `assert!`, overflow, a cast that does not fit, or a missing resource ends the transaction and reverts every write it made, which is also why a linear value left in a local on abort is never lost.

```move
// (real, Aptos Move Book, "Abort and Assert", 2.4 forms)
assert!(balance >= amount, b"insufficient balance");
assert!(idx < len, b"index {} out of bounds for vector of length {}", idx, len);
assert_eq!(actual, expected);

// (real, Sui Move Reference, "Clever Errors")
#[error]
const EIsThree: vector<u8> = b"The value is three";
public fun double_except_three(x: u64): u64 { assert!(x != 3, EIsThree); x * x }
```

All arithmetic is checked, except shifts, which drop bits silently; that gap is behind the largest Move exploit so far (Cetus, about $223M, see [verification.md](verification.md#what-verification-did-and-did-not-catch)).

### Specifications sit next to the code, and a prover checks them

The Move Specification Language (MSL) adds `spec` blocks with preconditions, postconditions, abort conditions, frames and invariants. The Move Prover translates them to Boogie and SMT (Z3 or cvc5). `aborts_if` is a biconditional: an abort the spec does not list is a verification failure.

```move
// (real, Aptos Move Book, "Move Prover User Guide")
module 0x42::counter {
    struct Counter has key { value: u8 }

    public fun increment(a: address) acquires Counter {
        Counter[a].value = Counter[a].value + 1;
    }

    spec increment {
        aborts_if !exists<Counter>(a);
        ensures global<Counter>(a).value == old(global<Counter>(a)).value + 1;
    }
}
```

```
error: abort not covered by any of the `aborts_if` clauses
 7 │       Counter[a].value = Counter[a].value + 1;
   │                                            - abort happened here
```

The prover found the `u8` overflow the spec forgot. Aptos 2.4 adds proof blocks, lemmas and specs for function values; Sui uses separate provers (Asymptotic's Sui Prover, Certora). See [verification.md](verification.md#the-specification-language).

### Higher-order code: macros on Sui, function values on Aptos

The 2019 design banned dynamic dispatch. Sui still has no runtime closures; it has typed, hygienic `macro fun`s expanded at the call site. Aptos 2.2 added function values whose type carries abilities, so a closure capturing a linear value can be called only once.

```move
// (real, Sui Move Reference, "Macro Functions")
macro fun map<$T, $U>($v: vector<$T>, $f: |$T| -> $U): vector<$U> { /* … */ }
let doubled: vector<u64> = map!(v, |x| 2 * x);
let sum = v.fold!(0, |acc, n| acc + n);         // stdlib macros are the idiomatic loop

// (real, Aptos Move Book, "Function Values")
let f: |u64|bool has copy = |x| x > 0;
struct S(u64);                                  // cannot be copied or dropped
let s = S(1);
let add = |y| { let S(x) = s; x + y };          // captures s: `add` is linear, callable once
```

Dynamic dispatch brought reentrancy back on Aptos; the VM answers with a runtime lock on the re-entered module's resources (see [effects.md](effects.md#reentrancy-and-the-module-lock)).

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| Assets that cannot be duplicated or lost by accident | Abilities make user types linear by default; destruction is module-private | `has copy, drop` on every plain-data struct; a `destroy_*` function for every linear type |
| Access control in signatures | Capabilities, witnesses and `&signer` are unforgeable values | Authority is only as strong as the abilities on the cap; relational checks still need `assert!` |
| Safety that does not trust the compiler | The bytecode verifier re-checks types, abilities and borrows at publish | Verifier and VM bugs are critical (Zellic 2023, Hexens 2026) |
| Atomic failure with no cleanup code | Aborts revert the whole transaction | No way to catch or recover from an error inside a transaction |
| Borrow checking without lifetimes | References are second-class and never stored | No stored views, iterators or parent pointers; graphs use ids or tables |
| Formal proofs on production code | MSL and the Move Prover, made tractable by alias-free references and type-indexed storage | Specs are a second language; SMT timeouts need engineering; many teams use partial abort specs |
| Parallel execution (Sui) | Owned objects declare who may touch them | Developers choose owned vs shared vs frozen up front |

## Where it falls short

- Types say nothing about values: every exploit in Certora's 2026 list was an arithmetic or authorization bug no type expresses ([verification.md](verification.md#what-verification-did-and-did-not-catch)).
- `<<` loses bits silently and Sui has no signed integers or floats ([type-system.md](type-system.md#numbers-and-text)).
- No traits or type classes; ad-hoc polymorphism needs macros or inlining ([type-system.md](type-system.md#generics-constraints-and-the-absence-of-traits)).
- Sui's `object::delete` can orphan dynamic fields: linear data lost without its module's consent ([storage.md](storage.md#dynamic-fields-and-orphans)).
- No heap, no recursive types, no stored references; trees and graphs become vectors of indices ([memory.md](memory.md#17-what-it-costs-the-programmer)).
- One target only, the Move VM; no native, Wasm or JavaScript backend ([runtime.md](runtime.md#targets)).
- Two dialects with different syntax, storage models and provers; code does not port between them ([tooling.md](tooling.md#stability-policy)).
- The specification language is still described as "evolving" and the Lean backends are experimental ([verification.md](verification.md#lean-backends)).

## Try reading this

**(sketch, Aptos Move 2.4; every form is from the Aptos Move Book)** A per-account vault with an enum state, a storage resource, an event, an abort message, a spec and a unit test.

```move
module vault_addr::vault {
    use std::signer;
    use aptos_framework::event;

    /// The vault is either open or locked until a given epoch.
    enum State has copy, drop, store {
        Open,
        Locked { until: u64 },
    }

    struct Vault has key {
        balance: u64,
        state: State,
    }

    #[event]
    struct Deposited has drop, store { owner: address, amount: u64 }

    const E_NO_VAULT: u64 = 1;

    public entry fun create(owner: &signer) {
        move_to(owner, Vault { balance: 0, state: State::Open });
    }

    public entry fun deposit(owner: &signer, amount: u64) acquires Vault {
        let addr = signer::address_of(owner);
        assert!(exists<Vault>(addr), E_NO_VAULT);
        let v = &mut Vault[addr];
        v.balance += amount;                       // aborts on overflow
        event::emit(Deposited { owner: addr, amount });
    }

    public fun withdraw(owner: &signer, amount: u64, now: u64): u64 acquires Vault {
        let v = &mut Vault[signer::address_of(owner)];
        match (&v.state) {
            State::Locked { until } if (now < *until) => abort b"vault is locked",
            _ => {},
        };
        assert!(v.balance >= amount, b"need {} but have {}", amount, v.balance);
        v.balance -= amount;
        amount
    }

    spec deposit {
        let addr = signer::address_of(owner);
        aborts_if !exists<Vault>(addr);
        aborts_if global<Vault>(addr).balance + amount > MAX_U64;
        ensures global<Vault>(addr).balance == old(global<Vault>(addr).balance) + amount;
    }

    #[test(owner = @0xA11CE)]
    fun deposit_then_withdraw(owner: signer) acquires Vault {
        create(&owner);
        deposit(&owner, 10);
        assert_eq!(withdraw(&owner, 4, 0), 4);
        assert_eq!(Vault[@0xA11CE].balance, 6);
    }
}
```

## Where to go next

| Page | What it answers |
| --- | --- |
| [syntax.md](syntax.md) | Every construct of Aptos Move 2.4 and Sui Move 2024, with the Move Specification Language |
| [assessment.md](assessment.md) | Status, history, core ideas, positioning, options for a new language, sources |
| [type-system.md](type-system.md) | Integers, structs and enums, the four abilities, references, module authority, generics, capabilities, function values, soundness holes |
| [memory.md](memory.md) | No heap; values as trees; who destroys a value and when; closures; what can still go wrong; six Rosetta tasks |
| [effects.md](effects.md) | Aborts and codes, transactions and PTBs, hot potatoes as obligations, gas, determinism, parallel execution, reentrancy |
| [verification.md](verification.md) | MSL, the prover pipeline, proofs and lemmas, higher-order specs, agentic spec inference, the bytecode verifier, incidents |
| [metaprogramming.md](metaprogramming.md) | Sui macros, Aptos inline functions, attributes and modes, type reflection, `std::reflect`, code as data on chain |
| [runtime.md](runtime.md) | Compiler pipeline, bytecode, VM, gas metering, BCS, closure serialization, MonoMove |
| [tooling.md](tooling.md) | CLIs, packages and named addresses, publishing as a checked deploy, tests, editors, agent integrations, stability |
| [storage.md](storage.md) | Aptos global storage vs Sui objects, ownership states, dynamic fields, upgrades and compatibility rules |
