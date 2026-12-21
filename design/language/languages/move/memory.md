# Move: memory model

Move has **no heap** in the language. A value lives in a local variable of a call frame, on the VM's operand stack, or in chain storage, and every value is a **tree**: structs and vectors contain other values but never references, so there are no pointers, no sharing and no cycles. References (`&T`, `&mut T`) exist only as temporary paths into those trees and are checked by a **borrow checker** (a static analysis that tracks which references point into which value and rejects a write, move or return that would invalidate one), which runs on the source and again on the bytecode at publish time. Nothing is collected: a value disappears when its declaring module **unpacks** it, when a value whose type has `drop` goes out of scope or is overwritten, or when the transaction ends (everything not written to storage). Types without `drop` cannot disappear implicitly at all, which is how Move uses linearity for assets rather than for memory. Inside the VM implementation (Rust), containers are reference-counted cells so references can point into them; that counting is invisible to programs. Back to [overview](overview.md).

| | |
| --- | --- |
| Mechanism | Value semantics on tree-shaped data; abilities (`copy`, `drop`, `store`, `key`) as a substructural type system; borrow-checked second-class references; storage as the only durable memory |
| Decided at compile time or run time | Compile time in the source compiler, then again at publish time by the on-chain bytecode verifier. Run time: aborts (missing resource, overflow), gas, the reentrancy lock (Aptos) |
| GC? | No ("Move cannot utilize GC", [Borrow Checker paper](#sources), because of gas metering) |
| RC? | Not in the language. The Rust VMs implement containers as `Rc<RefCell<…>>` |
| Annotations the programmer writes | `has copy, drop, store, key` on every struct; `&`/`&mut`; optional `move`/`copy`; `phantom`; `acquires` (Aptos, optional since 2.2); function-type abilities (`\|u64\|u64 has copy`, Aptos) |
| What can go wrong at run time | Aborts (overflow, out-of-bounds, missing or duplicate resource), out of gas, size limits; storage that is never reclaimed (orphaned dynamic fields on Sui, data parked forever). Use-after-free, dangling references and implicit loss of linear values are ruled out statically, modulo verifier and VM bugs |

Snippets are **(real)** (copied or lightly abridged from the cited source; trailing comments are sometimes ours) or **(sketch)** (written for this page, never compiled). Nothing was compiled or run.

## 1. The model in one example

**(real, Aptos Move Book, "Structs, Resources, and Enums", "Example 1: Coin"; comments abridged)** A coin that can be stored but never copied or dropped.

```move
module 0x2::m {
  struct Coin has store {
    value: u64,
  }

  public fun withdraw(coin: &mut Coin, amount: u64): Coin {
    assert!(coin.value >= amount, 1000);
    coin.value = coin.value - amount;
    Coin { value: amount }
  }

  public fun deposit(coin: &mut Coin, other: Coin) {
    let Coin { value } = other;
    coin.value = coin.value + value;
  }

  public fun split(coin: Coin, amount: u64): (Coin, Coin) {
    let other = withdraw(&mut coin, amount);
    (coin, other)
  }

  public fun destroy_zero(coin: Coin) {
    let Coin { value } = coin;
    assert!(value == 0, 1001);
  }
}
```

| Value | Lives | Who destroys it, and when |
| --- | --- | --- |
| `coin` in `split` | A local of `split`'s frame (inside the VM: a container cell) | Nobody: it is moved out as the first result |
| `&mut coin` passed to `withdraw` | A reference value on the operand stack, a path to the local `coin` | Dropped when `withdraw` returns (references have `drop`) |
| `Coin { value: amount }` | Created in `withdraw`'s frame, returned on the operand stack | Moved into `split`'s local `other`, then out as the second result |
| `other` in `deposit` | Local of `deposit` | **Destroyed** by `let Coin { value } = other;`, an unpack legal only in module `m` |
| A `Coin` the caller forgets | — | Rejected: "unused value without 'drop'" (compile time, and `UNSAFE_RET_UNUSED_VALUES_WITHOUT_DROP` at publish time) |
| Everything, if `assert!` fails | — | The transaction aborts and "evaluates to the pre-state", so no `Coin` is lost |

Memory is "freed" in the implementation sense when frames are popped and the transaction's VM state is discarded. The program never sees that.

## 2. Where values live

There are exactly three places. **(real, [Borrow Checker paper](#sources), §2.1)**

> 1. **Procedure-local variables** Each procedure frame in the call stack has a fixed set of local variables …
> 2. **Shared operand stack** All procedures in the call stack share a single operand stack that can store both values and references …
> 3. **Global storage** Move has no global variables, no heap, and cannot access the filesystem or network. However, programs can access persistent data by reading from and writing to shared global storage that persists across program executions.

| Place | Holds | Lifetime |
| --- | --- | --- |
| Locals of a frame | Values and references | Until the frame returns; non-`drop` values must be gone by then |
| Operand stack | Values and references in flight | Empty at the end of a successful transaction |
| Global storage (Aptos `(address, type)` cells; Sui objects) | `key` values and their `store` fields | Until `move_from` + unpack (Aptos) or object deletion (Sui); otherwise forever, paid for by storage gas |
| References | Paths into locals or storage | Never stored; end before their root does |

"Values are Tree-Shaped. … Both records and vectors can store primitive values, and other records/vectors, but not references. Global storage can hold records, but not references. This ensures that non-reference values and the global storage are always tree-shaped" (Borrow Checker paper).

### Boxed vs unboxed

The language has no boxing, no layout control, and no value/reference type distinction: every struct and vector is a value. In the implementation, primitives are inline in the value enum and containers are heap cells. **(real, `move-language/move`, `move-vm/types/src/values/values_impl.rs`)**

```rust
enum ValueImpl {
    Invalid,
    U8(u8), U16(u16), U32(u32), U64(u64), U128(u128), U256(u256::U256),
    Bool(bool),
    Address(AccountAddress),
    Container(Container),
    ContainerRef(ContainerRef),
    IndexedRef(IndexedRef),
}

/// Except when not owned by the VM stack, a container always lives inside an Rc<RefCell<>>,
/// making it possible to be shared by references.
enum Container {
    Locals(Rc<RefCell<Vec<ValueImpl>>>),
    Vec(Rc<RefCell<Vec<ValueImpl>>>),
    Struct(Rc<RefCell<Vec<ValueImpl>>>),
    VecU8(Rc<RefCell<Vec<u8>>>),
    // ... specialized vectors for each primitive
}
```

Aptos's current VM still wraps containers in `Rc<RefCell<Vec<Value>>>` (`NestedValues`, with a custom `Drop` that "drains a deeply-nested" value to avoid recursion). Sui's rewritten VM boxes large integers (`U128(Box<u128>)`), uses `MemBox<T>(Rc<RefCell<T>>)` for container slots, and arenas for loaded code.

Storage is serialized (BCS) at rest and deserialized into VM values when a transaction reads it. Sui caps an object at 256 KB and a transaction at 128 KB; larger data goes into dynamic fields (Sui Move Book, "Building Against Limits").

## 3. Who frees, and when

The language has no destructor and no free. A value stops existing in one of four ways.

| Event | Allowed for | What happens |
| --- | --- | --- |
| Unpack `let S { f1, f2 } = s;` | Any `S`, but only inside the module that declares `S` | The struct is gone; its fields become locals (and must themselves be consumed) |
| Implicit drop: end of scope, `e;`, `_ = e`, `x = new` over a live `x`, `*r = v` | Types with `drop` | Nothing to run; the value is discarded |
| Move into storage: `move_to`, `transfer`, `share_object`, `freeze_object`, wrapping in a stored object | `key` (top level) and `store` (inside) | Persisted, not freed |
| Transaction end | Everything not in storage | The VM state is discarded; non-`drop` values cannot reach this point unconsumed |

The compiler inserts nothing for memory except `move`/`copy` choices (by abilities: "Any value with the `copy` ability is given a `copy` … Any other value is given a `move`", Aptos Move Book) and `freeze` where `&mut T` is used as `&T`. The VM pops frames on return; Rust drops the cells.

### Why no GC

**(real, [Borrow Checker paper](#sources), §1)** "Move cannot utilize GC for safe memory management. Like other blockchain languages, Move uses gas metering to provide a deterministic metric for execution cost of contracts. The gas cost of a program must closely track its execution time to avoid denial-of-service vulnerabilities. The unpredictable nature of GC does not mix well with the precise accounting required by gas metering."

### Cost per operation

| Operation | Cost |
| --- | --- |
| `move x` | Constant: the value is taken out of the local |
| `copy x` / `*r` of a `copy` type | A deep copy of the tree; gas is charged per abstract size (e.g. Aptos `copy_loc_per_abs_val_unit`) |
| Borrow (`&x`, `&mut x.f`) | Constant; a path |
| Reading storage | Deserialization, charged as storage read gas |
| Writing storage | Charged per byte; on Sui refunded as a "storage rebate" when the object is deleted |

The gas schedule makes the cost of copying visible: a function that copies a large `vector<u8>` pays for it.

## 4. Static vs runtime: what is checked when

| Property | When | By what |
| --- | --- | --- |
| No duplication of non-`copy` values | Compile time and publish time | Abilities: `copy` gates `CopyLoc` and `ReadRef` |
| No implicit loss of non-`drop` values | Compile time and publish time | Abilities: `drop` gates `Pop`, `StLoc` over a value, `WriteRef`, return with live locals |
| Only the declaring module packs, unpacks, reads fields | Compile time and publish time | Module-private instructions; Aptos 2.4 `public struct` relaxes it for non-`key` types |
| No dangling reference, no `&mut` alias | Compile time and publish time | Borrow checker on source; reference-safety pass on bytecode |
| No reference stored or returned from storage | Compile time and publish time | Type rules (`&T` has no `store`; return discipline) |
| Moving a value that still has references | Run time backstop | VM invariant check ("moving value … with dangling references") |
| Resource exists / doesn't exist at an address | Run time | `move_to` and `borrow_global` abort |
| Module re-entered while its resources are borrowed (Aptos function values) | Run time | Reentrancy lock: access aborts |
| Shared object taken by value is deleted or re-shared (Sui) | Run time | Sui runtime |
| A value with no `drop` left at the end of a Sui PTB | Run time (transaction fails) | Sui runtime |
| Arithmetic overflow, out-of-bounds index | Run time | Abort |
| Termination, memory bound | Run time | Gas, size limits |
| Storage eventually reclaimed | Not at all | Orphans and abandoned data persist |

## 5. Aliasing, sharing and mutation

Values are mutable through `&mut` and through assignment to locals. Sharing exists only as multiple immutable references during a call; it never survives the frame. The rule: "For any location, there can be either exactly one mutable reference, or n immutable references" ([TACAS 2022](#sources)).

**(real, Aptos Move Book, "References")** References can be copied freely; uniqueness is checked where a write or transfer happens, not when a reference is copied:

```move
script {
  fun reference_copies(s: &mut S) {
    let s_copy1 = s; // ok
    let s_extension = &mut s.f; // also ok
    let s_copy2 = s; // still ok
  }
}
```

A reference is a path. "Move imposes the abstraction of a directed and acyclic borrow graph over the forest of values … Each edge in the borrow graph is labeled by a relative path" (Borrow Checker paper). There is no interior mutability (`RefCell`, `Cell`), no raw pointer, and no way to keep a reference beyond the current call chain.

**In-place update** is ordinary: `*r = v`, `r.f = v`, `vector::push_back(&mut v, x)` mutate the referenced tree directly; nothing is "immutable but updated in place" because values are mutable through unique borrows (Hylo/Swift-style mutable value semantics rather than Koka-style reuse; see [memory-concepts.md](../../memory-concepts.md#8-mutable-value-semantics)).

**Whole-value replacement** through `&mut` is a security concern, not a memory one. Aptos made `std::mem::swap` public, and its guidelines warn that "`&mut T` is a capability that lets the callee change the value behind the reference … if the callee can obtain _another_ `T` value (e.g. a different `FungibleAsset`), it can swap it into your `&mut T`."

## 6. Linearity, affinity, uniqueness in the types

Abilities on the type decide the discipline; see [type-system.md](type-system.md#abilities-the-substructural-core).

| Abilities | Discipline |
| --- | --- |
| `copy, drop` | Unrestricted |
| `drop` | Affine |
| `copy` | Relevant (must be used at least once) |
| none | Linear |

| Question | Move's answer |
| --- | --- |
| Annotation or inference? | Annotated on every struct (`has …`); conditional for generics; `move`/`copy` at uses inferred |
| Polymorphism? | Constraints `T: copy + drop`; an unconstrained `T` is treated as linear; abilities of `Cup<T>` are the declared ones intersected with `T`'s |
| Uniqueness (sole reference)? | Not a type property. `&mut` is unique while it lives, enforced by the borrow checker |
| On binders? | No; a type is linear everywhere it appears |
| Erased? | Abilities are checked on bytecode and matter at run time only through the verifier |
| On functions (Aptos)? | Function types carry abilities: a closure is `copy` only if every capture is |

Move's linearity is also about authority: only the declaring module can perform the unpack that ends a linear value's life. "A resource type can only be created or destroyed by procedures inside its declaring module" ([Resources paper](#sources)).

## 7. Closures

Two kinds of closure exist, with opposite trade-offs.

| | Inline lambdas (Aptos `inline fun`, Sui `macro fun`) | Function values (Aptos ≥ 2.2) |
| --- | --- | --- |
| Exist at run time? | No: expanded at the call site | Yes: `PackClosure`/`CallClosure` |
| Captures | Anything in scope, "including mutable and immutable references" (Sui); locals can be assigned | Values only, "moved (or copied) into a closure"; references cannot be captured; captured locals cannot be mutated |
| Where it lives | In the caller's frame | A VM value (function handle + captured values) |
| Can be stored | No | If the function is persistent and all captures have `store` |
| Can be called twice | Yes (it is code) | Only if its type has `copy`; "During evaluation, the function value is _consumed_" |
| Can be sent elsewhere | No | Stored in storage and called by a later transaction; serialized as module + function name + BCS of captures |

**(real, Aptos Move Book, "Functions")**

```move
struct S(u64); // cannot be copied or dropped
let s = S(1);
let add = |y| { let S(x) = s; x + y }; // s will be moved into the closure
assert!(add(2) == 3)
```

`add` captured a linear `S`, so it has no `copy` and no `drop`: it must be called exactly once. The abilities of a closure are "the intersection of the abilities of all `captured` arguments, further joined with `store+copy+drop` if the function is upgrade persistent, and `copy+drop` if it is not" (AIP-112). This is a linear closure discipline derived from the captures, without annotations.

## 8. Cyclic and shared data

Cycles are impossible in values: no references in data, no recursive types ("Generic structs cannot contain fields of the same type, either directly or indirectly"). Graphs are encoded with identifiers.

| Structure | Encoding |
| --- | --- |
| Tree with parent pointers | Vector or table of nodes with integer indices; Sui: each node an object holding its parent's `ID` |
| Linked list, graph | `Table<K, Node>`, `SmartTable`/`BigOrderedMap` (Aptos), `Table`/`Bag`/`LinkedTable` (Sui) |
| Object composition (Sui) | Wrapping (a field), dynamic fields (child objects owned by a parent `UID`), transfer-to-object |
| Shared immutable data | Sui frozen objects ("readable by anyone via immutable reference"); Aptos resources read via `borrow_global` |
| Caches | Storage tables; no weak references |

Within a transaction there is no shared ownership: a second holder gets a copy (if `copy`) or a reference for the duration of a call.

## 9. Resources that are not memory

There are no files, sockets or locks. The resources Move was built for are assets, and the discipline is linearity plus module privacy. The "must close" pattern is a **hot potato**: a value with no abilities returned with the thing borrowed, which only the module can consume. **(real, Sui Move Book sample, `book::container_borrow`)**

```move
public struct Promise { id: ID, container_id: ID }

public fun borrow_val<T: key + store>(container: &mut Container<T>): (T, Promise) { /* … */ }

public fun return_val<T: key + store>(
    container: &mut Container<T>, value: T, promise: Promise
) {
    let Promise { id, container_id } = promise;
    assert!(object::id(container) == container_id, ENotCorrectContainer);
    assert!(object::id(&value) == id, ENotCorrectValue);
    container.value.fill(value);
}
```

On error, the transaction aborts and every effect is rolled back; there is no cleanup to run and no `finally`. On Sui the runtime enforces further obligations not visible in types: "a shared object taken by value must be deleted in the same transaction", and a PTB fails if it ends holding a value without `drop`.

## 10. Effects, continuations and async

None of the hard cases arise: no continuations (so no multi-shot capture of linear values), no fibers, no async, no cancellation. The only control effect is abort, which discards the whole transaction. The one interaction worth noting is dynamic dispatch (Aptos 2.2): a callback could re-enter a module while a `&mut` into that module's storage is live, which would break the borrow rules. The VM prevents it at run time: "re-entered modules cannot access their own resources during dynamic dispatch through a closure. Attempts to borrow or move such resources abort" (Aptos security guidelines).

## 11. Concurrency

Code runs single-threaded inside a transaction; there are no threads, atomics or locks in the language, and so no data races to rule out. Transactions run in parallel in the node:

| | Aptos | Sui |
| --- | --- | --- |
| How sharing is made safe | Block-STM: speculative execution with multi-version memory, conflicting transactions re-executed in the preset order | Ownership: owned objects can be touched by one owner only; shared objects ordered per object by consensus |
| Programmer's view | Sequential semantics; contention costs throughput | Choose owned vs shared vs frozen at object creation |

Sharing a large immutable value between concurrent transactions is a frozen object (Sui) or a resource read by many transactions (Aptos); each transaction reads it from storage into its own VM state (whether the node caches deserialized values across transactions was not checked).

## 12. Escape hatches

There is no `unsafe`, no raw pointer, no user FFI, and no custom allocator. What exists:

| Hatch | Effect |
| --- | --- |
| Framework natives | Implemented in Rust by the node; the only code outside the verifier's rules |
| `sui::object::delete(UID)` | Native that consumes a `UID` without looking at dynamic fields attached to it: the source of orphans |
| Aptos `std::mem::swap`/`replace` | Replace a value behind `&mut` without `drop`; safe for memory, a hazard for invariants |
| `std::unit_test::destroy` (Sui, test only) | Drops any value in tests; excluded from publishable builds |
| Aptos `public struct` (2.4) | Other modules may unpack a type, so destruction is no longer module-private |
| Inline functions (Aptos) | Borrow-checked after expansion; may return references into storage |

## 13. What can still go wrong

| Failure | Possible? | Why |
| --- | --- | --- |
| Use after free, use after move | No (statically) | Borrow checker and locals safety on bytecode ([Rosetta 6](#6-use-after-free--use-after-move)) |
| Dangling reference | No | References are never stored and never outlive their root; proved for a formalized subset (Borrow Checker paper) |
| Duplicated asset | No | `copy` gates duplication |
| Lost asset (implicit discard) | No within the language | `drop` gates discard; an abort rolls back |
| Lost asset through a native | Yes, on Sui | Deleting a parent `UID` orphans its dynamic fields: "it will never be accessible again", and "Orphaned objects are not subject to the storage rebate" |
| Storage that is never reclaimed | Yes | Data abandoned in storage stays; there is no reachability-based collection of storage |
| Stack overflow | Bounded | The VM limits call depth and value depth (exact limits per chain not checked); exceeding aborts |
| Out of memory | Bounded by gas and size limits | Sui: 128 KB transactions, 256 KB objects, 2,048 created objects, 1,000 dynamic fields accessed |
| GC pauses, fragmentation | n/a | No GC |
| Verifier or VM bug | Yes | Zellic 2023 (a non-`drop` value could be discarded), Hexens 2026 (type identity confusion in an Aptos cache) |

## 14. Proofs and erasure

The prover knows about memory only to remove it. "These properties effectively permit the *elimination of references* from a Move program, eliminating need to reason about aliasing" ([TACAS 2022](#sources)). Immutable references become values; mutable ones become read-update-write cycles or, since 2026 by default, prophecy pairs `$Mutation(v: T, f: T)` (current value, final value). Storage becomes one SMT array per monomorphized resource type. Specifications are erased from bytecode (spec blocks, `#[mode(spec)]` code on Sui), and spec-level `num` is unbounded. There is no ghost ownership or permission token: the type system's guarantees are assumed, not re-proved. See [verification.md](verification.md#why-ownership-makes-the-verification-conditions-simpler).

**(real, TACAS 2022 paper)**

```move
fun increment(x: &mut u64) { *x = *x + 1 }
fun increment_field(s: &mut S) { increment(&mut s.f) }
// ⟹ the prover's view
fun increment(x: u64): u64 { x + 1 }
fun increment_field(s: S): S { s[f = increment(s.f)] }
```

## 15. Other targets

None. Move runs only on Move VMs. Nothing in either fork targets JavaScript, Wasm or native code (see [runtime.md](runtime.md#targets)).

## 16. Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| Bytecode borrow analysis at about 1.2–1.3K instructions per ms | Borrow Checker paper, Fig. 2 (2022) | Authors, small codebases |
| Prophecy vs path encoding of `&mut`: 493.7 s vs 525.7 s total solver time on 1,641 framework functions | `prophecy_model.md` (2026) | Authors, per-function isolation |
| MonoMove: up to 55× faster on replayed transactions | Aptos announcement via press (2026-10) | Vendor claim |

No measurements of memory use, allocation counts or the overhead of the VM's `Rc<RefCell>` containers were found.

## 17. What it costs the programmer

| Cost | Example |
| --- | --- |
| Abilities on every struct | `struct Point has copy, drop, store { x: u64, y: u64 }` for plain data |
| Explicit destruction | Every linear type needs a `destroy_*`/`destroy_zero` function in its module |
| No stored references | Parent pointers, iterators and views become indices or ids; "references cannot be serialized, but _every Move value must be serializable_" |
| No returning references into storage | "Issues usually arise when a module M1 wants to give a module M2 the ability to perform arbitrary writes to a global value of type M1::T. In these cases, we used workarounds such as exposing field setters/getters for the global or combining the two modules" (Borrow Checker paper, §6) |
| Higher-order code | Sui: macros only; Aptos: inline functions, or function values that cannot capture references |
| Deep copies are explicit and paid for | `copy v` of a vector costs gas proportional to size |

The error messages are specific and point at both ends of the conflict. **(real, Move compiler tests)**

```
error[E06001]: unused value without 'drop'
  ┌─ tests/move_check/locals/unused_resource.move:5:20
  │
2 │     struct R {}
  │            - To satisfy the constraint, the 'drop' ability would need to be added here
  ·
5 │         let r = R{};
  │             -   ---^ Invalid return
  │             │   │
  │             │   The type '0x8675309::M::R' does not have the ability 'drop'
  │             The local variable 'r' still contains a value. The value does not have the 'drop' ability and must be consumed before the function returns
```

```
error[E07005]: invalid transfer of references
   ┌─ tests/move_check/borrows/call_mutual_borrows_invalid.move:17:9
16 │         let f = &s1.f;
   │                 ----- Field 'f' is still being borrowed by this reference
17 │         mut_imm(s1, f);
   │         ^^^^^^^^^^^^^^ Invalid usage of reference as function argument. Cannot transfer a mutable reference that is being borrowed
```

## 18. Rosetta: six small tasks

### 1. In-place map

**(real, Sui stdlib `vector.move`)** The macro borrows each element mutably; nothing is allocated.

```move
public macro fun do_mut<$T, $R: drop>($v: &mut vector<$T>, $f: |&mut $T| -> $R) {
    let v = $v;
    v.length().do!(|i| $f(&mut v[i]))
}
```

**(sketch)** Using it, and the Aptos equivalent (`for_each_mut` is a real `public inline fun` in Aptos `vector.move`, with a loop-invariant spec):

```move
// Sui
public fun double_all(v: &mut vector<u64>) { v.do_mut!(|x| *x = *x * 2) }

// Aptos
public fun double_all(v: &mut vector<u64>) { v.for_each_mut(|x| *x = *x * 2) }
```

Memory: the vector stays where it is (a local, or a storage cell borrowed with `&mut`). Overflow aborts the transaction and rolls back every write.

### 2. Call a closure twice

**(sketch, Aptos ≥ 2.2)** A closure capturing a `vector<u8>` (which has `copy` and `drop`) gets `copy + drop`, so it may be called twice.

```move
fun apply_twice(f: |vector<u8>|vector<u8> has copy + drop, x: vector<u8>): vector<u8> {
    f(f(x))
}

fun demo(): vector<u8> {
    let prefix = b"hello ";                          // captured by copy into the closure
    apply_twice(|s| { let p = prefix; p.append(s); p }, b"!")
}
```

If the closure captured a linear value (`S` above), its type would lack `copy`, and passing it where `has copy` is required is a type error (exact message not checked). On Sui there are no runtime closures; `apply_twice!` would be a `macro fun` whose lambda is expanded twice at the call site.

### 3. Tree with parent pointers

**(sketch)** References can't be stored, so the tree is an arena of nodes addressed by index.

```move
struct Node has copy, drop, store { label: u64, parent: Option<u64>, children: vector<u64> }
struct Tree has drop { nodes: vector<Node> }

fun add_child(t: &mut Tree, parent: u64, label: u64): u64 {
    let id = t.nodes.length();
    t.nodes.push_back(Node { label, parent: option::some(parent), children: vector[] });
    t.nodes[parent].children.push_back(id);
    id
}
```

Freeing: `Tree` has `drop`, so it vanishes at the end of scope. If `Node` were linear, every node would have to be popped and unpacked by hand. On Sui, a tree of objects uses `ID`s for parents and dynamic object fields for children; deleting the root's `UID` without removing children orphans them.

### 4. Open a file, use it, guarantee it is closed

No files exist. The analogous guarantee for an obligation is a hot potato, and "even when the middle step fails" is given by transaction rollback. **(sketch)**

```move
module 0x42::session {
    struct Session { id: u64 }                 // no abilities: must be closed in this transaction
    public fun open(id: u64): Session { Session { id } }
    public fun use_it(s: &Session): u64 { s.id }
    public fun close(s: Session) { let Session { id: _ } = s; }
}

fun work(): u64 {
    let s = session::open(1);
    let n = session::use_it(&s);
    assert!(n > 0, 7);                          // failure aborts: nothing persists, nothing leaks
    session::close(s);                          // forgetting this is a compile error
    n
}
```

### 5. Share a large immutable value between two concurrent tasks

There are no tasks inside the language. Across transactions, Sui's frozen objects are the answer. **(real, Sui Move Book sample `storage-functions.move`)**

```move
public struct Config has key { id: UID, message: String }

public fun create_and_freeze(_: &AdminCap, message: String, ctx: &mut TxContext) {
    let config = Config { id: object::new(ctx), message };
    transfer::freeze_object(config);
}

/// Can access the object by immutable reference!
public fun message(c: &Config): String { c.message }
```

Any number of transactions can take `&Config`; they run on the fast path without consensus, in parallel. `c.message` returns a copy of the `String` (it has `copy`), charged by size. On Aptos, a resource read with `borrow_global` by many transactions is executed in parallel by Block-STM; there is no frozen state, so writes by other transactions would cause re-execution.

### 6. Use after free / use after move

**(real, Move compiler test `locals/use_after_move_simple`)**

```move
fun tmove() {
    let x = 0;
    move x;
    let _ = move x + 1;
}
```

```
error[E06002]: use of unassigned variable
  ┌─ tests/move_check/locals/use_after_move_simple.move:7:17
  │
6 │         move x;
  │         ------
  │         │
  │         The value of 'x' was previously moved here.
  │         Suggestion: use 'copy x' to avoid the move.
7 │         let _ = move x + 1;
  │                 ^^^^^^ Invalid usage of previously moved variable 'x'.
```

Rejected at compile time, and hand-written bytecode doing the same is rejected at publish time by locals safety (`MOVELOC_UNAVAILABLE_ERROR`). A borrow of a moved-from local (`&x`) gets the same error.

## 19. Takeaways as options

| Option | Gain | Cost |
| --- | --- | --- |
| No heap in the language; values are trees | No GC, no RC visible, no cycles, total serialization, reference-free proofs | Graphs via ids; recursive data types need indirection the language doesn't have |
| Second-class references (never stored, never escape their root) | Borrow checking without lifetime annotations; intraprocedural and fast | Views, iterators and parent pointers are awkward; returning references into storage needs workarounds |
| Linearity on types via abilities, with module-private destruction | Conservation of assets is a type property; leaks of linear values are compile errors | Every type needs ability annotations and explicit destructors |
| Re-check memory safety on the shipped artefact (bytecode) | Safety does not trust the compiler or the author | The verifier and VM become critical code (two serious bugs in three years) |
| Transaction rollback instead of unwinding | No cleanup code; linear values cannot leak on error | Requires an atomic boundary; not applicable to long-lived processes |
| Closures whose abilities derive from their captures | Linear closures, storable closures and copyable closures without new annotations | No captured references; storability tied to named persistent functions |
| Two closure forms: expanded lambdas and runtime function values | Expanded form can capture `&mut`; runtime form can be stored | Two sets of rules |
| Storage as the only durable memory, charged per byte, rebated on delete | Retention has a price; deletion is rewarded | Orphans and abandoned data still accumulate; no collection of storage |
| Implementation free to use RC internally | VM simplicity | Performance characteristics are not part of the language |

## Corrections applied to other pages

<a id="corrections-to-other-pages"></a>Applied on 2026-12-20, except those aimed at `perspectives/`, which are handled in the perspective documents.

No existing page in this repository discusses Move, so nothing contradicts this page directly. These statements elsewhere deserve a Move-shaped qualification (not edited):

- [perspectives/memory.md](../../perspectives/memory.md) §8.1, "A leak-freedom guarantee" lists only Rattle/Rust ("leaks are safe") and Vine as nearest evidence. Move is closer: values without `drop` cannot be discarded implicitly, checked on source and on bytecode, and the Borrow Checker paper proves "absence of memory leaks" (locations are not leaked) for its formalized subset. It is not total: Sui's `object::delete` orphans dynamic fields, and storage can be abandoned.
- [perspectives/memory.md](../../perspectives/memory.md) §8.1, "Closure serialization with checked linear capabilities" names Unison and Scala. Aptos Move function values are a production example: a closure's abilities are the intersection of its captures' abilities, only closures over persistent functions with storable captures can be stored, and stored closures are serialized as function identity plus BCS of captures, linked lazily.
- [perspectives/overview.md](../../perspectives/overview.md) §5, "Durable data across type changes in a hash-identified codebase": Move gives evidence for the durable-data half (frozen layouts, add-only enum variants, Sui's versioned-state pattern), though its code identity is by name and address, not hash.
- [memory-concepts.md](../../memory-concepts.md#5-substructural-types) §5 calls relevant types "rare". Move has them as an ordinary combination: a type with `copy` but not `drop`.

## Sources

- [The Move Borrow Checker](https://arxiv.org/abs/2205.05181) (three kinds of storage, tree-shaped values, why no GC, borrow graph, proved properties, evaluation, workarounds)
- [Resources: A Safe Language Abstraction for Money](https://arxiv.org/abs/2004.05106) (linear resources, abort and rollback, theorem)
- TACAS 2022 prover paper, `aptos-core/third_party/move/move-prover/doc/paper21/` (borrow rules, reference elimination)
- `aptos-core/third_party/move/move-prover/doc/dev/prophecies/prophecy_model.md` (prophecy encoding and benchmark)
- Aptos Move Book: [references](https://aptos-labs.github.io/move-book/references.html), [variables](https://aptos-labs.github.io/move-book/variables.html) (move/copy inference), [structs-and-enums](https://aptos-labs.github.io/move-book/structs-and-enums.html) (Coin example, ownership), [generics-and-abilities](https://aptos-labs.github.io/move-book/generics-and-abilities.html), [global-storage](https://aptos-labs.github.io/move-book/global-storage.html), [functions](https://aptos-labs.github.io/move-book/functions.html) (closures, reentrancy)
- AIP-112 (closure abilities, storage, lazy linking): https://github.com/aptos-foundation/AIPs/blob/main/aips/aip-112-function-values-the-move-vm.md
- Aptos security guidelines (`&mut` as capability, `mem::swap`, reentrancy): https://aptos.dev/build/smart-contracts/move-security-guidelines; Aptos gas: https://aptos.dev/network/blockchain/base-gas
- Sui Move Book: [hot-potato-pattern](https://move-book.com/programmability/hot-potato-pattern), [storage-functions](https://move-book.com/storage/storage-functions), [dynamic-fields](https://move-book.com/programmability/dynamic-fields) (orphans), [building-against-limits](https://move-book.com/guides/building-against-limits), [fast-path-and-consensus](https://move-book.com/object/fast-path-and-consensus), [entry-functions](https://move-book.com/move-advanced/entry-functions); Move Reference [macros](https://move-book.com/reference/functions/macros)
- Sui stdlib `vector.move` (`do_mut!`): https://github.com/MystenLabs/sui/blob/main/crates/sui-framework/packages/move-stdlib/sources/vector.move; Aptos stdlib `vector.move` (`for_each_mut`): https://github.com/aptos-labs/aptos-core/blob/main/aptos-move/framework/move-stdlib/sources/vector.move
- VM values: `move-language/move/language/move-vm/types/src/values/values_impl.rs`, `aptos-core/third_party/move/move-vm/types/src/values/values_impl.rs`, `sui/external-crates/move/crates/move-vm-runtime/src/execution/values/values_impl.rs`
- Move compiler tests (real errors): `move-language/move/language/move-compiler/tests/move_check/{locals,borrows,typing}/`
- In this repo: [memory-concepts.md](../../memory-concepts.md), [concepts.md](../../concepts.md#6-affine-and-linear-values), [perspectives/memory.md](../../perspectives/memory.md)

Not verified: the VMs' call-depth and value-depth limits; whether nodes cache deserialized storage values across transactions; the exact compiler message when a non-`copy` closure is passed where `has copy` is required.
