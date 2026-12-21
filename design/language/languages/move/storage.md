# Move: durable state and upgrades

Extra page. Move programs have no heap; the only memory that outlives a transaction is chain storage, and the type system decides what may enter it (`store`, `key`) and who may move it around. The two dialects disagree about what storage is. Aptos keeps the original Diem model: a map from `(address, type)` to one value, manipulated by five instructions private to the type's module, with an "object" library built on top. Sui replaces it with **objects**: values with a unique id, an owner tracked by the runtime, and five ownership states that also decide how transactions are scheduled. Both chains let code be upgraded under compatibility rules that freeze data layouts, which makes Move a large-scale experiment in versioned durable types. This page is here because Alchemy's resources are also durable, typed, owned, and upgraded in place. Back to [overview](overview.md).

Snippets are **(real)** (copied or lightly abridged; trailing comments sometimes ours) or **(sketch)**.

## Aptos global storage

"The purpose of Move programs is to read from and write to tree-shaped persistent global storage. Programs cannot access the filesystem, network, or any other data outside of this tree" (Aptos Move Book, "Global Storage").

```move
// (real, Aptos Move Book, pseudocode)
struct GlobalStorage {
  resources: Map<(address, ResourceType), ResourceValue>,
  modules: Map<(address, ModuleName), ModuleBytecode>
}
```

| Operation | Aborts if |
| --- | --- |
| `move_to<T>(&signer, T)` | "`signer.address` already holds a `T`" |
| `move_from<T>(address): T` | "`address` does not hold a `T`" |
| `borrow_global_mut<T>(address): &mut T` | "`address` does not hold a `T`" |
| `borrow_global<T>(address): &T` | same |
| `exists<T>(address): bool` | Never |

Each operation "is parameterized by a type `T` with the `key` ability. However, each type `T` _must be declared in the current module_." Publishing needs the account's `signer`, so nobody can put a resource into someone else's account without their signature. Since 2.0 there is index syntax: `&mut T[addr]`, `T[addr].field = x`.

Generics index storage: `borrow_global<Coin<T>>(addr)` reads a different cell for every `T`. The book calls this "storage polymorphism".

### Aptos objects

Aptos builds an object model as a library on top of global storage: an object is an address whose resources are created through a `ConstructorRef` that "cannot be stored. It is destroyed at the end of the transaction used to create the Object, so any other `Ref`s **must** be" generated then (Aptos docs, "Creating Objects"). `TransferRef`, `DeleteRef`, `ExtendRef` are capabilities generated once, at construction.

```move
// (real, Aptos docs, "Building with Objects", abridged)
entry fun create_and_transfer(caller: &signer, destination: address) {
  let caller_address = signer::address_of(caller);
  let constructor_ref = object::create_object(caller_address);
  let object_signer = object::generate_signer(&constructor_ref);
  move_to(&object_signer, MyStruct1 { message: string::utf8(b"hello") });
  let object = object::object_from_constructor_ref<ObjectCore>(&constructor_ref);
  object::transfer(caller, object, destination);
}
```

Leaking a `ConstructorRef` from a public function is a listed vulnerability: whoever holds it can generate the other refs (Aptos security guidelines, "ConstructorRef leak").

## Sui objects

"Objects [are] the only way to store data in Sui" (Sui Move Reference). An object is a struct with `key` whose first field is `id: UID`. The runtime records its owner, a version number (incremented on every write, used against replay) and a digest.

```move
// (real, Sui Move Book, "What is an Object?")
public struct Hero has key {
    id: UID,
    level: u8,
}
```

### Ownership states

| State | Who can use it | Execution path | Entered by |
| --- | --- | --- | --- |
| Address-owned | Only the owner, by value or reference | "Fast path": no consensus ordering | `transfer` / `public_transfer` |
| Shared | Anyone, by `&mut` | Consensus, ordered per object | `share_object`, only "an object created in the same transaction" |
| Immutable (frozen) | Anyone, by `&` | Fast path | `freeze_object`; "permanent" |
| Object-owned | Through its parent | Parent's path | Dynamic fields, transfer-to-object |
| Party | Owner, but ordered by consensus | Consensus | `party_transfer` (newest) |

(rows assembled from the Sui Move Book chapters "Ownership", "Fast Path and Consensus" and "Storage Functions")

### Internal vs public transfer

Each storage function has an internal form (only the module defining `T`) and a `public_` form that requires `store`. "These rules are enforced by a custom type system (bytecode verifier) rule in Sui." **(real, Sui Move Book, "Storage Functions")**

