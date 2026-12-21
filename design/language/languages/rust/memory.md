# Rust: memory model

Rust frees memory without a garbage collector and without reference counting by default. Every value has exactly one **owner** (the variable or field responsible for it); when the owner goes out of scope the compiler inserts a call to the value's destructor. Other code may **borrow** the value through references (`&T` shared, `&mut T` exclusive) that the **borrow checker** proves cannot outlive the owner and cannot alias a mutation. Shared ownership (`Rc`, `Arc`) and run-time-checked mutation (`RefCell`, `Mutex`) are library types, built on `unsafe` code the compiler does not check. Back to [overview](overview.md).

| | |
| --- | --- |
| Mechanism | Ownership + borrowing (static); opt-in RC (`Rc`, `Arc`) and run-time borrow flags (`RefCell`) as libraries |
| Decided when | Frees and borrow validity: compile time. `Rc`/`Arc` counts, `RefCell` flags, `Mutex` locks: run time |
| GC? | No |
| RC? | Only where the programmer writes `Rc`/`Arc` (non-atomic and atomic counts) |
| Annotations | Lifetimes `'a` in signatures and structs that hold borrows (elided in most functions); `mut`; `move` on closures; `&`/`&mut`/owned choice at every parameter |
| Can go wrong at run time | Leaks (`Rc` cycles, `mem::forget`), `RefCell` and `Mutex` panics or deadlocks, OOM (aborts by default), stack overflow, logic races. Use-after-free, double free and data races are ruled out in safe code; `unsafe` code can cause any of them |

Every snippet is labelled **(real)** (copied or lightly abridged from a cited source, compiler output as printed there) or **(sketch)** (written for this page, not compiled). Nothing was compiled for this page.

## 1. The model in one example

**(sketch)**

```rust
fn longest_line(text: &str) -> &str {            // borrows `text`, returns a borrow of the same input
    text.lines().max_by_key(|l| l.len()).unwrap_or("")
}

fn main() {
    let path = String::from("notes.txt");          // heap buffer, owned by `path`
    let text: String = std::fs::read_to_string(&path).unwrap(); // `&path` lends it to the call
    let first = longest_line(&text);               // `first` points into `text`'s heap buffer
    let words: Vec<&str> = first.split(' ').collect(); // Vec on the heap holding (ptr, len) pairs into `text`
    println!("{} words", words.len());
    drop(path);                                    // explicit early free of `path`'s buffer
}                                                  // scope ends: `words` freed, then `text`; `first` is just a pointer
```

| Value | Lives | Who frees it, when |
| --- | --- | --- |
| `path`'s bytes | Heap; `path` itself is a (ptr, capacity, len) triple on the stack | `drop(path)` moves it into `drop`, whose parameter goes out of scope there |
| `text`'s bytes | Heap | Destructor call the compiler inserts at the closing `}` |
| `first` | Stack: a fat pointer (address, length) into `text` | Nothing to free; the checker proves it is not used after `text` is gone |
| `words` | Stack header + heap array of fat pointers | Inserted destructor at `}`; it runs **before** `text`'s, because locals drop in reverse declaration order |

What the compiler checked: `first` and `words` borrow `text`, so `text` may not be moved, mutated or dropped while they are used. What runs at run time: `malloc` for each buffer, `free` in each destructor, and nothing else. No counts, no flags, no scanning.

## 2. Where values live

Every value has a size known at compile time (`Sized`) unless it is a slice, `str` or `dyn Trait`. Sized values live inline wherever their owner is: a local is on the stack, a field is inside its struct, a `Vec` element is in the vector's heap buffer. The heap is used only through types that allocate: `Box`, `Vec`, `String`, `Rc`, `Arc`, `HashMap` and the like.

| Place | How a value gets there |
| --- | --- |
| Registers / stack | Locals and temporaries; a struct of three `u64`s is 24 bytes on the stack, not a pointer |
| Inside another value | Fields and array elements are stored inline (no boxing) |
| Heap, one owner | `Box<T>`, `Vec<T>`, `String` |
| Heap, shared | `Rc<T>`, `Arc<T>` (value plus strong and weak counts in one allocation) |
| Static memory | `static`, string literals (`&'static str`), `Box::leak` |
| A user arena | `bumpalo::Bump`, `typed_arena::Arena`; references have the arena's lifetime (§8) |

Values are **unboxed** by default (stored directly, not behind a pointer); boxing is explicit. Recursive types therefore need an explicit `Box` to have a finite size. **(sketch)**

```rust
enum List { Cons(i32, List), Nil }        // error[E0072]: recursive type `List` has infinite size
enum List { Cons(i32, Box<List>), Nil }   // ok: the Box is one pointer
```

### Layout control

The default representation lets the compiler reorder fields and use **niches** (bit patterns a type never uses, such as 0 for a reference) to store enum tags for free: `Option<&T>`, `Option<Box<T>>` and `Option<NonZeroU32>` are the size of the inner type. `#[repr(C)]` fixes C layout for FFI, `#[repr(transparent)]` makes a one-field wrapper identical to its field, `#[repr(u8)]` fixes an enum's tag, `#[repr(packed)]` and `#[repr(align(N))]` control alignment. Values are moved by `memcpy`; a move never runs user code (there are no move constructors), which is why self-referential values need `Pin` (§5).

## 3. Who frees, and when

The compiler inserts **drop glue**: at each point where an owned value goes out of scope without having been moved, it calls `Drop::drop` (if the type implements it) and then drops each field. **Drop order** is fixed: locals in reverse order of declaration, struct fields in declaration order, temporaries at the end of their statement (with lifetime extension for `let x = &temp()`; edition 2024 shortened some temporary scopes in `if let` and tail expressions).

When a value is moved only on some paths, the compiler adds a hidden **drop flag** (a boolean on the stack) and checks it at scope end. **(sketch)**

```rust
let s = String::from("x");
if cond() { consume(s); }   // moved on one path only
// at `}`: `if drop_flag_s { drop(s) }` (inserted by the compiler)
```

| Operation | Cost at run time |
| --- | --- |
| Create / free an owned heap value | One allocator call each (`malloc`/`free` or the configured global allocator) |
| Move | `memcpy` of the value's inline bytes (a `Vec` move copies 24 bytes, not the buffer); often optimised away |
| `&T` / `&mut T` borrow | A pointer; zero checks at run time |
| `Rc::clone` / drop | Non-atomic increment / decrement (plus free at zero) |
| `Arc::clone` / drop | Atomic increment / decrement |
| `RefCell::borrow` / `borrow_mut` | Read-modify-write of a counter, branch to panic on conflict |
| `Mutex::lock` | Atomic compare-and-swap; may block |

