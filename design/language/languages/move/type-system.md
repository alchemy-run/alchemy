# Move: type system

Move's type system is small: unsigned (and, on Aptos since 2.3, signed) fixed-width integers, `bool`, `address`, `signer`, vectors, nominal structs and enums, tuples that exist only as return values, two reference types, generics, and four **abilities**. The abilities are the interesting part. They form a **substructural type system** (a type system that restricts how often a variable may be used): `copy` allows duplication, `drop` allows discarding, `store` allows living inside stored data, and `key` allows being a root of storage. A struct with no abilities is **linear** (must be used exactly once). On top of this sit two rules that are as important as the types: only the declaring module may create, destroy or look inside a struct, and references are second-class (never stored, never returned from global storage). There are no dependent types, refinement types, traits or literal types; value-level properties live in the separate specification language ([verification.md](verification.md)). Back to [overview](overview.md).

Snippets are **(real)** (copied or lightly abridged from the cited source; trailing comments are sometimes ours) or **(sketch)**. Compiler errors are copied from the expected-output files of the Move compiler test suite (`move-language/move`, `language/move-compiler/tests/move_check/…`).

## Values and data

Primitive values are copied, structs and vectors are trees, references point into those trees, and `signer` is an unforgeable token for the transaction sender.

| Type | Abilities | Note |
| --- | --- | --- |
| `bool`, `u8`…`u256`, `address` | `copy`, `drop`, `store` | `address` is "a 256-bit (32-byte) identifier" (Aptos; also 32 bytes on Sui, 16 in Diem), opaque: no arithmetic, not creatable from integers |
| `i8`…`i256` (Aptos ≥ 2.3) | `copy`, `drop`, `store` | Not on Sui |
| `signer` | `drop` only | Can't be copied or stored, so it can't outlive the transaction |
| `vector<T>` | Whatever `T` has (minus `key`) | The only built-in collection |
| `&T`, `&mut T` | `copy`, `drop` (the reference itself) | Never `store`; no `&&T` |
| Tuples `(T1, T2)` | — | Only as return values and patterns; can't be stored or bound as one value |
| Function types `\|T\|R has a` (Aptos ≥ 2.2) | Declared abilities `a` | See [function values](#function-values-and-dynamic-dispatch) |

**(real, Aptos Move Book, "Generics and Type Abilities")**

```move
module 0x42::example {
  struct Ignorable has drop { f: u64 }
  struct Pair has copy, drop, store { x: u64, y: u64 }
}
```

## Numbers and text

All arithmetic is checked: overflow, underflow, division by zero and out-of-range casts abort the transaction. Bit shifts abort only if the shift amount is at least the width; bits shifted out are lost silently.

| Syntax | Aborts if |
| --- | --- |
| `a + b`, `a - b`, `a * b` | "Result is too large/small for the integer type" |
| `a / b`, `a % b` | "The divisor is `0`" (or signed `MIN / -1`) |
| `(e as T)` | "`e` is too large or too small to represent as a `T`" (casts never truncate) |
| `a << n`, `a >> n` | Only "Number of bits to shift by is greater than or equal to the size of the integer type" |

(real, table rows quoted from the Aptos Move Book, "Primitive Types")

That last row is the root of the largest Move exploit so far (Cetus, see [verification.md](verification.md#what-verification-did-and-did-not-catch)): a hand-written overflow check for `n << 64` had the wrong mask.

```move
// (real, the vulnerable function as quoted by Certora's Nov 2026 analysis)
public fun checked_shlw(n: u256): (u256, bool) {
    let mask = 0xffffffffffffffff << 192;   // should be 1 << 192, compared with >=
    if (n > mask) { (0, true) } else { ((n << 64), false) }
}
```

Text is a library type: `std::string::String` wraps a `vector<u8>` checked to be UTF-8 (Sui also has `std::ascii::String`). There are no floats; fixed-point arithmetic is a library (`fixed_point32`, Sui's `uq32_32`/`uq64_64`). Integer literals take a suffix (`112u8`) or default to `u64` when inference fails.

## Algebraic data types: structs and enums

Structs are nominal records (named or, since Aptos 2.0, positional). Enums arrived in Aptos 2.0 and in Sui's 2024 edition.

**(real, Aptos Move Book, "Structs, Resources, and Enums")**

```move
enum Shape {
    Circle{radius: u64},
    Rectangle{width: u64, height: u64}
}

enum VersionedData has key {
  V1{name: String},
  V2{name: String, age: u64},
}

struct Pair(u64, u8) has copy, drop;
```

`match` is exhaustive. Since 2.4 it also matches integers, ranges, byte strings and through references. An enum stored in global storage can only grow at the end: "An enum type can be upgraded by another enum type if the new type only adds new variants at the end of the variant list" ([storage.md](storage.md#upgrades-and-compatibility)).

Recursive types are forbidden, even through generics: "Generic structs cannot contain fields of the same type, either directly or indirectly, even with different type arguments" (Aptos Move Book). There is no `Box`, so no lists or trees as data types; recursive structure is built from vectors, tables or object ids.

```move
// (real, Aptos Move Book, "Generics and Type Abilities")
struct Foo<T> {
  x: Foo<u64> // error! 'Foo' containing 'Foo'
}
```

## Unions and literals

None. There are no untagged unions, no literal types, no structural records, no type aliases, and no subtyping except `&mut T <: &T` (and tuples). Equality `==` requires `drop` and compares values structurally. Since Aptos 2.2, `<` and friends work on all types (a total order, including on function values by name, "and do not reflect semantic equivalence").

## Abilities: the substructural core

### The four abilities

"Abilities are a typing feature in Move that controls what actions are permissible for values of a given type. … This is implemented by gating access to certain bytecode instructions" (Aptos Move Book).

| Ability | Gates | Field rule ("if a struct has X, every field has …") |
| --- | --- | --- |
| `copy` | `copy x`, `*r` (reading through a reference) | `copy` |
| `drop` | Leaving a value in a local at return, `e;`, `x = …` over a live value, `*r = v` | `drop` |
| `store` | Being a field of a value in storage | `store` |
| `key` | `move_to`, `move_from`, `borrow_global`, `exists` (Aptos); being an object (Sui) | `store` (the only asymmetric rule) |

Mapped onto the substructural vocabulary in [concepts.md](../../concepts.md#6-affine-and-linear-values):

| Abilities | Discipline |
| --- | --- |
| `copy` + `drop` | Unrestricted |
| `drop` only | Affine (at most once) |
| `copy` only | Relevant (at least once): may be duplicated, may not be discarded |
| neither | Linear (exactly once) |

### A struct with no abilities is linear

**(real, Aptos Move Book, "Structs, Resources, and Enums", "Ownership")**

```move
module 0x2::m {
  struct Foo { x: u64 }

  public fun copying_resource() {
    let foo = Foo { x: 100 };
    let foo_copy = copy foo; // error! 'copy'-ing requires the 'copy' ability
    let foo_ref = &foo;
    let another_copy = *foo_ref // error! dereference requires the 'copy' ability
  }

  public fun destroying_resource1() {
    let foo = Foo { x: 100 };
    // error! when the function returns, foo still contains a value.
  }

  public fun destroying_resource1_fixed() {
    let foo = Foo { x: 100 };
    let Foo { x: _ } = foo;            // explicit unpack, legal only in module m
  }
}
```

The compiler's real messages for the "forgot it" and "ignored it" cases:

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
error[E05001]: ability constraint not satisfied
  ┌─ tests/move_check/typing/seq_cannot_ignore_resource.move:5:9
  │
2 │     struct R {}
  │            - To satisfy the constraint, the 'drop' ability would need to be added here
  ·
5 │         R{};
  │         ^^^
  │         │
  │         Cannot ignore values without the 'drop' ability. The value must be used
  │         The type '0x8675309::M::R' does not have the ability 'drop'
```

Writing through a reference counts as destroying the old value, so it needs `drop`. **(real, Aptos Move Book, "References")**

```move
module 0x42::coin {
  struct Coin {} // Note does not have drop

  fun destroy_resource_via_ref_bad(ten_coins: Coin, c: Coin) {
      let ref = &mut ten_coins;
      *ref = c; // not allowed--would destroy 10 coins!
  }
}
```

An abort is not a leak: "can resources left on the stack and in locals be destroyed by a mid-script abort? … the all-or-nothing semantics of Move transactions saves us. An aborting transaction script evaluates to the pre-state" ([Resources paper](#sources), §3.2).

### Conditional abilities

A generic struct declares the most abilities it can have; an instance has only those its type arguments allow. **(real, Aptos Move Book)**

```move
module 0x42::example {
  struct Cup<T> has copy, drop, store { item: T }

  fun invalid(c_account: Cup<signer>, c_n: Cup<NoAbilities>) {
    // Invalid, 'Cup<signer>' does not have 'copy'.
    let c_account2 = copy c_account;
  }
}
```

The same rule gives `vector<T>` its abilities. Functions are constrained by abilities only: `fun consume<T: drop>(x: T)`, `fun double<T: copy>(x: T)`. "By default generic type parameters have no abilities", so an unconstrained generic is treated as linear.

### Phantom type parameters

A type parameter used only as a tag can be marked `phantom`, so it does not limit the outer type's abilities. This is how `Coin<USD>` and `Coin<EUR>` become different types without `USD` needing `store`. **(real, Aptos Move Book)**

```move
module 0x2::m {
  struct S1<phantom T1, T2> { f: u64 }      // Ok: T1 does not appear inside the struct definition
  struct S2<phantom T1, T2> { f: S1<T1, T2> } // Ok: T1 appears in phantom position
  struct S3<phantom T> { f: T }             // Error: Not a phantom position
}
```

### How Move's linearity differs from Rust's and Idris 2's

| | Move | Rust | Idris 2 (QTT) |
| --- | --- | --- | --- |
| Where declared | On the type (abilities) | On the type (`Copy`), drop always allowed | On the binder (quantity 0/1/ω) |
| Default | Linear (no abilities) | Affine | Unrestricted |
| Drop glue | None: a linear value must be unpacked by hand | `Drop` runs automatically | n/a (GC) |
| Who may destroy | Only the declaring module (unpack) | Anyone who owns it | Anyone |
| Checked on | Source and bytecode | Source (MIR) | Source |
| Polymorphism | Constraints `T: copy + drop` | Trait bounds | Quantity polymorphism limited |

The "who may destroy" row is the point: Move's linearity is a conservation law for the module's type, not only a memory discipline.

## Values vs references

Move has value semantics with explicit `move` and `copy` (inferred by liveness when omitted) and two reference types. References are created from locals or fields (`&x`, `&mut x.f`) or from global storage (`borrow_global`, Aptos).

### The reference safety rules

The borrow checker enforces: "For any location, there can be either exactly one mutable reference, or n immutable references" and "The lifetime of references to data on the stack cannot exceed the lifetime of the stack location" ([TACAS 2022 paper](#sources), §3.1). Unlike Rust, copying or extending a reference is always allowed; the check is at the point of a write or a transfer. **(real, Aptos Move Book, "References")**

```move
script {
  fun reference_copies(s: &mut S) {
    let s_copy1 = s; // ok
    let s_extension = &mut s.f; // also ok
    let s_copy2 = s; // still ok
  }
}
```

The real errors when a borrow would dangle or alias:

```
error[E07004]: invalid return of locally borrowed state
   ┌─ tests/move_check/borrows/return_borrowed_local_invalid.move:19:9
23 │ │         &mut s1.f,
   │ │         --------- It is still being mutably borrowed by this reference
   │ ╰──────────────────^ Invalid return. Local variable 's1' is still being borrowed.

error[E07005]: invalid transfer of references
   ┌─ tests/move_check/borrows/call_mutual_borrows_invalid.move:15:9
14 │         let f = freeze(s1);
   │                 ---------- It is still being borrowed by this reference
15 │         mut_imm(s1, f);
   │         ^^^^^^^^^^^^^^ Invalid usage of reference as function argument. Cannot transfer a mutable reference that is being borrowed
```

There are no lifetime annotations. A returned reference must be derived from a reference parameter; the checker infers which.

### No stored references

"References and tuples are the _only_ types that cannot be stored as a field value of structs" because "every Move value must be serializable" (Aptos Move Book, "References"). Consequence: every value is a tree, and "a reference can be canonically represented as a rooted path of fields" ([Borrow Checker paper](#sources)). See [memory.md](memory.md#5-aliasing-sharing-and-mutation).

### Global references (Aptos)

"A function cannot return a reference that points into global storage." Inside the declaring module, the `acquires` annotation tells the checker that a call may borrow or remove a resource, so this is rejected:

**(real, Aptos Move Book, "Global Storage")**

```move
module 0x42::dangling {
  struct T has key { f: u64 }

  fun borrow_then_remove_bad(a: address) acquires T {
    let t_ref: &mut T = borrow_global_mut<T>(a);
    let t = remove_t(a); // type system complains here
    let uh_oh = *&t_ref.f;
  }

  fun remove_t(a: address): T acquires T { move_from<T>(a) }
}
```

`acquires` became optional (inferred) in Aptos 2.2. Inline functions are checked after expansion, so they may return references into storage and pass aliased arguments that a normal function may not.

## Modules as the authority over their types

### Privileged operations

"Struct types can only be created ("packed"), destroyed ("unpacked") inside the module that defines the struct. The fields of a struct are only accessible inside the module that defines the struct" (Aptos Move Book). Types themselves are visible everywhere. On Aptos the global storage instructions are also module-private for the type they mention; on Sui the "internal" transfer functions are (see [storage.md](storage.md#sui-objects)).

**(real, Aptos Move Book)**

```move
module 0x2::n {
  use 0x2::m;

  fun f1(foo: m::Foo) {
    let x = foo.x;
    //      ^ error! cannot access fields of `foo` here
  }
}
```

The 2020 resource-safety theorem formalizes the consequence: for a well-formed execution, the set of resources after equals the set before, plus those created by `Pack` inside their module, minus those destroyed by `Unpack` inside their module.

```
Theorem 5.10 (Resource Safety). Let P be a program and π = ⟨pc0,σ0⟩, …, ⟨pcn,σn⟩ a well-formed
execution sequence of P. Then, R(σn) = R(σ0) ∪ RI(π) \ RE(π).
```

(real, [Resources paper](#sources); `RI` = resources introduced by `Pack`, `RE` = eliminated by `Unpack`.) The paper notes what it does not give: it "would not preclude an implementation of deposit whose first line was `let amt = 7`; that is, it cannot protect the programmer from mistakes in implementing a custom asset."

### Move 2.4 visibility modifiers weaken the guarantee

Aptos Move 2.4 lets a struct be `public`, `package` or `friend`, which allows other modules to pack, unpack and mutate it. **(real, Aptos Move Book)**

```move
module 0x42::shapes {
    public struct Point { x: u64, y: u64 }
}

module 0x42::user {
    use 0x42::shapes::Point;
    fun mirror(p: Point): Point {
        let Point { x, y } = p;   // destruct
        Point { x: y, y: x }     // construct
    }
}
```

Two limits keep storage safe: "Types with the `key` ability cannot have visibility modifiers", and "Global storage operations remain module-only." Cross-module packing "is not a zero-cost abstraction yet": it compiles to function calls. On Sui, `public struct` means only that the type's name is public; construction remains module-private.

## Generics, constraints and the absence of traits

Generics are parametric with ability constraints only. There are no traits, interfaces or type classes; behaviour is passed as functions (Aptos function values), inlined lambdas (Aptos `inline`, Sui `macro fun`), or by convention (method syntax resolves `x.f()` to a function whose first parameter is named `self` in the type's module).

Generics interact with storage in a way most languages avoid: types index global storage at run time (`borrow_global<Coin<T>>(addr)`), so they cannot be erased. "The type of genericity Move provides does not allow for full type erasure … because types are used to *index* global memory" ([TACAS 2022 paper](#sources), §3.3). Type-level recursion that would create infinitely many instantiations is rejected conservatively:

```move
// (real, Aptos Move Book)
module 0x2::m {
  struct A<T> {}
  // Infinitely many types -- NOT allowed.
  // foo<T> -> foo<A<T>> -> foo<A<A<T>>> -> ...
  fun foo<T>() { foo<A<T>>(); }
}
```

## Capabilities, witnesses and hot potatoes

Three idioms turn linearity plus module privacy into access control. None needs a language feature beyond abilities.

| Pattern | Type shape | What the type system proves |
| --- | --- | --- |
| Capability | `struct AdminCap has key { id: UID }` | Holding (or borrowing) one proves authority; only the module can mint it |
| Witness | `struct MY_COIN has drop {}` passed by value | The caller is the module that declared the type |
| One-time witness (Sui) | Named after the module, uppercase, only `drop`, no fields | Created once, by the runtime, in `init` |
| Hot potato | No abilities | An obligation that must be discharged in the same transaction |

**(real, Sui Move Book, "Hot Potato", `book::container_borrow`)** A borrow that must be returned to the right container.

```move
public struct Promise {
    id: ID,              // the borrowed object's ID
    container_id: ID,    // the container it must go back to
}

public fun borrow_val<T: key + store>(container: &mut Container<T>): (T, Promise) {
    let value = container.value.extract();
    let id = object::id(&value);
    (value, Promise { id, container_id: object::id(container) })
}

public fun return_val<T: key + store>(
    container: &mut Container<T>, value: T, promise: Promise
) {
    let Promise { id, container_id } = promise;
    assert!(object::id(container) == container_id, ENotCorrectContainer);
    assert!(object::id(&value) == id, ENotCorrectValue);
    container.value.fill(value);
}
```

The witness pattern alone cannot say "only once". **(real, Sui Move Book, "One Time Witness")**

```move
/// Vulnerable: nothing prevents the caller from creating
/// multiple `TreasuryCap<T>`s with the same witness!
public fun new<T: drop>(_witness: T, ctx: &mut TxContext): TreasuryCap<T> {
    TreasuryCap { id: object::new(ctx), total_supply: 0 }
}
```

Sui's answer is a type the bytecode verifier recognizes by shape and the runtime instantiates exactly once, checked at run time with `sui::types::is_one_time_witness`. That is a verifier rule plus a runtime check, not a type: the type system has no way to say "this value exists at most once ever".

Capabilities are only as strong as the abilities on them. "An `AdminCap` must never be frozen - a frozen capability would be readable by everyone, and every function gated by `&AdminCap` would become callable by anyone" (Sui Move Book, "Storage Functions"); giving the cap `store` would let any holder freeze it with `public_freeze_object`.

## Global storage (Aptos) vs objects (Sui)

The storage models are covered on [storage.md](storage.md). In type terms: Aptos `key` means "may be stored under an address, at most one per type per address"; Sui `key` means "is an object" and requires the first field to be `id: UID`. Because `UID` has only `store`, "no object has `copy` or `drop`" (Sui Move Reference, "Sui Object").

## Function values and dynamic dispatch

The 2019 design ruled out dynamic dispatch so that "the target of each call site can be statically determined". Aptos Move 2.2 added function values; Sui has none at run time.

**(real, Aptos Move Book, "Functions")** A function type carries abilities; calling consumes the value unless it has `copy`.

```move
let f: |u64|bool has copy = |x| x > 0;
assert!(f(1) == f(2))

public fun is_even(x: u64): bool { x % 2 == 0 }
fun is_odd(x: u64): bool { x % 2 == 1 }
let f: |u64|bool has copy+drop+store = is_even;   // public = persistent = storable
let g: |u64|bool has copy+drop = is_odd;

struct S(u64); // cannot be copied or dropped
let s = S(1);
let add = |y| { let S(x) = s; x + y }; // s will be moved into the closure
```

A closure's abilities are "intersected with the abilities of all the captured context variables", so capturing a linear value makes the closure linear: it can be called once. References cannot be captured, and lambdas outside `inline` calls cannot mutate captured locals.

Dispatch reintroduces reentrancy. The VM "dynamically detects reentrancy of a module and _locks_ all resources declared in that module", so a callback into a module that is already on the stack aborts if it touches that module's storage; `#[module_lock]` makes any reentry abort. See [effects.md](effects.md#reentrancy-and-the-module-lock).

## Dependent and refinement types

Absent. The type checker knows nothing about values: `u64` is all of `u64`, a vector has no length in its type, and a struct invariant is a spec-language `invariant` checked by the prover, not the type checker. The specification language's `num` is unbounded and `&T`, `&mut T`, `T` "are considered equivalent" there ([verification.md](verification.md#the-specification-language)). Path-dependent typing appears only in a weak form in libraries (`Promise` carrying the container's `ID`, checked by `assert!` at run time).

## Soundness and known holes

| Issue | Where | Kind |
| --- | --- | --- |
| Verifier CFG bug let a value without `drop` be discarded and evaded reference/ID-leak checks | Zellic, disclosed 2023-05-16; affected Aptos, Sui, Starcoin | Implementation bug in the TCB, patched before disclosure |
| VM type-cache confusion ("Arbitrary Struct Hijack") | Hexens, reported 2026-02-25, disclosed 2026-07; Aptos only | Implementation bug: type identity broken at run time, not in the type system |
| `public struct` (Aptos 2.4) | By design | Module authority becomes opt-out for non-`key` types |
| `mem::swap` public (Aptos) | By design | `&mut T` lets a callee replace the whole value: "`&mut T` is a capability" (Aptos security guidelines) |
| Orphaned dynamic fields (Sui) | By design | `object::delete` consumes a `UID` without checking its children; data is unreachable but stays in storage ([memory.md](memory.md#13-what-can-still-go-wrong)) |
| Shifts lose bits silently; Sui has no signed types | By design | Value-level errors the types cannot see (Cetus, Aftermath) |
| Resource-safety proof covers bytecode semantics "with dynamic checks"; the verifier itself is unformalized | 2020 paper | "We … leave formalization of the bytecode verifier to future work" |
| Borrow checker proof | 2022 paper | Proves no dangling references, referential transparency for `&`, and no leaks for a formalized subset |

## Options and trade-offs

| Option | Gain | Cost |
| --- | --- | --- |
| Abilities on types, four of them | Easy to read; one place to change; storage durability (`store`, `key`) unified with linearity | No ability for "comparable", "hashable", "serializable"; Sui uses macros to get `<` on generic `$T` |
| Linear by default for user types | Forgetting an asset is a compile error | Every struct that is plain data needs `has copy, drop` |
| No `Drop` glue | Destruction is explicit and visible; no hidden code at scope end | Cleanup has to be written by hand; can't attach a destructor to an obligation |
| Only the declaring module may destroy | Conservation laws per type | Libraries must expose `destroy_*` functions; visibility modifiers creep in |
| Second-class references | Trees only, reference-free proofs, serializable values | No views stored in data, no iterators over borrowed data, parent pointers need ids |
| Ability-only generics, no traits | Monomorphization for proofs is simple | Weak abstraction; ad-hoc polymorphism moves to inlining/macros |
| Typing is checked again on bytecode | Untrusted code can link against trusted code | Bytecode type system must stay small |

## Sources

- The Move on Aptos Book: [primitive-types](https://aptos-labs.github.io/move-book/primitive-types.html), [references](https://aptos-labs.github.io/move-book/references.html), [structs-and-enums](https://aptos-labs.github.io/move-book/structs-and-enums.html), [generics-and-abilities](https://aptos-labs.github.io/move-book/generics-and-abilities.html), [global-storage](https://aptos-labs.github.io/move-book/global-storage.html), [functions](https://aptos-labs.github.io/move-book/functions.html), [variables](https://aptos-labs.github.io/move-book/variables.html), [equality-and-comparison](https://aptos-labs.github.io/move-book/equality-and-comparison.html), [move-versions](https://aptos-labs.github.io/move-book/move-versions.html): everything on Aptos syntax and rules above
- The Move Book (Sui): [hot-potato-pattern](https://move-book.com/programmability/hot-potato-pattern), [one-time-witness](https://move-book.com/programmability/one-time-witness), [storage-functions](https://move-book.com/storage/storage-functions), [macros](https://move-book.com/move-basics/macros), [references](https://move-book.com/move-basics/references); Move Reference (Sui): [abilities/object](https://move-book.com/reference/abilities/object), [primitive-types/integers](https://move-book.com/reference/primitive-types/integers); sample sources in `packages/samples/sources/`
- Move compiler test expectations (real error text): https://github.com/move-language/move/tree/main/language/move-compiler/tests/move_check (`locals/unused_resource`, `typing/seq_cannot_ignore_resource`, `borrows/return_borrowed_local_invalid`, `borrows/call_mutual_borrows_invalid`)
- [Resources paper](https://arxiv.org/abs/2004.05106): resource-safety theorem, what it does not guarantee, unformalized verifier
- [The Move Borrow Checker](https://arxiv.org/abs/2205.05181): tree-shaped values, references as paths, proved properties
- TACAS 2022 prover paper (`aptos-core/third_party/move/move-prover/doc/paper21/`): borrow rules, non-erasable generics
- [2019 whitepaper](https://diem-developers-components.netlify.app/papers/diem-move-a-language-with-programmable-resources/2020-05-26.pdf): "No dynamic dispatch"
- AIP-112 (function values, reentrancy, `#[persistent]`): https://github.com/aptos-foundation/AIPs/blob/main/aips/aip-112-function-values-the-move-vm.md
- Aptos Move security guidelines (`&mut` as capability, `mem::swap`, function values): https://aptos.dev/build/smart-contracts/move-security-guidelines
- Certora, "Sui Move Security: What the Language Guarantees and What It Misses" (2026-11-12; Cetus code, Aftermath): https://www.certora.com/blog/sui-move-security-language-guarantees-misses
- Zellic, "The Billion Dollar Bug" (verifier CFG bug, 2023): https://www.zellic.io/blog/the-billion-dollar-move-bug/ (summary via search results; the page itself was not read in full)
- Hexens disclosure coverage (2026): https://hexens.io/research and https://www.blockchainposts.com/en/blog/aptos-move-vm-stale-cache-type-confusion-hexens (secondary)