```move
/// Internal: can only be called in the module that defines `T`.
public fun transfer<T: key>(obj: T, recipient: address);

/// Public: callable from any module, but requires `T` to have `store`.
public fun public_transfer<T: key + store>(obj: T, recipient: address);
```

So `store` on a Sui object means "the owner can move it without the module's help". `key`-only objects are "soulbound" unless the module exposes a transfer function.

### Rules the verifier and runtime add

| Rule | Checked by |
| --- | --- |
| First field is `id: UID`; `UID` only from `object::new(ctx)` | Sui bytecode verifier (`struct_with_key_verifier`, ID-leak verifier) |
| Internal transfer only in the defining module | Sui verifier (`private_generics_verifier`) |
| No Aptos-style `move_to`/`borrow_global` | Sui verifier (`global_storage_access_verifier`) |
| Only a freshly created object can be shared | Runtime abort `ESharedNonNewObject` |
| "A shared object taken by value must be deleted in the same transaction" | Runtime |
| One-time witness: shape and single instantiation | Verifier + `is_one_time_witness` |

### Dynamic fields and orphans

Objects can grow beyond their struct through **dynamic fields**: values attached to a `UID` under a name. Deleting the parent does not delete them. **(real, Sui Move Book sample, `dynamic-fields.move`)**

```move
let hat = Hat { id: object::new(ctx), color: 0xFF0000 };
let mut character = Character { id: object::new(ctx) };

// Attach a `Hat` via a `vector<u8>` name
df::add(&mut character.id, b"hat_key", hat);

// ! DO NOT do this in your code
// ! Danger - deleting the parent object
let Character { id } = character;
id.delete();

// ...`Hat` is now stuck in a limbo, it will never be accessible again
```

"Orphaned objects are not subject to the storage rebate, and the storage fees will remain unclaimed." The book recommends `Bag`/`Table`, which refuse to be destroyed while non-empty. This is the main way a linear value can be lost in Move without its module's consent (see [memory.md](memory.md#13-what-can-still-go-wrong)).

## Aptos vs Sui, side by side

| | Aptos | Sui |
| --- | --- | --- |
| Unit of storage | `(address, type)` cell; objects as a library | Object with `UID` |
| Identity | Address + type; objects have their own address | `UID`, fresh per object |
| Who may write | Module of `T`, with the account's `signer` for publishing | Owner (address-owned), anyone (shared), nobody (frozen), via parent (child) |
| Heterogeneous collections | Hard in original model; objects and tables help | Dynamic fields, `Bag`, `ObjectBag` |
| Transfer | Library operation (`object::transfer`, coin `transfer`) | Native, internal vs `public_` |
| Parallelism | Inferred at run time (Block-STM) | Declared: every transaction lists its input objects |
| References into storage | `&T`/`&mut T` borrowed from a cell, never returned | Object passed to an entry/public function by `&`, `&mut` or value |

"Original Move used account-based global storage … there was no native transfer operation, and heterogeneous collections were hard to manage. Sui redesigned storage around _objects_" (Sui Move Book, "Evolution of Move").

## Upgrades and compatibility

Code is data on chain, and upgrading it must not break the stored values of the types it defines.

### Aptos: upgrade in place, at the same address

**(real, Aptos Move Book, "Modules, Packages, and Imports")**

```toml
[package]
name = "MyApp"
version = "0.0.1"
upgrade_policy = "compatible"
```

| Policy | Rules |
| --- | --- |
| `compatible` | "All existing structs' fields cannot be updated"; "All public and entry functions cannot change their signature"; enums may only add variants at the end; "Existing abilities on a struct/enum type cannot be removed (but abilities can be added)" |
| `immutable` | "The code is not upgradeable" |

"The policy of a package on-chain can only get stronger, not weaker. Moreover, the policy of all dependencies of a package must be stronger or equal to the policy of the given package." Compatibility is checked when the publishing transaction runs; it aborts if incompatible. The book warns that "even compatible upgrades can have hazardous effects": a dependency can start aborting everywhere or cost more gas.

Aptos 2.2 adds `#[persistent]`: a non-public function whose signature is frozen like a public one, so that function values pointing at it can be stored.

### Sui: every upgrade is a new package