`Box::new` of a large value may build it on the stack first and copy it into the heap; Rust has no guaranteed **placement new** (constructing directly in the destination). "In-place initialization" is a 2026 project goal driven by the Linux kernel ([goals](https://goals.rust-lang.org/2026/goals.html)).

## 4. Static vs runtime: what is checked when

| Property | When | By what |
| --- | --- | --- |
| No use after free / use after move | Compile time | Ownership + borrow checker |
| No double free | Compile time | Moves make the source unusable |
| A reference never outlives its referent | Compile time | Lifetimes |
| No mutation through a shared reference | Compile time (except interior mutability) | `&` vs `&mut` |
| No iterator invalidation | Compile time | A `&mut` method cannot run while an iterator borrows the collection |
| No data races | Compile time | `Send`/`Sync` auto traits + aliasing XOR mutation |
| Array/slice bounds | Run time (panics); removed when LLVM proves them | Bounds checks |
| Integer overflow | Run time in debug builds (panic); wraps in release unless configured | Overflow checks |
| `RefCell` borrow conflicts | Run time | Borrow counter; panics |
| Lock-order / deadlock freedom | Not at all | — |
| Leak freedom | Not at all | Explicitly not a safety property (§9) |
| Unsafe code obeys the aliasing rules | Not at all at compile time; dynamically by Miri in tests | Stacked/Tree Borrows (§12) |
| Stack depth | Not at all | Guard page turns overflow into an abort |

## 5. Aliasing, sharing and mutation

The core rule, as the Book states it: "At any given time, you can have *either* one mutable reference *or* any number of immutable references" and "References must always be valid" ([Book ch. 4.2](https://doc.rust-lang.org/book/ch04-02-references-and-borrowing.html)). This is often called **aliasing XOR mutation**.

### Moves, `Copy`, `Clone`, `Drop`

Assignment and argument passing **move** a value unless its type is `Copy`. **(real, [Book ch. 4.1](https://doc.rust-lang.org/book/ch04-01-what-is-ownership.html))**

```rust
fn main() {
    let s1 = String::from("hello");
    let s2 = s1;

    println!("{s1}, world!");
}
```

```text
error[E0382]: borrow of moved value: `s1`
 --> src/main.rs:5:16
  |
2 |     let s1 = String::from("hello");
  |         -- move occurs because `s1` has type `String`, which does not implement the `Copy` trait
3 |     let s2 = s1;
  |              -- value moved here
4 |
5 |     println!("{s1}, world!");
  |                ^^ value borrowed here after move
  |
help: consider cloning the value if the performance cost is acceptable
  |
3 |     let s2 = s1.clone();
  |                ++++++++
```

| Trait | Meaning | Who implements |
| --- | --- | --- |
| `Copy` | Duplication is a bitwise copy; the source stays usable | Derived; only for types whose fields are all `Copy` and that have no `Drop` |
| `Clone` | Explicit, possibly expensive duplication (`.clone()`) | Derived or hand-written |
| `Drop` | Destructor: runs when the owner goes out of scope | Hand-written; a type cannot be both `Copy` and `Drop` |

### Shared and mutable borrows

Two mutable borrows at once are rejected. **(real, Book ch. 4.2)**

```rust
let mut s = String::from("hello");

let r1 = &mut s;
let r2 = &mut s;

println!("{r1}, {r2}");
```

```text
error[E0499]: cannot borrow `s` as mutable more than once at a time
 --> src/main.rs:5:14
  |
4 |     let r1 = &mut s;
  |              ------ first mutable borrow occurs here
5 |     let r2 = &mut s;
  |              ^^^^^^ second mutable borrow occurs here
6 |
7 |     println!("{r1}, {r2}");
  |                -- first borrow later used here
```

So is a mutable borrow while shared ones are live. **(real, Book ch. 4.2)**

```rust
let mut s = String::from("hello");

let r1 = &s; // no problem
let r2 = &s; // no problem
let r3 = &mut s; // BIG PROBLEM

println!("{r1}, {r2}, and {r3}");
```

```text
error[E0502]: cannot borrow `s` as mutable because it is also borrowed as immutable
 --> src/main.rs:6:14
  |
4 |     let r1 = &s; // no problem
  |              -- immutable borrow occurs here
5 |     let r2 = &s; // no problem
6 |     let r3 = &mut s; // BIG PROBLEM
  |              ^^^^^^ mutable borrow occurs here
7 |
8 |     println!("{r1}, {r2}, and {r3}");
  |                -- immutable borrow later used here
```

Moving a value out while it is borrowed is E0505. **(real, [E0505](https://doc.rust-lang.org/error_codes/E0505.html))**

```rust
struct Value {}

fn borrow(val: &Value) {}

fn eat(val: Value) {}

fn main() {
    let x = Value{};
    let _ref_to_val: &Value = &x;
    eat(x);              // error[E0505]: cannot move out of `x` because it is borrowed
    borrow(_ref_to_val);
}
```

### Lifetimes and elision

A **lifetime** is the compiler's name for the span of code during which a borrow must stay valid. A borrow that outlives its referent is E0597. **(real, [Book ch. 10.3](https://doc.rust-lang.org/book/ch10-03-lifetime-syntax.html), Listing 10-16)**

```rust
fn main() {
    let r;

    {
        let x = 5;
        r = &x;
    }

    println!("r: {r}");
}
```

```text
error[E0597]: `x` does not live long enough
 --> src/main.rs:6:13
  |
5 |         let x = 5;
  |             - binding `x` declared here
6 |         r = &x;
  |             ^^ borrowed value does not live long enough
7 |     }
  |     - `x` dropped here while still borrowed
8 |
9 |     println!("r: {r}");
  |                   - borrow later used here
```

A temporary dropped while borrowed is E0716. **(real, [E0716](https://doc.rust-lang.org/error_codes/E0716.html))**

```rust
fn foo() -> i32 { 22 }
fn bar(x: &i32) -> &i32 { x }
let p = bar(&foo());
         // ------ creates a temporary
let q = *p;
```

Lifetimes are written in a signature only when the compiler cannot tell which input a returned borrow comes from. **Lifetime elision** fills the rest with three rules (Book ch. 10.3, paraphrased): each reference parameter gets its own lifetime; if there is exactly one input lifetime it is given to all outputs; if one input is `&self` or `&mut self`, its lifetime is given to all outputs. Otherwise the signature needs names. **(real, Book ch. 10.3)**

```rust
fn longest<'a>(x: &'a str, y: &'a str) -> &'a str {
    if x.len() > y.len() { x } else { y }
}
```

Without `<'a>` this is `error[E0106]: missing lifetime specifier`. A function that returns a borrow of a local gets E0106 too, with the help text "this function's return type contains a borrowed value, but there is no value for it to be borrowed from" and a suggestion to return an owned `String` (Book ch. 4.2).

### Variance

**Variance** decides whether a longer-lived borrow can be used where a shorter one is expected through a type constructor (table on [type-system](type-system.md#subtyping-and-variance)). `&'a T` is covariant in `T` but `&'a mut T` is invariant, because otherwise a short-lived reference could be written into a long-lived slot. **(real, [Nomicon: subtyping](https://doc.rust-lang.org/nomicon/subtyping.html))**

```rust
fn assign<T>(input: &mut T, val: T) {
    *input = val;
}

fn main() {
    let mut hello: &'static str = "hello";
    {
        let world = String::from("world");
        assign(&mut hello, &world);
    }
    println!("{hello}"); // use after free 😿
}
```

```text
error[E0597]: `world` does not live long enough
  --> src/main.rs:9:28
   |
6  |     let mut hello: &'static str = "hello";
   |                    ------------ type annotation requires that `world` is borrowed for `'static`
...
9  |         assign(&mut hello, &world);
   |                            ^^^^^^ borrowed value does not live long enough
10 |     }
   |     - `world` dropped here while still borrowed
```

`Cell<T>` and `UnsafeCell<T>` are invariant for the same reason. 1.98 relaxed one case: a `&mut` may now be shortened during an unsizing coercion even in an invariant position (`Cell<&'long mut i32>` to `Cell<&'short mut dyn Send>`).

### NLL and Polonius

The original borrow checker (2015–2018) ended borrows at the closing brace of their scope. **Non-lexical lifetimes** (NLL), on by default since 2018 and the only checker since 2019, end a borrow at its last use, so this compiles. **(real, Book ch. 4.2)**

```rust
let mut s = String::from("hello");

let r1 = &s; // no problem
let r2 = &s; // no problem
println!("{r1} and {r2}");
// Variables r1 and r2 will not be used after this point.

let r3 = &mut s; // no problem
println!("{r3}");
```

NLL is not **flow-sensitive** about outlives constraints: if a borrow is returned on one branch, NLL treats it as live on every branch. **Polonius** is the analysis that fixes this. Its "Alpha" subset accepts the classic case. **(real, [Rust blog, 2026-08-04](https://blog.rust-lang.org/2026/08/04/enabling-polonius-alpha-on-nightly/))**

```rust
fn get_mut_or_default<'r, K: Hash + Eq + Copy, V: Default>(
    map: &'r mut HashMap<K, V>,
    key: K,
) -> &'r mut V {
    match map.get_mut(&key) {
        Some(value) => value,
        None => {
            map.insert(key, V::default());
            map.get_mut(&key).unwrap()
        }
    }
}
```

and still rejects loops that reborrow conditionally, which full Polonius would accept. **(real, same post)**

```rust
struct X { next: Option<Box<X>> }

fn conditional() {
    let mut b = Some(Box::new(X { next: None }));
    let mut p = &mut b;
    while let Some(now) = p {
        if true {
            p = &mut now.next;
        }
    }
}
```

**Status on 2026-12-20:** Polonius Alpha is the default on **nightly** since nightly-2026-08-06 (opt out with `-Zpolonius=off`); it is **not** in stable 1.100.1 or beta 1.101 (whose notes contain no borrow-checker change), and no stabilization PR or FCP is linked from the tracking issue [#160456](https://github.com/rust-lang/rust/issues/160456) (10 of 11 sub-issues done). The blog post said "we are aiming to stabilize prior to the end of the year" and "there are no known remaining issues with the subset"; the 2026 goal page still lists "one known soundness issue remaining (related to dead regions outlived by opaque types)", and in October 2026 several issues were filed about Polonius losing a borrow captured by an `impl Trait` value passed through a closure (#164337, #164546). Cost: it "currently does strictly equal or more work compared to NLL"; on the top 10,000 crates regressions were "relatively few"; "The worst case we've seen is a 2-3x regression" (same post).

### Two-phase borrows

`v.push(v.len())` looks like it takes `&mut v` and then reads `v`. It compiles because the autoref borrow is **two-phase**: "first act as shared borrows in a 'reservation' phase and can later be 'activated' into a full mutable borrow" ([rustc dev guide](https://rustc-dev-guide.rust-lang.org/borrow-check/two-phase-borrows.html)). It applies to method-call autorefs, mutable reborrows in function arguments, and compound assignment operators; an explicit `&mut` is never two-phase. **(real, dev guide)**

```rust
// Case 1:
let mut v = Vec::new();
v.push(v.len());
// ...expanded:
let temp1 = &two_phase v;
let temp2 = v.len();
Vec::push(temp1, temp2);
```

### Reborrowing

A `&mut T` is not `Copy`, yet passing it to a function does not consume it: the compiler inserts an implicit **reborrow** `&mut *r`, a new, shorter mutable borrow derived from `r`, during which `r` is unusable. **(sketch)**

```rust
fn bump(x: &mut i32) { *x += 1 }

let mut n = 0;
let r = &mut n;
bump(r);          // really bump(&mut *r): r is reborrowed, not moved
bump(r);          // r usable again
let r2 = r;       // a plain `let` moves r: no implicit reborrow here
// bump(r);       // error[E0382]: borrow of moved value: `r`
```

Implicit reborrows happen only where the expected type is known to be `&mut`; generic parameters (`T` instantiated as `&mut U`) move instead. User types that act like references (`Pin<&mut T>`, `Option<&mut T>`) have no implicit reborrow, which is why APIs write `pin.as_mut()`; "Reborrow traits" is a 2026 experiment.

### Slices, iterators and iterator invalidation

A **slice** `&[T]`/`&mut [T]` is a borrowed view (pointer + length) into an array, `Vec` or other contiguous storage. Iterators borrow their collection for as long as they live, so modifying the collection during iteration is a compile error rather than undefined behaviour. **(sketch)**

```rust
let mut v = vec![1, 2, 3];
for x in &v {
    if *x == 2 { v.push(4); }   // error[E0502]: cannot borrow `v` as mutable because it is also borrowed as immutable
}
for x in v.iter_mut() { *x *= 2; }   // fine: mutation through the iterator's &mut items
v.retain(|x| *x != 4);               // in-place removal is a method, not a loop over indices
```

Disjoint mutable access to one slice is possible only through APIs built on `unsafe` (`split_at_mut`, `chunks_mut`, `iter_mut`), because the checker cannot see that indices `i` and `j` differ. 1.86 added `get_disjoint_mut`.

### In-place update

Mutating through `&mut` is always in place; there is no copy-on-write. A function that takes ownership and returns the value can mutate it in place too, since a move is a memcpy of the header, not the buffer (Rosetta 1).

## 6. Linearity, affinity, uniqueness in the types

| Concept | Rust |
| --- | --- |
| **Affine** (used at most once) | Every non-`Copy` type. Moves consume; dropping is always allowed |
| **Linear** (used exactly once) | None. `#[must_use]` is a warning; `mem::forget` is safe (§9) |
| **Unique** reference | `&mut T`: guaranteed to be the only usable path to the value while it lives |
| Unrestricted | `Copy` types; `&T` is `Copy` |
| Polymorphism over modes | None: owned/shared/mutable versions of each API are written separately (`iter`/`iter_mut`/`into_iter`) |
| Inference | Lifetimes inferred within bodies; capture modes of closures inferred; parameter modes always written |

Proposals for linear-ish types exist only as goals: "Immobile types and guaranteed destructors" (2026) and the `Move`/`Forget` implicit-default traits that the next-generation trait solver is said to unblock ([type-system](type-system.md#marker-traits-and-auto-traits)).

## 7. Closures

A closure is an anonymous struct holding its captures plus a call method. The compiler infers, per captured variable, whether to capture by shared reference, mutable reference or by value, choosing the weakest mode the body needs; `move` forces by-value. Which call traits it implements follows from what the body does with captures.

| Trait | Body may | Call with | Called how often |
| --- | --- | --- | --- |
| `Fn` | Read captures | `&self` | Many times, even concurrently if `Sync` |
| `FnMut` | Mutate captures | `&mut self` | Many times, one at a time |
| `FnOnce` | Consume (move out of) captures | `self` | Once |

Every `Fn` is `FnMut`, and every `FnMut` is `FnOnce`. A closure lives wherever its value is put: on the stack by default, in a `Box<dyn Fn>` when stored or returned as a trait object. It is `Clone`/`Copy`/`Send`/`Sync` exactly when its captures are.

A closure that borrows a local cannot outlive it. Thread spawning requires `'static`, so the borrowed form fails. **(real, [Book ch. 16.1](https://doc.rust-lang.org/book/ch16-01-threads.html), Listing 16-3)**

```rust
use std::thread;

fn main() {
    let v = vec![1, 2, 3];

    let handle = thread::spawn(|| {
        println!("Here's a vector: {v:?}");
    });

    handle.join().unwrap();
}
```

```text
error[E0373]: closure may outlive the current function, but it borrows `v`, which is owned by the current function
 --> src/main.rs:6:32
  |
6 |     let handle = thread::spawn(|| {
  |                                ^^ may outlive borrowed value `v`
7 |         println!("Here's a vector: {v:?}");
  |                                     - `v` is borrowed here
  |
note: function requires argument type to outlive `'static`
...
help: to force the closure to take ownership of `v` (and any other referenced variables), use the `move` keyword
  |
6 |     let handle = thread::spawn(move || {
  |                                ++++
```

### Disjoint captures (edition 2021)

Since edition 2021 a closure captures the **places** it uses (`a.x`), not whole variables (`a`). **(real, [Edition Guide](https://doc.rust-lang.org/edition-guide/rust-2021/disjoint-capture-in-closures.html))**

```rust
let a = SomeStruct::new();
drop(a.x); // Move out of one field of the struct
println!("{}", a.y); // Ok: Still use another field of the struct
let c = || println!("{}", a.y); // Error: Tries to capture all of `a`
c();
```

"Starting in Rust 2021 ... the above example will compile fine." The guide warns this can change drop order (a moved field drops with the closure, the rest with the variable) and auto traits: a closure that used to capture a `Send` wrapper `px` now captures the non-`Send` raw pointer `px.0`. Capture precision is still being adjusted: 1.94 made capturing "consistent and correct" around patterns ("can cause the borrow checker to complain where it previously didn't, or cause `Drop` to run at a different point in time"), and 1.100 made `if let` captures more precise ("This may cause new errors") ([RELEASES.md](https://github.com/rust-lang/rust/blob/master/RELEASES.md)).

Closures cannot be serialized: their types are anonymous and their captures may be references. Async closures (`async ||`, stable 1.85) add `AsyncFn`/`AsyncFnMut`/`AsyncFnOnce`, whose returned future may borrow the closure's captures ([effects](effects.md#async-closures-and-async-fn-in-traits)).

## 8. Cyclic and shared data

Ownership is a tree: each value has one owner, so a structure where two nodes point at each other, or a child points at its parent, cannot be expressed with owning pointers and plain references. The options:

| Technique | Checked | Cost |
| --- | --- | --- |
| `Rc<RefCell<T>>` + `Weak` back-edges | Run time (counts, borrow flags) | Count traffic, panics on conflicting borrows, leaks if a cycle of strong `Rc`s forms |
| `Arc<Mutex<T>>` / `Arc<RwLock<T>>` | Run time, thread-safe | Atomics, locking, possible deadlock |
| Indices into a `Vec` (arena + `usize` ids) | Bounds checks; stale ids are logic errors | No compiler help with dangling ids |
| Generational indices (`slotmap`, `thunderdome`) | Run time version compare | Index + version per access; see [memory-concepts §9.2](../../memory-concepts.md#92-slot-maps-and-generational-indices) |
| Borrowing arena (`typed_arena`, `bumpalo`): nodes `&'arena Node<'arena>` with `Cell` links | Compile time | Nothing is freed until the arena is; the lifetime infects every type |
| Raw pointers (`*mut Node`, `NonNull`) | Not at all | `unsafe`; std's `LinkedList` and `BTreeMap` are written this way |

A doubly linked list is the community's standard example of "fighting the borrow checker"; the tutorial "Learning Rust With Entirely Too Many Linked Lists" exists because of it. Shared immutable data needs no cell: `Rc<T>`/`Arc<T>` give shared read-only access, and `Rc::make_mut`/`Arc::make_mut` give copy-on-write. 1.100 added `Rc::map` and `Arc::map`.

`Rc` is not `Send`; it uses plain integer counts in a `Cell` ("`Rc<T>` maintains its reference counts within a `Cell<T>`", [`std::cell`](https://doc.rust-lang.org/std/cell/index.html)). If `mem::forget` overflowed the count, `Rc` would allow use-after-free; "The standard library's stance is to just abort" ([Nomicon: leaking](https://doc.rust-lang.org/nomicon/leaking.html)).

### Interior mutability

**Interior mutability** is mutation through a shared reference `&T`, allowed only inside `UnsafeCell<T>`, the one primitive that tells the compiler "this may change behind a `&`". Everything below is built on it. The std docs call it "something of a last resort" ([`std::cell`](https://doc.rust-lang.org/std/cell/index.html)).

| Type | Mechanism | Fails how | Thread-safe version |
| --- | --- | --- | --- |
| `Cell<T>` | Move values in and out; never hands out `&T` to the inside | Cannot fail | `Atomic*` (for integers, bool, pointers) |
| `RefCell<T>` | Run-time borrow counter: "Borrows for `RefCell<T>`s are tracked at _runtime_" | Panics on a conflicting borrow (`try_borrow` returns `Err`) | `RwLock<T>` / `Mutex<T>` |
| `OnceCell<T>` / `LazyCell` | Write once, then `&T` without checks | `set` returns `Err` | `OnceLock` / `LazyLock` |
| `Mutex<T>` | OS lock; guard object releases on drop | Blocks; **poisoned** if a holder panicked | (already) |
| `AtomicUsize` etc. | Hardware atomics with an explicit memory ordering | Cannot fail | (already) |

**(real, [`RefCell::borrow`](https://doc.rust-lang.org/std/cell/struct.RefCell.html) docs, "This example panics")**

```rust
use std::cell::RefCell;

let c = RefCell::new(5);

let m = c.borrow_mut();
let b = c.borrow(); // this causes a panic
```

`RefCell` is the borrow checker moved to run time: the same rules, checked by a counter, failing with a panic instead of a compile error.

## 9. Resources that are not memory

Files, sockets, locks and transactions are owned values whose `Drop` releases them (RAII, "resource acquisition is initialization"). `File`'s drop closes the descriptor (and ignores errors; call `sync_all` to see them); `MutexGuard`'s drop unlocks. On an early `return`, a `?` error or a panic that unwinds, every live owner is dropped, in reverse order.

### Leaks are safe: the Leakpocalypse

Rust does not guarantee destructors run. `std::mem::forget` is a safe function; `Rc` cycles, `Box::leak` and `panic = "abort"` also skip them. The Nomicon: "*unsafe* code cannot rely on destructors to be run in order to be safe" ([Nomicon: leaking](https://doc.rust-lang.org/nomicon/leaking.html)). This was settled in 2015, two months before 1.0, when the scoped-thread API `thread::scoped` turned out to be unsound: its `JoinGuard` joined the thread on drop, and forgetting the guard let the thread keep using freed stack data. **(real, Nomicon)**

```rust
let mut data = Box::new(0);
{
    let guard = thread::scoped(|| {
        // This is at best a data race. At worst, it's also a use-after-free.
        *data += 1;
    });
    // Because the guard is forgotten, expiring the loan without blocking this
    // thread.
    mem::forget(guard);
}
// So the Box is dropped here while the scoped thread may or may not be trying
// to access it.
```

The API was removed (#24292), `mem::forget` was made safe, and `std::thread::scope` (1.63) later did it soundly with a closure: the scope function itself joins every thread before returning, so no guard can be forgotten ([effects](effects.md#structured-concurrency-and-its-gaps)). Library types that could be corrupted by a forgotten guard use **leak amplification**: `Vec::drain` sets the vector's length to 0 up front, so forgetting the `Drain` "all that does is *leak even more*".

### Drop order, panics, unwinding vs abort

| Situation | What runs |
| --- | --- |
| Normal scope exit | Drops, reverse declaration order |
| `?` / early `return` | Same |
| Panic with `panic = "unwind"` (default) | Unwinder walks frames, running drops ("landing pads"); stops at thread boundary or `catch_unwind` |
| Panic inside a `Drop` while already unwinding | Process aborts |
| `panic = "abort"`, `process::exit`, OOM (by default) | Nothing; the OS reclaims memory and file descriptors |
| `Mutex` held by a panicking thread | The mutex becomes **poisoned**; later `lock()` returns `Err(PoisonError)` |

A `Drop::drop` cannot return an error or `await` ([effects](effects.md#async-drop)). 1.100's `DropGuard` packages "run this on scope exit unless dismissed".

## 10. Effects, continuations and async

Rust has no user continuations. The only suspendable computations are compiler-generated state machines (`async` and, on nightly, coroutines/`gen`), and they are **one-shot**: a future is polled to completion once and cannot be cloned to resume twice. So the multi-shot problem (duplicating captured owned values) cannot arise, but two other memory problems do.

### Pin and self-referential data

An `async fn` keeps its locals in the future across `.await`. If one local borrows another, the future points into itself; moving the future would leave that pointer dangling. `Pin<P>` is a pointer wrapper promising the pointee will "Not be *moved* out of its memory location" and will "remain *valid* at that same memory location" until dropped ([`std::pin`](https://doc.rust-lang.org/std/pin/index.html)). Types that do not care implement the auto trait `Unpin` and are unaffected. The std docs' own self-referential struct needs raw pointers and `PhantomPinned`. **(real, `std::pin`, abridged)**

```rust
/// This is a self-referential struct because `self.slice` points into `self.data`.
struct Unmovable {
    /// Backing buffer.
    data: [u8; 64],
    /// Points at `self.data` which we know is itself non-null. Raw pointer because we can't do
    /// this with a normal reference.
    slice: NonNull<[u8]>,
    /// Suppress `Unpin` so that this cannot be moved out of a `Pin` once constructed.
    _pin: PhantomPinned,
}

impl Unmovable {
    fn new() -> Pin<Box<Self>> {
        let res = Unmovable { data: [0; 64], slice: NonNull::from(&[]), _pin: PhantomPinned };
        let mut boxed = Box::new(res);
        boxed.slice = NonNull::from(&boxed.data);
        let pin = Box::into_pin(boxed);
        pin
    }
}
```

The **drop guarantee**: a pinned value's memory may not be reused until its `drop` has run, which is what lets intrusive lists (the Linux kernel's, tokio's timer wheel) store pointers to pinned nodes. Pin is widely regarded as the hardest part of the language: 1.97 removed deref coercions from `pin!` because they were unsound, 1.99 changed `Pin::new_unchecked`'s safety invariants, and "Pin ergonomics" (`&pin mut` borrows) is an experiment whose April 2026 update found "the current approach of handling pinned borrows may be incorrect" ([April 2026 goals update](https://blog.rust-lang.org/2026/05/18/project-goals-2026-04/)). Self-referential structs outside async (a buffer plus parsed slices into it) still need crates such as `ouroboros`/`self_cell` or indices.

### Cancellation and borrows across `.await`

Cancelling a future drops it at its current `.await`, running the destructors of its live locals ([effects](effects.md#cancellation-by-drop-and-cancellation-safety)). Spawned tasks must be `'static`, so they cannot borrow the spawner's stack; borrowing work runs inside one task (`join!`, `select!`). Holding a non-`Send` value (an `Rc`, a `RefCell` guard, a `std::sync::MutexGuard`) across an `.await` makes the whole future non-`Send` and unspawnable on a multi-threaded runtime ([effects](effects.md#the-send-bound-problem)).

## 11. Concurrency

`Send` ("may be moved to another thread") and `Sync` ("`&T` may be shared between threads") are auto traits: a type has them when all its fields do ([type-system](type-system.md#marker-traits-and-auto-traits)). `Rc` is neither; `Arc<T>` is both when `T: Send + Sync`; `Cell`/`RefCell` are `Send` but not `Sync`; `Mutex<T>` is `Sync` when `T: Send`. `thread::spawn` requires `F: Send + 'static`. Together with "one `&mut` or many `&`", this makes **data races** (two threads accessing one location, at least one writing, without synchronisation) impossible in safe code. Race conditions in logic, deadlocks and livelocks remain possible.

**(sketch)**

```rust
use std::sync::{Arc, Mutex};
let counter = Arc::new(Mutex::new(0));
let hs: Vec<_> = (0..4).map(|_| {
    let c = Arc::clone(&counter);
    std::thread::spawn(move || *c.lock().unwrap() += 1)
}).collect();
for h in hs { h.join().unwrap(); }

let rc = std::rc::Rc::new(5);
std::thread::spawn(move || println!("{rc}"));
// error[E0277]: `Rc<i32>` cannot be sent between threads safely
```

Atomics expose the C++20 memory model (`Relaxed`, `Acquire`, `Release`, `AcqRel`, `SeqCst`); their correctness is not checked. `Send` and `Sync` can be implemented manually with `unsafe impl`, which is how lock-free crates (`crossbeam`) and FFI wrappers declare thread safety.

## 12. Escape hatches

`unsafe` blocks unlock five abilities: dereference raw pointers, call `unsafe fn` (including FFI), access `static mut`, implement `unsafe` traits (`Send`, `Sync`, `GlobalAlloc`), and access `union` fields. They do not turn off the borrow checker for references. Everything else stays checked.

### Obligations and the aliasing model

Inside `unsafe`, the programmer must avoid **undefined behaviour** (UB: anything the compiler may assume never happens): dangling or misaligned dereferences, data races, invalid values (a `bool` that is 3, a null reference), and violating the **aliasing rules** for references. The aliasing rules are what let the compiler treat `&mut T` like C's `restrict` and `&T` as immutable, but they are not yet fixed in the language specification. Two candidate models exist, both implemented in **Miri** (an interpreter for Rust's mid-level IR that detects UB in tests):

| Model | Idea | Status (2026-12-20) |
| --- | --- | --- |
| **Stacked Borrows** (Jung et al., POPL 2020) | Each location keeps a stack of permitted pointer tags; using a pointer pops everything above it | **Miri's default** ("Violations of the Stacked Borrows rules") |
| **Tree Borrows** (Villani, Hostert, Dreyer, Jung, PLDI 2025, Distinguished Paper) | A tree of borrows per allocation with per-node permission state machines; handles two-phase borrows and more real code | Opt-in: `-Zmiri-tree-borrows`; the Miri README says it "is even more experimental than Stacked Borrows" and "the eventual final aliasing model of Rust will be stricter than Tree Borrows" |

On the 30,000 most-downloaded crates, Tree Borrows rejected 54% fewer test cases than Stacked Borrows ("Borrow UB" in 3,023 tests vs 6,568 of 674,748; 31 tests newly rejected) ([PLDI 2025 paper](https://dl.acm.org/doi/10.1145/3735592)). Neither model is normative; "Normative Documentation for Sound `unsafe` Rust", "MiniRust"/"End-to-End Executable Rust Specification" and "BorrowSanitizer" (a run-time checker for aliasing violations in native code) are 2026 goals. Miri "fundamentally cannot ensure that your code is *sound*": it tests one execution, has no networking, and has limited FFI ([Miri README](https://github.com/rust-lang/miri)).

**(sketch)** what Stacked Borrows rejects:

```rust
let mut x = 0;
let p = &mut x as *mut i32;
let r = &mut x;        // creating a new &mut invalidates `p` under both models
unsafe { *p = 1; }     // Miri: UB (p's tag no longer in the borrow stack/tree)
*r = 2;
```

Recent releases keep tightening this area: `&raw const`/`&raw mut` (1.82) create raw pointers without an intermediate reference; 1.99 guaranteed "that the contents of an `UnsafeCell` can be accessed without going through `get`" and added a `raw_borrows_via_references` lint; strict-provenance APIs (`with_exposed_provenance`) describe pointer-integer casts.

### FFI and raw pointers

`*const T`/`*mut T` carry no lifetime and no aliasing guarantee. Ownership crosses FFI with `Box::into_raw`/`Box::from_raw`; the C side must call back into Rust to free. Lifetimes are not checked across the boundary.

### Allocators and `no_std`

The **global allocator** is chosen with `#[global_allocator]` (`System`, `mimalloc`, `jemalloc`, a bump allocator). Per-collection allocators became stable in **1.100**: the `Allocator` trait plus `Box::new_in`, `Vec::new_in`, `Vec::with_capacity_in`, `Box::allocator` and friends ("currently `Vec` and `Box`"; other collections are still to come under "Allocators 1.0") ([1.100 announcement](https://blog.rust-lang.org/2026/11/12/Rust-1.100.0/)). **(sketch)**

```rust
use std::alloc::{Allocator, Global};
fn scratch<A: Allocator>(alloc: A) -> Vec<u8, A> {
    let mut v = Vec::with_capacity_in(1024, alloc);    // allocates from `alloc`, frees back to it on drop
    v.extend_from_slice(b"hello");
    v
}
```

Allocation failure aborts by default (`handle_alloc_error`); `Vec::try_reserve` and `Box::try_new_in` return errors instead, which the kernel needs. `#![no_std]` crates link only `core` (no heap, no threads, no I/O); adding `extern crate alloc` brings `Box`/`Vec`/`String`/`Rc`/`Arc` on top of a user-provided global allocator. Embedded and kernel code live here, with `#[panic_handler]` defining what a panic does.

## 13. What can still go wrong

| Failure | In safe Rust | Why |
| --- | --- | --- |
| Use-after-free, double free, dangling reference | Ruled out | Ownership + lifetimes (modulo compiler soundness bugs, [type-system](type-system.md#soundness-and-known-holes)) |
| Data race | Ruled out | `Send`/`Sync` + aliasing XOR mutation |
| Iterator invalidation | Ruled out | Borrows |
| Null dereference | Ruled out | References are never null; `Option<&T>` |
| Buffer overflow | Ruled out (panics instead) | Bounds checks |
| Memory leak | Possible | `Rc` cycles, `mem::forget`, `Box::leak`, never-joined threads |
| `RefCell` borrow conflict | Possible (panic) | Run-time check |
| Deadlock | Possible | Not tracked |
| OOM | Possible (abort by default) | — |
| Stack overflow | Possible (abort via guard page) | Deep recursion; large stack values (`Box::new([0u8; 10_000_000])` may overflow before moving to the heap) |
| GC pauses | Not applicable | No GC; large `drop` of a deep structure can pause, and recursive drop of a long linked list can overflow the stack |
| Fragmentation | Possible | Depends on the allocator |
| Any of the above via `unsafe` or FFI | Possible | Programmer's obligation |

## 14. Proofs and erasure

The language has no prover, but ownership makes Rust unusually amenable to external verification, because `&mut` uniqueness removes most aliasing reasoning. RustBelt (POPL 2018) proved a model of the type system and core unsafe libraries sound in Iris/Coq. Prusti, Creusot (prophecies: `^x` is the value a mutable borrow will have when it ends), Verus (SMT with linear "tracked" ghost permissions), Aeneas (safe Rust translated to pure Lean functions with "backward functions" for `&mut`), Kani (bounded model checking) and Flux (refinement types) all build on it; see [verification](verification.md) and [memory-concepts §12.10](../../memory-concepts.md#1210-formal-verification). Lifetimes are erased before code generation: they influence nothing at run time, which is also why a borrow-checker bug is a soundness bug rather than a crash. A 2026 arXiv paper reports a verified abstract-interpretation implementation of the next-generation borrow-checking algorithm (arXiv 2611.06319; not read in full).

## 15. Other targets

Rust compiles to WebAssembly (`wasm32-unknown-unknown`, `wasm32-wasip1`/`wasip2`). On Wasm the memory model is unchanged: Rust objects live in the module's **linear memory** (one growable byte array), managed by an allocator compiled into the module (std uses dlmalloc on `wasm32-unknown-unknown`); the host's GC never sees them.

Through **wasm-bindgen** on a JavaScript host, the two worlds meet by handle in both directions:

| Direction | Mechanism | Lifetime |
| --- | --- | --- |
| Rust struct exported to JS | `Box::into_raw(Box::new(WasmRefCell::new(value))) as u32`; the generated JS class stores `this.ptr` | JS must call `.free()`; `WasmRefCell` adds "runtime checks for aliasing which are typically happening at compile time" ([guide](https://rustwasm.github.io/docs/wasm-bindgen/contributing/design/exporting-rust-struct.html)) |
| JS object held by Rust | `JsValue { idx: u32 }`, an index into a JS-side `heap` array used as a slab | `impl Drop for JsValue` calls `__wbindgen_object_drop_ref(idx)` ([guide](https://rustwasm.github.io/docs/wasm-bindgen/contributing/design/js-objects-in-rust.html)) |
| Borrowed JS argument (`&JsValue`) | A slot on a stack at the front of the same array; Rust wraps it in `ManuallyDrop` | Popped when the call returns |
| Rust closure passed to JS | `Closure<dyn FnMut(..)>` | Must be kept alive or `.forget()`-ten (leaked) |

**(real, wasm-bindgen guide, generated JS, abridged)**

```js
export class Foo {
    free() {
        const ptr = this.ptr;
        this.ptr = 0;
        wasm.__wbg_foo_free(ptr);
    }
    get() { return wasm.foo_get(this.ptr); }
}
```

"By default wasm-bindgen does use the TC39 weak references proposal if support is detected": a `FinalizationRegistry` frees Rust memory when the JS wrapper is collected, if the program forgets `.free()` ([weak references](https://wasm-bindgen.github.io/wasm-bindgen/reference/weak-references.html)). A cycle through both heaps (a JS closure capturing a Rust `Closure` that holds a `JsValue` to the closure) is invisible to both collectors and leaks. Rust does not target WasmGC or emit JavaScript directly. See [runtime](runtime.md).

## 16. Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| Android: memory-safety share of vulnerabilities fell from 76% (2019) to under 20% (2025); Rust code estimated at 0.2 vulnerabilities per million lines vs ~1,000 for C/C++; 4× lower rollback rate for medium/large changes, 25% less review time | Google Security Blog, "Rust in Android: move fast and fix things", 2025-11-13 | Medium: one org, unpublished raw counts; the 0.2/MLOC figure rests on one bug |
| Polonius Alpha: equal or more work than NLL; worst case 2–3× borrow-check slowdown on borrow-heavy crates | [Rust blog 2026-08-04](https://blog.rust-lang.org/2026/08/04/enabling-polonius-alpha-on-nightly/) | Project's own measurement; compile time, not run time |
| Tree Borrows accepts 54% more real-world test cases than Stacked Borrows, "slightly" fewer optimisations | [PLDI 2025](https://dl.acm.org/doi/10.1145/3735592) | Peer-reviewed; Miri-based |
| Ownership itself has zero run-time cost (borrows are plain pointers, frees are inserted calls) | Language design; not a measurement | Sound by construction; actual cost depends on allocator and on bounds/overflow checks |

I found no primary measurement of `Rc`/`RefCell` overhead in idiomatic programs worth quoting. memory-concepts.md §4.2 cites literature on atomic vs non-atomic counts.

## 17. What it costs the programmer

| Cost | Example |
| --- | --- |
| Choosing owned / `&` / `&mut` at every parameter and field | `fn f(s: String)` vs `&str` vs `&mut String`; three iterator methods per collection |
| Lifetime parameters on structs that borrow, propagating to users | `struct Parser<'a> { src: &'a str }` makes every holder generic over `'a` |
| Rejected but correct programs | Conditional return of a borrow before Polonius; conditional reborrow loops even after |
| Graphs, parent pointers, doubly linked lists, observers | `Rc<RefCell<_>>` + `Weak`, indices, arenas, or `unsafe` (§8) |
| Self-referential structs | Cannot be written with references; `Pin` + raw pointers, crates, or indices (§10) |
| Callbacks that mutate shared state | GUI/event code: a closure registered with a widget cannot hold `&mut` to app state; ends up `Rc<RefCell<State>>` |
| Async + borrows | `'static` tasks; non-`Send` guards across `.await`; no async drop; `Pin` in signatures |
| Methods that borrow all of `self` | `self.items.iter()` while calling `self.update()` fails even if `update` touches other fields; "view types" are a 2026 experiment |
| `.clone()` to satisfy the checker | Often the pragmatic fix; extra allocations |

The community name for this is "fighting the borrow checker". Error messages are a mitigating factor: each points at the conflicting borrows, the later use, and usually a fix (`clone`, `move`, `&mut`), as in E0382, E0373 and E0106 above.

## 18. Rosetta: six small tasks

### 1. In-place map

**(sketch)**

```rust
fn double_all(xs: &mut [i64]) {
    for x in xs.iter_mut() { *x *= 2; }
}

fn double_owned(mut xs: Vec<i64>) -> Vec<i64> {      // owned in, owned out
    xs.iter_mut().for_each(|x| *x *= 2);
    xs                                               // same buffer returned
}

fn to_f64(xs: Vec<i64>) -> Vec<f64> {
    xs.into_iter().map(|x| x as f64 * 2.0).collect() // std reuses the buffer here when layouts match (an optimisation, not a guarantee)
}
```

In place by construction: `&mut [i64]` is the unique handle, no allocation. Exclusive access is checked at compile time; nothing like Perceus's "is the count 1?" runs.

### 2. Call a closure twice

**(sketch)**

```rust
fn apply_twice<F: Fn(String) -> String>(f: F, x: String) -> String { f(f(x)) }

let suffix = String::from("!");                       // heap value captured by the closure
let out = apply_twice(|s| s + &suffix, String::from("hi"));   // captures `suffix` by &: Fn
```

Works: the closure borrows `suffix`, so it is `Fn`. If it consumed `suffix` (`move |s| s + suffix.as_str(); drop(suffix)` or `|s| { let t = suffix; s + &t }`), it would be only `FnOnce` and the call is rejected with `error[E0525]: expected a closure that implements the `Fn` trait, but this closure only implements `FnOnce`` (code real, wording from memory, **unverified**). Taking `F: FnMut` allows mutating captures; taking `FnOnce` forbids the second call.

### 3. Tree with parent pointers

**(real, [Book ch. 15.6](https://doc.rust-lang.org/book/ch15-06-reference-cycles.html), Listing 15-28, abridged)**

```rust
use std::cell::RefCell;
use std::rc::{Rc, Weak};

#[derive(Debug)]
struct Node {
    value: i32,
    parent: RefCell<Weak<Node>>,
    children: RefCell<Vec<Rc<Node>>>,
}

fn main() {
    let leaf = Rc::new(Node {
        value: 3,
        parent: RefCell::new(Weak::new()),
        children: RefCell::new(vec![]),
    });

    let branch = Rc::new(Node {
        value: 5,
        parent: RefCell::new(Weak::new()),
        children: RefCell::new(vec![Rc::clone(&leaf)]),
    });

    *leaf.parent.borrow_mut() = Rc::downgrade(&branch);
}
```

Children are strong (`Rc`), the parent link is weak (`Weak`, which does not keep the parent alive and must be `upgrade()`d to `Option<Rc<Node>>`). Freeing: when `branch` goes out of scope its strong count reaches 0 and it is freed; `leaf`'s count drops to 1, then 0 at its own scope end. Make the parent link an `Rc` and the pair leaks: "the reference count of each item in the cycle will never reach 0" (same chapter). The alternative is an arena: `Vec<Node>` with `parent: Option<usize>`, freed all at once.

### 4. Open a file, use it, guarantee it is closed

**(sketch)**

```rust
use std::fs::File;
use std::io::{self, BufRead, BufReader};

fn first_number(path: &str) -> io::Result<i64> {
    let file = File::open(path)?;                          // owned handle
    let mut line = String::new();
    BufReader::new(file).read_line(&mut line)?;            // error here: `?` returns, the reader (and file) drop: fd closed
    line.trim().parse::<i64>()
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))  // parse error: same
}                                                          // success: dropped here
```

Closed on success, on `?` errors and on an unwinding panic, because `File: Drop`. Not closed if the process aborts (the OS closes it) or if the handle is `mem::forget`-ten. Close errors are ignored by `Drop`; to observe them, call `file.sync_all()?` before the end.

### 5. Share a large immutable value between two concurrent tasks

**(sketch)**

```rust
use std::sync::Arc;
use std::thread;

let big: Arc<Vec<u8>> = Arc::new(vec![7; 100_000_000]);    // one heap allocation
let (a, b) = (Arc::clone(&big), Arc::clone(&big));          // atomic increments, no copy
let h1 = thread::spawn(move || a.iter().map(|&x| x as u64).sum::<u64>());
let h2 = thread::spawn(move || b.len());
println!("{} {}", h1.join().unwrap(), h2.join().unwrap());
// freed when the last Arc (here `big`, after both threads drop theirs) goes away

// Without Arc, borrowing works with scoped threads:
let data = vec![7u8; 1000];
thread::scope(|s| {
    s.spawn(|| data.len());
    s.spawn(|| data.iter().count());
});                                                         // both joined here; `data` still owned by us
```

No copy either way. `Arc` costs two atomic operations per clone/drop; `thread::scope` costs nothing but ties both tasks to the scope. With `Rc` instead of `Arc`, `spawn` is rejected (`Rc` is not `Send`). For async tasks on tokio, `Arc` is required because `tokio::spawn` needs `'static`.

### 6. Use after move

Rejected at compile time. **(real, Book ch. 4.1, shown in §5)**

```rust
let s1 = String::from("hello");
let s2 = s1;
println!("{s1}, world!");   // error[E0382]: borrow of moved value: `s1`
```

and use after free through a borrow is E0597 (§5). With `Rc` the "moved" value is still shared, so the program works; with `unsafe` and raw pointers it compiles and is undefined behaviour, which Miri reports in tests.

## 19. Takeaways as options

| Option | Gain | Cost |
| --- | --- | --- |
| Ownership + borrow checking as the default | No GC, no RC, deterministic frees, data-race freedom, in-place mutation guaranteed | Annotation and restructuring burden; rejected correct programs; graphs need another mechanism |
| Affine, not linear, with safe `forget` | Simpler APIs; cycles and leaks cannot break safety | Destructors cannot be relied on: scoped async tasks, guaranteed cleanup and some FFI patterns are unsound or impossible |
| Library RC and run-time borrow flags as the escape | Programs that do not fit the tree shape still work, safely | Two mental models; panics instead of compile errors; leaks with cycles |
| Lifetimes in types with elision | Modular checking, one function at a time | Variance, HRTBs, lifetime-generic structs; ten years to get from lexical to flow-sensitive checking (and not on stable yet) |
| Two-phase borrows, reborrows, disjoint captures | Common code just works | Each is a special case the user does not see until it fails (e.g. no implicit reborrow through generics) |
| `Pin` for address-sensitive values | Zero-allocation async, intrusive data structures | Hardest feature in the language; repeated soundness fixes |
| Aliasing model defined operationally and tested with an interpreter (Miri) | `unsafe` code can be checked dynamically | The model is still not normative after a decade |
| No GC means a clean story on Wasm linear memory | Predictable, small modules | JS interop is by handles with manual `free` or `FinalizationRegistry`; cross-heap cycles leak |
| Ownership as a verification aid | `&mut` uniqueness lets Creusot/Aeneas turn imperative code into pure functions | Only for safe code; `unsafe` needs separation logic |
| Typed per-collection allocators (1.100) | Arenas and pools without global state | Allocator becomes a type parameter of every collection |

## Corrections applied to other pages

Applied on 2026-12-20, except those aimed at `perspectives/`, which are handled in the perspective documents.

- [memory-concepts.md §6.4](../../memory-concepts.md#64-nll-and-polonius) says Polonius Alpha "has been the default on nightly since 2026-08-04". The blog post was published 2026-08-04; the tracking issue says "Enabled on nightly (starting nightly-2026-08-06)". It also says the stabilization status of 1.101 is unverified: 1.101's release notes (beta, due 2026-12-24) contain no borrow-checker change, so Polonius is not in 1.101 either.
- [memory-concepts.md §6.4](../../memory-concepts.md#64-nll-and-polonius) says "Testing on the top 10,000 crates showed mostly minimal slowdown, 2–3× in the worst borrow-heavy crates (secondary report, unverified)". The primary source (the same blog post) confirms it, with one nuance: the 2–3× worst case was found "outside the top 10,000" in borrow-heavy crates.
- [memory-concepts.md §6.4](../../memory-concepts.md#64-nll-and-polonius) presents the HashMap example as problem case #3 and says "NLL: map still borrowed; Polonius: not in this branch". Correct. The blog also gives a smaller example (`reborrow`) and a loop Polonius Alpha still rejects (§5 here).
- [memory-concepts.md §6.8](../../memory-concepts.md#68-why-async-and-borrows-are-hard) says "there is no async destructor". True on stable; nightly has `async_drop`, with soundness bugs filed in October 2026 ([effects](effects.md#async-drop)).
- [memory-concepts.md §6.5](../../memory-concepts.md#65-drop-and-why-leaks-are-safe) dates the leakpocalypse to 2015 and attributes it to scoped threads. Correct; the replacement `std::thread::scope` arrived in 1.63 (2022) and is worth naming as the sound design.
- [memory-concepts.md §6.10](../../memory-concepts.md#610-the-running-programs) and §6.2 label their snippets "sketch" while showing rustc error codes; the codes and message texts for E0382 and E0502 match the real messages quoted here.
- [memory-concepts.md §12.8](../../memory-concepts.md#128-compiling-to-javascript-or-wasmgc) says Rust's "JS values are held through handles; the host GC never sees Rust objects". Accurate, but incomplete: wasm-bindgen registers exported Rust objects with a `FinalizationRegistry` by default, so the host GC does trigger frees of Rust objects whose JS wrappers die.
- memory-concepts.md does not mention that per-collection allocators (`Allocator`, `Vec::new_in`) became stable in 1.100 (2026-11-12); arena crates are no longer the only route to typed regions.

## Sources

All read 2026-12-20.

- The Rust Programming Language: ch. 4.1 https://doc.rust-lang.org/book/ch04-01-what-is-ownership.html (E0382), ch. 4.2 https://doc.rust-lang.org/book/ch04-02-references-and-borrowing.html (E0499, E0502, E0596, E0106, rules of references, NLL example), ch. 10.3 https://doc.rust-lang.org/book/ch10-03-lifetime-syntax.html (E0597, elision rules, `longest`), ch. 15.6 https://doc.rust-lang.org/book/ch15-06-reference-cycles.html (Rc/Weak tree), ch. 16.1 https://doc.rust-lang.org/book/ch16-01-threads.html (E0373, `move`).
- Error index: E0505 https://doc.rust-lang.org/error_codes/E0505.html , E0716 https://doc.rust-lang.org/error_codes/E0716.html.
- The Rustonomicon: leaking https://doc.rust-lang.org/nomicon/leaking.html (`mem::forget`, Drain, Rc overflow, `thread::scoped`), subtyping https://doc.rust-lang.org/nomicon/subtyping.html (variance, `assign` example).
- rustc dev guide, two-phase borrows, https://rustc-dev-guide.rust-lang.org/borrow-check/two-phase-borrows.html.
- Edition Guide, disjoint captures, https://doc.rust-lang.org/edition-guide/rust-2021/disjoint-capture-in-closures.html.
- std docs (1.100.1): `std::pin` https://doc.rust-lang.org/std/pin/index.html ; `std::cell` https://doc.rust-lang.org/std/cell/index.html ; `RefCell` https://doc.rust-lang.org/std/cell/struct.RefCell.html.
- Rust blog: Polonius Alpha https://blog.rust-lang.org/2026/08/04/enabling-polonius-alpha-on-nightly/ ; 1.100.0 https://blog.rust-lang.org/2026/11/12/Rust-1.100.0/ (allocators, DropGuard) ; April 2026 goals update https://blog.rust-lang.org/2026/05/18/project-goals-2026-04/ (Pin ergonomics).
- Polonius tracking issue https://github.com/rust-lang/rust/issues/160456 ; goal https://goals.rust-lang.org/2026/polonius.html ; issues #164337, #164546 (via search results).
- RELEASES.md https://github.com/rust-lang/rust/blob/master/RELEASES.md and releases.rs https://releases.rs/docs/1.101.0/ — capture changes (1.94, 1.100), `pin!` fix (1.97), UnsafeCell guarantee (1.99), unsizing relaxation (1.98).
- Miri README https://github.com/rust-lang/miri — default model, Tree Borrows flag and caveats, limitations.
- Tree Borrows, PLDI 2025, https://dl.acm.org/doi/10.1145/3735592 (numbers via search summary of the paper's evaluation section).
- wasm-bindgen guide: exporting structs https://rustwasm.github.io/docs/wasm-bindgen/contributing/design/exporting-rust-struct.html ; JS objects in Rust https://rustwasm.github.io/docs/wasm-bindgen/contributing/design/js-objects-in-rust.html ; weak references https://wasm-bindgen.github.io/wasm-bindgen/reference/weak-references.html.
- Google Security Blog, "Rust in Android: move fast and fix things", https://security.googleblog.com/2025/11/rust-in-android-move-fast-fix-things.html (numbers via search summary and LWN coverage).
- Rust Project Goals 2026 https://goals.rust-lang.org/2026/goals.html — in-place init, Move trait, Reborrow traits, view types, BorrowSanitizer, opsem goals.
- In this repo: [memory-concepts.md](../../memory-concepts.md#6-ownership-and-borrowing-rust), [type-system.md](type-system.md), [effects.md](effects.md).

Not verified: exact text of E0525 and E0277 for `Rc` in `spawn` (codes real, wording from memory); the internal std allocator on each Wasm target; whether `Vec::into_iter().map().collect()` reuses the buffer for `i64 -> f64` in current std (an optimisation documented as not guaranteed); the arXiv borrow-checker verification paper beyond its title.