"An upgrade does not touch the published bytecode. Instead, it publishes the new version of the code at a _new address_ … **old versions of a package remain callable**" (Sui Move Book, "Package Upgrades"). Types keep the identity of the version that first defined them, which is why `std::type_name` distinguishes "defining ID" and "original ID".

Upgrade authority is an object, `UpgradeCap`, and the upgrade is a three-step protocol enforced with two hot potatoes:

> "`authorize_upgrade` takes the `UpgradeCap` and returns an `UpgradeTicket`; the `Upgrade` transaction command consumes the ticket … and returns an `UpgradeReceipt`; finally, `commit_upgrade` applies the receipt back to the `UpgradeCap`. Both the ticket and the receipt are hot potatoes - they cannot be stored or dropped, so an authorized upgrade cannot be left half-finished."

Policies narrow one way (compatible → additive → dependency-only), and deleting the cap makes the package immutable. Because old code stays callable, the state must carry its own version. **(real, Sui Move Book sample `package-upgrades.move`)**

```move
const VERSION: u8 = 2;
const EVersionMismatch: u64 = 0;

public struct Counter has key {
    id: UID,
    version: u8,
    value: u64,
}

public fun increment(counter: &mut Counter) {
    assert!(counter.version == VERSION, EVersionMismatch);
    counter.value = counter.value + 1;
}

public fun migrate(counter: &mut Counter, _: &AdminCap) {
    assert!(counter.version < VERSION, ENotUpgrade);
    counter.version = VERSION;
}
```

Nothing forces every function to perform that check. Certora lists "Old package versions that still accept calls" as a property class the language misses, related to the Nemo (2025-09-07, about $2.59M) and Scallop incidents (Certora, Nov 2026).

## What this offers a language for infrastructure

| Move mechanism | Analogue in an infrastructure language | Trade-off |
| --- | --- | --- |
| `key`/`store` abilities decide what may be persisted | A type-level "durable" marker for values that may be stored in state or shipped to a runtime | Needs every component type to opt in (`store` is required of all fields) |
| Only the defining module may create/destroy durable values | A resource's provider is the only code that may create or delete it; least privilege by construction | Cross-module construction needs explicit APIs |
| Layout frozen after publish; enums grow only at the end | Schema evolution rules for stored state and for resource props/attrs, checked at deploy time | Field additions require new types or dynamic fields |
| Old code stays callable (Sui) | Old deployments of a function stay reachable | State must carry versions; checks are manual |
| Upgrade as a hot-potato protocol | Deploy plans as linear obligations: authorize → apply → commit in one unit | Protocol is visible only through abilities |
| Ownership states choose the execution path (Sui) | Owned vs shared resources choose locking/consensus strategy | Developers must design for it up front |

## Sources

- Aptos Move Book: [global-storage](https://aptos-labs.github.io/move-book/global-storage.html), [modules-and-packages](https://aptos-labs.github.io/move-book/modules-and-packages.html) (package upgrades, policies, compatibility rules), [structs-and-enums](https://aptos-labs.github.io/move-book/structs-and-enums.html) (enum upgrades, visibility upgradability), [functions](https://aptos-labs.github.io/move-book/functions.html) (`#[persistent]`)
- Aptos docs: [Building with Objects](https://aptos.dev/build/smart-contracts/objects), [Creating Objects](https://aptos.dev/build/smart-contracts/object/creating-objects), [The Move Language](https://aptos.dev/network/blockchain/move) (comparison table), [security guidelines](https://aptos.dev/build/smart-contracts/move-security-guidelines) (ConstructorRef leak)
- Sui Move Book: [evolution-of-move](https://move-book.com/object/evolution-of-move), [object-model](https://move-book.com/object/object-model), [ownership](https://move-book.com/object/ownership), [fast-path-and-consensus](https://move-book.com/object/fast-path-and-consensus), [storage-functions](https://move-book.com/storage/storage-functions), [dynamic-fields](https://move-book.com/programmability/dynamic-fields), [package-upgrades](https://move-book.com/programmability/package-upgrades), [type-reflection](https://move-book.com/move-basics/type-reflection); Move Reference [abilities/object](https://move-book.com/reference/abilities/object); samples `storage-functions.move`, `dynamic-fields.move`, `package-upgrades.move`
- Sui verifier passes (file names): https://github.com/MystenLabs/sui/tree/main/sui-execution/latest/sui-verifier/src
- Certora, "Sui Move Security" (Nov 2026; version-check gap, Nemo, Scallop): https://www.certora.com/blog/sui-move-security-language-guarantees-misses
