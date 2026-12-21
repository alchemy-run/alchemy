# Rattle: memory model

Rattle manages memory the way Rust does: each value has one owner, `&` and `&mut` lend it, and the compiler inserts frees where owners go out of scope. Two things differ from Rust. Types are **linear by default**, so a value must be used up exactly once unless its type implements `Drop`. And **nothing about memory is trusted to the borrow checker**: its answer becomes a certificate that a checker, proved correct in the AnTT proof assistant, re-runs. Heap safety (no use after free, no double free, no overflow past a block) is not a property of the language's semantics at all. It is proved in a separation logic, on top of trusted contracts of the standard library's allocator API.

Back to [overview](overview.md). Ownership basics are on [type-system](type-system.md#2-ownership-and-borrows); the allocator and concurrency summary on [runtime](runtime.md#2-memory-allocation-and-concurrency); by-hand proofs on [verification](verification.md#raw-pointers-separation-logic-by-hand). Read from `anthropics/rattle` at commit `3237c14` (2026-12-17). Nothing was built or run.

| Fact box | Rattle |
| --- | --- |
| Mechanism | Ownership + borrows (Rust-style), linear by default; explicit allocators; library `Rc`/`Arc` for shared ownership |
| Decided when | Compile time (borrow checker + proof), except generic layouts, which are computed at run time |
| Tracing GC? | No |
| Reference counting? | Only the library types `Rc` (plain counts) and `Arc` (atomic counts), chosen by the programmer. The compiler inserts no counting |
| What the programmer writes | Lifetimes (`'a`), `&`/`&mut`/`&pin mut`, `#[derive(Drop)]` or `T: Drop` bounds for anything that may be discarded, contracts (`requires`/`ensures`) for anything the types can't show, separation-logic proofs by hand for raw pointers |
| What can go wrong at run time | Running out of stack (always possible, unprovable), heap (can be ruled out by a limit), threads, or generic-table space; a generic type too large or deep (`type_overflow`); leaks (`Rc` cycles, statics, `Slot`s). In builds without proofs (`proved = False`), even safe code can corrupt memory |

Terms used below, defined once:

- **Owner**: the one variable (or field) responsible for a value; when it goes away the value is destroyed.
- **Borrow** (or **loan**): a temporary reference to a value that doesn't take ownership. `&T` is shared and read-only; `&mut T` is exclusive and may write.
- **Lifetime**: a compile-time name (`'a`) for the stretch of code during which a borrow is valid.
- **Linear / affine**: a linear value must be used exactly once; an affine one at most once (it may be silently dropped). See [concepts](../../concepts.md#6-affine-and-linear-values).
- **Drop**: destroying a value, which runs its destructor and frees what it owns.
- **MIR**: the compiler's mid-level intermediate language. All Rattle proofs are about MIR, which has a formal semantics in AnTT ([runtime](runtime.md#mir-semantics)).
- **Separation logic**: a program logic whose assertions say what memory a piece of code *owns*. `P ∗ Q` means "P and Q, about disjoint memory".
- **Ghost**: code or data that exists only in proofs and is erased from the executable.

---

## 1. The model in one example

**(sketch)**, written for this page against the documented rules (`docs/GUIDE.md`, `docs/REFERENCE.md`); not compiled.

```rattle
#[derive(Drop)]                       // affine: may go out of scope and be dropped
struct Job { name: String, data: Vec<u8> }

struct Ticket(u8);                    // no Drop: linear, must be used up exactly once

fn run(t: Ticket) -> u8 {
    let mut job = Job { name: String::from("a"), data: Vec::new() };
    // `job` is a MIR local (a value). Its String and Vec headers live in it;
    // their buffers live on the heap, lent by `Global` (by default the mimalloc-style `Heap`).
    job.data.push(1);                 // may allocate; a plain `push` aborts if the allocator refuses
    let r = &job.data;                // shared loan; the borrow checker proposes, a proved checker re-checks
    let _n = r.len();                 // loan ends after its last use (non-lexical)
    let Ticket(k) = t;                // a linear value is used up by a pattern naming every field
    drop(job);                        // explicit; without it, `elaborate` inserts the drop at scope end
    k                                 // forgetting `t` instead would be a compile error
}
```

| Value | Lives | Freed by | When |
| --- | --- | --- | --- |
| `job`, `t`, `k` | MIR locals (registers or the frame) | Nothing to free | Function return |
| `String`/`Vec` buffers | Heap blocks from an `Allocator` | `Vec`'s/`String`'s `drop`, calling `Allocator::deallocate` with the right to free that block | At `drop(job)` |
| The loan `r` | Nowhere at run time; a ghost name in the proof | — | After its last use |

The drop call and any drop flags (run-time booleans for "maybe moved") are written by the front end's `elaborate` pass, which is **trusted**. The borrow checker's verdict is **not** trusted (§4).

---

## 2. Where values live

MIR has no heap. "A local is a value, and memory is bytes. A layout converts between the two" (`logic/semantics/README.md`). A local whose address is taken is put in fresh stack storage by the MIR statement `with_storage`. Everything on the heap gets there through library code calling an `Allocator`.

**(real)** `logic/semantics/language/src/Syntax.antt` (excerpt quoted on [metaprogramming](metaprogramming.md#9-mir-is-an-antt-data-type)):

```antt
-- Runs a body with `pointer` set to fresh stack memory. A variable whose address is taken lives there.
with_storage : (pointer : Local) → Ty → Body → Statement
```

### Value types and layout control

All structs and enums are value types (stored inline, copied by moving bytes). `Copy` types are duplicated "freely with a `memcpy`" (`GUIDE.md`). The layout rules choose enum tags and niches (unused bit patterns that encode `None` for free), but "fields lie in the order that the type gives" (`logic/semantics/language/src/Layout/Rules.antt`): MIR never reorders fields on its own. (Whether the front end picks a non-declared order for a default `repr` was not verified.)

| Feature | Rattle |
| --- | --- |
| Unsized types (`str`, `[T]`, `dyn Trait`) | **None.** `&[T]` and `Box<dyn Trait>` are two-word library structs (`docs/REFERENCE.md`, "Every type has a size") |
| `repr(packed)`, `union`, `repr(C)` on enums with fields, `static mut` | Not supported |
| Niches | Yes; `Option<NonZero<T>>` is as large as `T` (`library/core/README.md`) |
| Enum tags | At most 8 bytes, even when fields are 16-aligned |
| SIMD | `Simd<T, N>`, a MIR type of its own, aligned to its size |
| Empty slot with no flag | `std::slot::Slot<T>`: "room for a `T`, with no flag"; only contracts know whether it is full |
| Zero-size snapshot | `std::cell::Seen<T>`: a ghost copy of a past value that takes no space |

### Generic layout is computed at run time

Generic functions are compiled once and receive sizes, offsets and method tables at run time (Swift-style; [metaprogramming](metaprogramming.md#6-generics-compiled-once-with-run-time-type-information)). Monomorphization (copying the function per type) is only an optimization. A small runtime builds each table on first use from a compiler-emitted "recipe" and caches it forever (`compiler/backend/abi/tables/README.md`):

> "Each table exists once, and is never freed. So it can escape anywhere, and comparing tables is comparing addresses."
> "Nobody blocks, and a race wastes no room."

The run-time abort cases, all of which a **verified** program may still hit:

| Abort | Cause | Source |
| --- | --- | --- |
| `type_overflow` | A type larger than `isize::MAX`, nested deeper than `max_type_depth` (default 128), or containing itself. A recursion that adds three impls per call "aborts after about 85 calls" | `docs/REFERENCE.md`, "Generic code is compiled once" |
| `table_overflow` | The table cache (`--table-space`, default 256 MiB of address space) is full. "Tables are never freed, and a program that fills that space aborts, even a proved one." A function keeping n hidden `dyn` types open at once may need a table per combination; "20 over two types can fill the default cache" | `docs/REFERENCE.md`; `abi/tables/README.md` |
| `SIGSEGV`, no message | `ulimit -v` too low to reserve the 256 MiB | `docs/REFERENCE.md` |
| Future too large | "An `async fn` that hands its future on to another wrapper ... doubles its size, so many of them can overflow the stack" | `docs/REFERENCE.md`, "Other rules" |

The logic states this explicitly: "Every contract also allows `table_overflow` ... and it allows `type_overflow`. ... No theorem says that those are the only causes left" (`logic/README.md`).

---

## 3. Who frees, and when

### What the compiler inserts

`elaborate` writes each drop and drop flag into the typed body ([runtime](runtime.md#front-end-check-elaborate-lower)). A **drop flag** is a hidden boolean for a variable that may or may not have been moved on the path taken. The checker models a join of paths with different flags as a *tie* (`logic/checker/README.md`, "Drop flags"). No unwinding exists: "a panic kills the process with `SIGILL` without running any destructors" (`GUIDE.md`).

### Three kinds of type

**(real)** `docs/GUIDE.md`, "Types are linear unless they implement `Drop`":

> - **Linear (the default)**: A value must be consumed exactly once, so letting it go out of scope is an error.
> - `Drop`: These types are affine, like most Rust types, so a value may go out of scope. The compiler then drops it, which can optionally run your own destructor.
> - `Copy`: A value may go out of scope too, and it can be duplicated freely with a `memcpy`. These types have no destructor.

A destructor is `fn drop(&mut self) { .. }`; "Only the compiler calls it, and it then drops each field, so a type with a linear field can't have `Drop`." A body-less `fn drop(&mut self);` drops only the fields and still lets a pattern take the value apart (`docs/REFERENCE.md`).

### Consuming a linear container

**(real)** `tests/programs/linear/src/main.rt`, abridged. A container of linear items gets a destructor only when its items have one; otherwise it is emptied and destroyed explicitly:

```rattle
struct Ring<T> { items: Vec<T> }

impl<T: Drop> Drop for Ring<T> {
    fn drop(&mut self) { self.items.pop(); }
}

impl<T> Ring<T> {
    fn destroy_empty(mut self)
        requires { length self.items ≡ 0 }
    {
        let items = mem::replace(&mut self.items, Vec::new());
        unsafe { mem::forget_linear(self) };
        items.destroy_empty();
    }
}
```

`destroy_empty` exists on `Vec`, `LinkedList` and `HashMap` too (`tests/programs/linear/emptied`). Its `requires` is a proof obligation, not a run-time check.

### What runs at run time: the allocator

The default global allocator is `library/heap`, "an allocator after 'Mimalloc: Free List Sharding in Action'" (`library/heap/src/lib.rt`). Each thread allocates from its own heap of 2 MiB segments split into pages of one size class; any thread may free any block.

| Operation | Cost (from `library/heap/README.md`; no benchmark against real mimalloc was found) |
| --- | --- |
| Allocate, own thread | Thread-local free list; no atomic |
| Free, own thread | Same; up to 8 blocks per size kept per thread "so replacing a few blocks in full pages takes no atomic operation" |
| Free from another thread | "swaps the head of the page's list, and then writes its link"; the owner may spin until then |
| Free of a block whose thread ended | An atomic operation; "measured up to 2.3 times the time for dropping or replacing their blocks in no order" |
| Allocation that the host refuses | "a heap trims and tries once more. Then it gives null ... It never aborts for lack of memory" |

Two other allocators ship: `library/arena` ("Freeing a block does nothing ... `reset` and `drop` end that lifetime, so they get every byte back, even from a box that was leaked") and `library/bump` ("Allocating is a plain load and store ... memory is never given back").

`Vec` and `Box` take an allocator parameter (`Vec::new_in(&*arena)`); "`String`, the maps, `VecDeque`, `Rc` and `Arc` don't" (`docs/REFERENCE.md`, "What is missing").

---

## 4. Static vs runtime: what is checked when

| Property | When | By what |
| --- | --- | --- |
| No use after move, moved-while-borrowed, conflicting loans | Compile time | Borrow checker (untrusted search) → derivation → proved `logic/checker` re-runs it |
| Linear values used exactly once | Compile time | Borrow checker ("A value that can't be dropped has to be moved") + checker |
| No heap use after free / double free / overflow past a block | Compile time, **in the proof**, not in MIR semantics | Separation logic + trusted `Allocator` contracts (`core`, `alloc`, `heap`, `global`, `std`) |
| No out-of-bounds index, no overflow | Compile time | Proof obligations per operator ([type-system](type-system.md#operators-are-proof-obligations)) |
| No data race | Compile time | A race is a fault (undefined behaviour) in MIR; `IsVerified` rules out every fault |
| Raw-pointer code safe | Compile time | Proof by hand in separation logic |
| Generic layouts fit | **Run time** | Table runtime; aborts with `type_overflow` / `table_overflow` |
| Enough stack | **Run time**, never provable | Frame reserved on entry; overflow → `SIGTRAP` |
| Enough heap | Run time, or ruled out by a limit | `try_` methods return `Err`; a `limited_to ... all_but runs_out_of_heap` spec bans the abort |
| Drop placement correct | **Trusted** (not checked) | `elaborate`; "`known` retests its output once" |
| No leak | **Not at all** | "Nothing rules out a leak" (`logic/guarantees/README.md`) |
| Any of the above in an unproved build | **Not at all** | "A build with `proved = False` guarantees nothing, and safe code in it can corrupt memory" |

### The borrow checker is an untrusted search

"It isn't trusted: a mistake here costs a good program or a missing proof, never a false theorem" (`compiler/borrowck/README.md`). The pipeline:

```
borrowck (untrusted) ─▶ derivation: which typing rule at each step (untrusted)
   ─▶ proof-terms: the derivation as AnTT data + goals (untrusted)
   ─▶ logic/checker runs it by evaluation (proved once) ─▶ AnTT kernel checks the proof
```

The checker never parses MIR; instead "The steps give the code. `Lowering` turns them into MIR, which has to compute to the function's own" (`logic/checker/README.md`). Its one theorem:

**(real)** `logic/checker/src/Proofs/Soundness.antt`:

```antt
-- Steps that the checker accepts, with their goals answered, are a derivation of their code.
pub checker_is_sound :
    (steps : Steps) (s : State) (body : Mir.Body) (slots : Variable → Pointer)
    → Passes (check_body Z.tables (measured_in laws cuts) steps s)
    → code Z.tables steps body ≡ body
    → EveryCut (GoesOn Z.claims cuts) steps
    → Safe laws s
        (record { slots = slots; storages = [] })
        (Goals Z.claims cuts steps [])
        (settled to_go_on (before_body body Z.stack))
```

So ownership goals are settled by running a decision procedure inside the proof assistant (proof by reflection), and only *value* goals ("this index is in bounds") reach the author: "Rules handle ownership, and authors handle values" (`compiler/proving/derivation/README.md`). The checker's state is literally the borrow checker's state: "Each variable has a tree of the loans that *may* be out, and of what may be moved" (`logic/typing/README.md`).

### How memory safety is stated, and over what model

The program-level theorem is `IsVerified` (`logic/guarantees/README.md`): "Every run is defined. There is no undefined behavior, under any schedule, any placement of memory and any answers from the kernel." Its model:

- **Memory is bytes with per-byte provenance** (a tag recording which allocation a pointer came from). "A pointer reaches only the allocation, or block, that it came from."
- **The machine picks addresses**, so "a proof has to cover every placement".
- **"There is no aliasing model, so references are just pointers that aren't null."** (Unlike Rust's Stacked/Tree Borrows, no rule makes aliasing a `&mut` itself undefined.)
- **Threads interleave; each has a view** of accesses it has seen. "An access that conflicts with an unseen one is a race", and a race faults.

The catch is the heap. MIR treats the allocator as ordinary library code, so the allocator's many boxes share one MIR block:

> "It doesn't rule out going past the end of a heap allocation, using a freed `Box` or freeing one twice, since those needn't fault on the machine. Only the logic refuses them. It goes by who owns the bytes, so a raw pointer to a freed block may be used again by whoever gets those bytes next." (`logic/README.md`, "What `IsCorrect` doesn't say")

That is why the threat model lists the library's allocator contracts as trusted: they "are what rule out heap overflows, use after free, and double frees" (`docs/THREAT_MODEL.md`). The assumptions behind the whole claim are the trusted base listed on [verification](verification.md#8-the-trusted-computing-base): AnTT, the front end, MIR's semantics, the program logic's definitions, the library contracts, and the x86/Linux model.

---

## 5. Aliasing, sharing and mutation

Rattle's borrow rules are Rust's: many `&` or one `&mut`, never both. The checker is Polonius-style: "Each loan is first checked as if every flow held at every step, which is fast. Only a loan that fails is followed path by path" (`compiler/borrowck/README.md`). So returning a borrow on one branch doesn't block the others.

| Rust feature | Rattle |
| --- | --- |
| Lifetime syntax `'a`, `for<'a>` | Same |
| Non-lexical lifetimes | Yes |
| Two-phase borrows (`v.push(v.len())`) | Yes: `p.set(p.get())` passes; `p.copy_from(&p.b)` is refused (`compiler/borrowck/tests/loans.rt`) |
| Reborrowing (`&mut *r`) | Yes |
| Disjoint field borrows | Yes (`fields_apart`), not disjoint indices (`bad_two_elements`) |
| `#[may_dangle]` on destructors | Yes, `unsafe impl` only; extra rules for proofs |
| Pinning | In the language: `&pin mut T`, `&pin const T`, `pin` fields |
| Aliasing model (Stacked/Tree Borrows) | **None**; ownership lives in the logic instead |

### `&mut` and its final value: "prophecy without prophecies"

A clause sees `x.now` for a `&`, and `x.old` / `x.new` for a `&mut`: the value at the call, and the value when the borrow *ends*, which may be long after the function returns. Verifiers like Creusot and RustHornBelt get `.new` from a *prophecy variable* (a logical variable whose value is "resolved" later). Rattle does not: "A `&mut` has a ghost name that tracks its value. Its lender learns the last value, with no prophecy" (`logic/README.md`). "Ownership never depends on a last value, so there are no prophecies" (`logic/typing/README.md`).

**(real)** `docs/BY_HAND.md`, "Writing through a `&mut`":

```rattle
pub fn clear(target: &mut u8)
    ensures { target.new ≡ 0 }
{
    unsafe { *(target as *mut u8) = 0 }
}
```

> "A `&mut`'s model is `mut γ now`, where `γ` is a number that names it. A clause's `.old` is `now`, and its `.new` is `π γ`." ... "Giving the reference up then fixes its last value."

`π γ` reads "the last value of the borrow named γ", as a fact that is *observed* when the borrow is dropped. For a loop that walks a `&mut` down a list, the invariant states how the original borrow's final value follows from the current one's; the full proof is on [verification](verification.md#a-full-answer-record-a-loop-that-returns-a-borrow).

### Interior mutability

Rust's cells exist: `Cell`, `RefCell`, `OnceCell`, `UnsafeCell`, `LazyCell`, atomics, `Mutex`, `RwLock`, `OnceLock`. But contracts can't see into them:

> "A clause sees nothing inside a `Cell`, `RefCell`, `OnceCell`, `Mutex`, atomic or `Weak`, so any two are equal ... `ensures { result ≡ a }` holds of a function that takes two cells and returns `b`." (`compiler/proving/statements/README.md`, "Cells and locks")

`KeyedCell`, `KeyedMutex` and `KeyedOnce` exist for when a contract needs a fact about the content: the cell keeps a ghost "key" its content must satisfy. Sharing is lazy in the logic: "A shared place stays a full borrow until someone looks into it, so no spec has to pass a type's laws" (`logic/README.md`).

### Copies and in-place update

There is no value-semantics trick (no copy-on-write or uniqueness-based reuse): mutation goes through `&mut`, as in Rust. `clone_from` "reuses no buffer"; `collect` "fill[s] a new buffer, even from a `Vec`'s `into_iter`" (`library/core/README.md`, `library/std/README.md`).

---

## 6. Linearity, affinity, uniqueness in the types

The kind of a type is decided by trait impls, not by annotations on binders:

| Type implements | Discipline | Can be dropped implicitly | Can be duplicated |
| --- | --- | --- | --- |
| Nothing (default) | **Linear** | No (compile error) | No |
| `Drop` | Affine | Yes, runs destructor | No (unless `Clone`, explicitly) |
| `Copy` | Unrestricted | Yes, no destructor | Yes, `memcpy` |

**Polymorphism.** Type parameters are linear by default, so generic code that discards a `T` needs `T: Drop`. `#[derive(Drop)]` asks `Drop` of every type parameter; `#[derive_where(Drop)]` derives it without those bounds. In the `#![dialect(Rust)]` / `.rs` dialect "every type that you declare can be dropped", so ordinary Rust compiles affinely.

**Linear by lifetime.** Kind can depend on a lifetime. **(real)** `tests/programs/linear/lent.rt` and its expected error:

```rattle
/// It is `Copy` at `'static`, and linear at any other lifetime.
struct Lent<'a>(&'a u8);
impl Clone for Lent<'static> { fn clone(&self) -> Self { *self } }
impl Copy for Lent<'static> {}

fn lent_a_local() {
    let local = 1;
    let _lent = Lent(&local);
}
```

```
error: a borrowed value doesn't live long enough
  --> lent.rt:18:1
   |
18 | }
   | ^
note: the borrow is at lent.rt:17:22
```

**Library APIs refuse to leak linear values.** "`leak`, `Box::into_raw` and `MaybeUninit`'s `new` and `write` ask for `Drop`, so that nobody loses a linear value by mistake" (`library/std/README.md`). **(real)** `tests/programs/linear/leaks.stderr`:

```
error: `Linear` doesn't implement `Drop`
 --> leaks.rt:6:32
  |
6 | fn boxed(it: Linear) { let _ = Box::leak(Box::new(it)); }
  |                                ^^^^^^^^^^^^^^^^^^^^^^^
```

**But linearity is not a no-leak guarantee.** "Safe code can still lose one in a cycle of `Rc`s, a static, a `Slot` or `Slots`" (`library/std/README.md`). Linear types also interact with control flow: "A `for` loop drops its iterator, so take linear items with `while let`", and "A `match` uses up a linear enum only if each arm takes its linear fields. That includes an arm that panics, so write `Some(_rest) => unreachable!()`" (`docs/REFERENCE.md`).

There are no uniqueness types, no modes on binders and no quantities. In the logic, separation-logic ownership (§14) plays the role uniqueness plays elsewhere.

---

## 7. Closures

Closures follow Rust: captures by reference or `move`, and the traits `Fn`, `FnMut`, `FnOnce`. Differences:

- **Linear captures make linear closures.** "A closure that may be discarded needs `impl Fn(u8) + Drop`" ([type-system](type-system.md#types-are-linear-unless-they-implement-drop)). "`FnMut` and `FnOnce` aren't supertraits. An impl makes each `Fn` an `FnMut`, and another makes each `FnMut` with `Drop` an `FnOnce`" (`library/core/README.md`).
- **Closures have contracts.** Calling an `F: Fn(A)` is a goal for `F-Fn.pre`, unless `F: Unconditional`. A closure with no written clauses gets one inferred from its body (`compiler/proving/derivation/README.md`, "A closure's inferred contract").
- **Lifetimes**: "A closure outlives whatever its captures do" (`compiler/borrowck/README.md`). "A closure captures only what it reaches through a reference."
- **Async closures** "can't lend [their] captures yet. So it is `FnOnce` if it changes one" (`docs/REFERENCE.md`). An `async` block "can't capture a linear value".
- **Sending**: a closure is `Send`/`Sync` by its captures. `thread::join` takes two closures that may borrow from the caller's frame (§11).

**(real)** `examples/chunks/src/lib.rt`, abridged. A closure is shared by reference across threads, and its contract is named through `F-Fn.pre` / `F-Fn.post`:

```rattle
pub fn each_chunk<T, F>(items: &mut [T], size: usize, work: &F)
where
    T: Send,
    F: Fn(usize, &mut [T]) + Sync,
    requires has_size { 0 < size }
    requires is_ready { specs.AllReady (F-Fn.pre work.now) 0 size items.old }
    ensures { specs.AllDone (λ it. F-Fn.post work.now it tt) 0 size items }
```

**Unproved-build hazard.** In a build without proofs "a closure or a returned `impl Trait` can count as `'static` while one of its associated types borrows, and only the prover refuses the use after free that this allows" (`docs/THREAT_MODEL_DETAILS.md`).

---

## 8. Cyclic and shared data

Shared ownership is a library choice, with Rust's API: `Rc<T>` (single-thread, plain counts), `Arc<T>` (atomic counts), `Weak<T>` for back-pointers, wrapped around a cell for mutation. `Rc` is itself an `unsafe impl Owns` type, proved by hand:

**(real)** `library/std/src/rc.rt`, abridged:

```rattle
/// A contract sees just the value. Its block is like an `Arc`'s, but the counts aren't atomic.
pub struct Rc<T>(NonNull<ArcInner<T>>);

unsafe impl<T> Owns for Rc<T> {
    ghost Value = { T };
    ghost decode = { T-decode };
    ghost agrees = { true };
    ghost definition = { specs.rc.definition Self-mir T-name };
}

impl<T> Rc<T> {
    pub fn new(value: T) -> Rc<T>
        ensures { result ≡ value }
```

Cycles are allowed and leak. A type may recur through a cell, a lock or a weak pointer if it gives an `impl Model` with an `any` value. **(real)** `library/std/tests/knots/src/lib.rt`:

```rattle
#[derive(Drop)]
pub struct Shared {
    key: u32,
    next: Option<Rc<RefCell<Shared>>>,
}

#[derive(Drop)]
pub struct Child {
    key: u32,
    next: Weak<Child>,
}
```

Limits to know:

- "`==` on an `Rc` or an `Arc` compares the contents even if the pointers are equal, so a cyclic value overflows the stack" (`library/std/README.md`).
- "A full count in an `Arc` aborts, as a full heap does. There is no `new_cyclic` or `increment_strong_count`."
- `Rc` and `Arc` are proved "only for safety and results" in the logic's tests; nothing states the counts: no contract rules out "an `Arc` that miscounts its owners on the safe side".
- `std::collections::LinkedList` is a proved doubly linked list. Per `RELATED_WORK.md` it borrows from Verus and Creusot "an owner of blocks that has no size", a zero-size ghost owner of the nodes.
- Typed indices such as `Id<Node>` are not treated as recursion by the prover, which makes arena-plus-index graphs easier to specify (`compiler/proving/statements/README.md`, "Recursive types").

Shared immutable data needs nothing special: `&T` is `Copy`, and `Arc<T>` shares across threads.

---

## 9. Resources that are not memory

Files, sockets and locks are ordinary owned values whose `Drop` releases them. **(real)** `library/std/src/fs/file.rt`, abridged:

```rattle
/// An open file, which closes when it is dropped. Under a claim, a contract sees every call on it.
pub struct File { descriptor: u32 }

impl<level l> Drop<l> for File logic l {
    ghost dropped = { λ it. Lift {0, l} (specs.fs.WasClosed it) };

    #[partial]
    fn drop(&mut self)
        panics_only_if { ⊥ }
    {
        unsafe { intrinsics::close(self.descriptor) };
    }
}
```

The ghost member `dropped` tells callers' proofs that dropping the file closed it. `File::close(self)` exists for when the error matters: "Unlike a drop, this reports a failure. The file is closed either way."

What happens on failure:

| Event | Effect |
| --- | --- |
| `?` returns an error | Normal return path; every owned `File` in scope is dropped, so closed |
| Panic | "Nothing unwinds, no destructor runs, and the process dies by `SIGILL`" (`docs/REFERENCE.md`); the kernel reclaims descriptors |
| Stack overflow | "prints nothing, and dies by `SIGTRAP`" |
| Thread ends | Thread-local destructors are "total, and best effort"; "The main thread runs none" (`library/os/README.md`) |
| Lock guard leaked | For a leveled `Mutex`, "its promise can be forsaken: it is then owed for ever" (`logic/README.md`) |

Linearity can enforce must-consume for resources that have no sensible default destructor: leave `Drop` off and the compiler insists the value is passed on or explicitly taken apart. Lock guards with levels must be "dropped or unlocked by the function that took it" (`library/std/README.md`).

---

## 10. Effects, continuations and async

There are no effect handlers and no first-class continuations, so no multi-shot resumption question ([effects](effects.md)). The interaction with memory is through `async`:

- An `async fn` compiles to a state machine (a coroutine) whose frame holds every variable live across an `await`. "An awaited future lies in its parent's frame", so a chain of awaits grows types; "an `async fn` can't await itself".
- **Cancellation is a drop.** Dropping a future early runs its drop; the `canceled { .. }` clause states what holds then ([effects](effects.md#5-async-and-cancellation)).
- **Linear values can't live across an `await`**, "since the future may be dropped there" (`docs/REFERENCE.md`). A linear future has no drop at all, and so no cancellation goals (`logic/futures/README.md`).
- "A type's invariant can't be broken across an `await` behind a `&mut`, since the future may be forgotten."
- Polling a finished future panics; `Waker::from_raw` boxes; "one that is never dropped ... leaks 16 bytes" (`library/std/README.md`).
- "There are no generators."

---

## 11. Concurrency

Data-race freedom is part of `IsVerified`: in MIR a race is a fault, and a verified program has none "under any schedule". `Send` and `Sync` work as in Rust, with two twists: an `unsafe impl Owns` type that is `Send` or `Sync` owes a proof goal (`NAME-threads`), and "A `Sync` type is `Send` too, since a shared place stays a full borrow until someone looks into it" (`logic/README.md`).

**(real)** expected error, `tests/language/futures/sent/refused.stderr`:

```
error: `future<{async block}>` doesn't implement `Send`, since `Rc<u8>` doesn't implement `Send`
  --> refused.rt:54:5
   |
54 |     send(delayed(async { Rc::new(1u8) }));
   |     ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^
```

| Concern | Rattle |
| --- | --- |
| Sharing a borrow with threads | `thread::join(a, b)` runs two closures that may borrow from the caller; `thread::Scope` too |
| Shared ownership across threads | `Arc` (atomic counts) |
| Atomics | Acquire/release only; "there is no `Relaxed`" in MIR (a `Relaxed` in source acts as acquire or release); only fence is `SeqCst`; "No theorem says that `SeqCst` accesses are sequentially consistent" |
| Memory hand-off | "memory changes hands only through a release and an acquire, even at the end of a lifetime" |
| Deadlock | Freedom provable with `Mutex<T, Leveled>` and a total `main` ([effects](effects.md#4-threads-and-deadlock-freedom)) |
| Allocator | Per-thread heaps, cross-thread frees by atomic swap; ended threads' segments are "abandoned" and lent to other heaps |

---

## 12. Escape hatches

`unsafe` exists, but its meaning differs from Rust's: it "marks where the borrow checker isn't enough and safety is shown in the logic" (`docs/REFERENCE.md`). Unsafe code is still proved, by hand, in separation logic.

**Types that own raw memory** declare it with `unsafe impl Owns` ([type-system](type-system.md#2-ownership-and-borrows)). **Functions** state raw ownership with starred clauses. **(real)** the trait every allocator implements, `library/core/src/alloc/allocator.rt`:

```rattle
pub unsafe trait Allocator<level l> logic l {
    ghost heap: { specs.Model → specs.allocator.HeapModel };
    ghost Extra: { specs.Name {l} };

    fn allocate(&self, size: usize, align: usize) -> Result<*mut u8, AllocError>
        requires { specs.IsAlignment align }
        ensures* {
            specs.allocator.if_ok result-mir λ p. [
                specs.fact (specs.IsSpan p size align),
                specs.allocator.outlives (heap self-model) Self-name,
                specs.allocator.lent_bytes (heap self-model) p size,
                specs.allocator.may_free Extra (heap self-model) p size align,
            ]
        };

    unsafe fn deallocate(&self, p: *mut u8, size: usize, align: usize)
        requires* { specs.allocator.lent_bytes (heap self-model) p size }
        requires* { specs.allocator.may_free Extra (heap self-model) p size align };
```

`allocate` hands out the bytes **and** one `may_free` token; `deallocate` takes both back. "Nobody can forge a right as long as the impl keeps its ledger hidden, as the heap does" (`library/core/README.md`). From this trait alone, the library proves what it rules out for every allocator.

**(real)** `library/core/specs/Lemmas/Unsafe/Allocator/Safety.antt`, statements only:

```antt
-- While the heap's life lasts, no step of a client reaches byte i of a block that it has given back.
pub no_use_after_free :
    {ν : Lifetime} (P : Assertion) (life : Lifetime) (p : Pointer) (i rest : ℕ) (τ : Token)
    → τ.lifetime ⊑ ν
    → P ⇛ raw_bytes (offset_by p i) 1
    → P ∗ included ν life ∗ borrow life (bytes_at p (i + (1 + rest))) ∗ alive τ ⇛ never

-- Two calls of `deallocate` at one address can't both have what they require, unless a size is 0.
pub no_two_blocks : ...
-- Byte i of one lent block isn't byte j of another.
pub no_overlap : ...
```

### The proved mimalloc-style allocator

`library/heap` is about 5,000 lines of Rattle with about 36,000 lines of AnTT specs and proofs (our `wc` count). Its design keeps the proof tractable:

> "**The right to free a block is opaque.** `may_free` owns the rest of the block and a share of its page's and segment's headers, under the name of a private type. So only `allocate` makes one, for one address, size and alignment." (`library/heap/README.md`)

What it proves and what it doesn't: allocate and free are memory safe and total on fair runs ("A thread may spin while another is part of the way through a free, so calls end only on fair runs"); "No proof bounds memory or time. The sizes here are arguments and measurements"; "No contract rules out a leak. `tests/stress/measure.sh` catches a large one" (by checking peak RSS per scenario). The README lists many retention bounds measured or argued, e.g. up to 64 empty 2 MiB segments (128 MiB) kept mapped, and freed large blocks kept resident "at most 880 MiB".

### Other hatches

| Hatch | Status |
| --- | --- |
| Raw pointers | Allowed; every function that follows one is proved by hand ([verification](verification.md#raw-pointers-separation-logic-by-hand)), or a labelled block inside it |
| Custom allocators / arenas | Implement `Allocator`; `#[global_allocator]` on a static; `arena::Arena::from_block` for kernel-style code |
| `mem::forget_linear` | `unsafe`; discards a linear value |
| `MaybeUninit::zeroed`, `assume_init_read`, `ManuallyDrop::take` | In `mem/unproved.rt`: "a program that reaches it gets no verdict" |
| FFI | "Each foreign function's contract becomes an axiom, and one false axiom voids every guarantee, including memory safety" (`docs/THREAT_MODEL.md`) |
| Inline assembly | `asm fn` only, proved against its contract ([runtime](runtime.md#3-inline-assembly-is-proved-too)) |
| `GlobalAlloc`, `read_volatile`, unions, `static mut` | Refused |

---

## 13. What can still go wrong

| Failure | Possible in a verified program? | Why |
| --- | --- | --- |
| Use after free, double free, heap overflow | No, given the trusted base | Logic + allocator contracts |
| Use after move, dangling `&` | No | Borrow checker, re-checked |
| Data race | No | A race faults in MIR |
| Leak | **Yes** | `Rc` cycles, statics, `Slot`, `mem::forget_linear`; "Nothing rules out a leak" |
| Out of heap | Yes, unless a `limited_to ... all_but runs_out_of_heap` spec bans it and the code uses `try_` methods | `GUIDE.md` |
| Out of stack | **Yes, always**, and unprovable | "No contract rules out running out of stack" |
| `type_overflow` / `table_overflow` | Yes | Run-time generic layouts (§2) |
| Pauses | No GC pauses; allocator may spin briefly on a concurrent remote free | `library/heap/README.md` |
| Fragmentation / retention | Yes, bounded only by argument | `library/heap/README.md`, "Limits" |
| Reading old memory contents | Yes | "A proved program can read what memory held for its last owner, by sending uninitialized bytes through its own pipe" (`THREAT_MODEL_DETAILS.md`) |
| Killed by the OOM killer | Yes | "safety and its `always` clauses hold until it dies" |

**Stack.** A function reserves its frame on entry, and the runtime keeps room below the limit for its own routines: "It uses at most 16 bytes of stack, or a page more to read a clock. That much is reserved below the stack's limit, so it never overflows" (`compiler/backend/runtime/src/lib.rt`). An overflow executes `int3`, "so an overflow can't be mistaken for a panic". Stack use varies widely by build: "a proved dev build took three times as much as an unproved dev build, and a proved baseline build over ten times as much"; "At O3, some short programs overflow at a recursion depth of about 100 ... and one local array of 5 MB can overflow" (`compiler/backend/README.md`, `THREAT_MODEL_DETAILS.md`). The theorem allows overflow at any call, so "a program that overflows its stack immediately satisfies any contract".

**Out of memory, vacuously.** **(real)** `docs/THREAT_MODEL_DETAILS.md`: this body "always runs out of memory, since that length can't fit in a `usize`. So it meets any `ensures`, even as `#[total]`":

```rattle
let mut all = std::vec::from_elem(0u8, !0);
all.push(0);
let _count = all.len();
0
```

**Banning the heap abort.** **(real)** `tests/programs/allowing/frugal/src/main.rt`:

```rattle
//! This program's verdict says that it never aborts for lack of heap, so it can't meet its `ensures` that way.
fn main() -> u8
    ensures { result ≡ 42 }
    spec { λ run. limited_to (λ _. all_but runs_out_of_heap) this-clauses run }
{
    half(84)
}
```

### What the x86/Linux model says about memory

The backend theorem relates MIR runs to runs of a formal x86 + Linux model ([runtime](runtime.md#5-the-x86--linux-model)). On memory specifically:

- The machine is x86-TSO-like with per-processor store buffers; `x86/docs/MEMORY.md` lists 42 ways real chips may depart from plain TSO, each handled by a choice, a rule, an assumption or a stuck state.
- The runtime's own system calls "for memory, threads, and waiting" are excluded from the trace correspondence. The user-facing predicate holds "whatever the allocator and the world may do".
- Proved of compiled code: "Outside the vDSO, no instruction needs a page for data that isn't promised to its thread", and "Threads use new memory only after the call that maps it has returned" (`THREAT_MODEL_DETAILS.md`, "The machine").
- MIR has no `mmap` for programs (`std` lacks it); mapping, spawning and futexes are built-in MIR operations used by the runtime and allocator. "Growing a mapping so that its pointers stay valid ... and guard pages" are not modelled (`logic/semantics/README.md`).

---

## 14. Proofs and erasure

The prover knows everything about memory; that is the design. Ownership is a separation logic in the Iris/RustBelt lineage, proved sound ("and its adequacy") in AnTT (`logic/sep`).

**(real)** `docs/BY_HAND.md`, the main assertions:

| Assertion | What it owns |
| --- | --- |
| `room c p` | A place at `p` for the MIR type `c`, which needn't hold a value |
| `points c q p v` | The share `q` of such a place, which holds `v`. Any share can read, and only `whole` can write. |
| `raw_bytes p n` | `n` bytes at `p` |
| `own T m v` | All that the value `v` of the source type `T` owns. Clauses see its model `m`, decoded. |
| `shared T κ m p` | What a `&'κ T` to `p` has. It can be copied. |
| `alive τ` | A token, which keeps the lifetime `τ.lifetime` from ending |
| `observed λ π. P` | A fact about the last values `π` of `&mut`s. A plain clause is one. |

`points` is the classic points-to with a fractional permission ("Shares split only in halves", `logic/README.md`). For safe code all of this is invisible: the generated proof handles it. Only `requires*`/`ensures*` clauses and raw pointers expose it to the author.

**Ghost and erased things**, all removed from the executable:

| Ghost | Example |
| --- | --- |
| Ghost fields (type invariants) | `ghost even: { n % 2 ≡ 0 }` |
| Ghost parameters | `ghost limit: { ℕ }` |
| Zero-size snapshots | `start: Seen<u32>` |
| Proof hints | `prove! { left + right < 256 };` |
| `&mut` ghost names | `γ`, with `.new = π γ` |
| User-defined ghost state | `std::algebra`, "ghost state in an algebra that you define", used to prove what a channel delivers (`docs/REFERENCE.md`) |
| Thread accounts, lock levels, credits | The "account" a thread carries for deadlock proofs (`logic/README.md`) |

How a bug in a proved crate could still matter: "A proof by hand can let a drop pass what it marks `may_dangle` to a function pointer or a `dyn` ... The library gets its theorem, and an unproved client may then read freed memory. A proved one is refused" (`THREAT_MODEL_DETAILS.md`, "Known holes"). Similar entries exist for bounds that ask more than an honest impl gives: an unproved caller "can read freed memory", while "no program got a false verdict from one".

Soundness record entries touching memory are on AnTT's side, not the borrow checker's. Two closed proofs of ⊥ (falsity) in AnTT's kernel came from 32-bit counters wrapping at large memory use (J4, J5, 2026-12-14, `antt/docs/soundness-record.md`); `THREAT_MODEL_DETAILS.md` therefore advises checking untrusted code "under an outside bound on resident memory, such as 15 GiB". No entry reports a false verdict through the borrow checker; its listed risk is that "a returned closure's contract assumes bounds between lifetimes that the borrow checker and the prover's `closures/nested.rt` pick, and its maker's theorem doesn't show them", which "a verdict shows ... at each call".

---

## 15. Other targets

None. The only target is x86-64 Linux ([overview](overview.md)). MIR takes the target as a parameter (pointer size, byte order, widest atomic, page size, whether threads and mapping exist), and the semantics README sketches how vector operations would map to wasm, "but no backend targets these". There is no JS, Wasm, JVM or GPU backend.

---

## 16. Performance evidence

No benchmark in the repo measures memory management against another language or allocator. What exists:

| Claim | Source | Trust |
| --- | --- | --- |
| Frees of blocks from ended threads cost 1.4–3.6× the normal case in several scenarios | `library/heap/README.md` | Self-measured, no harness in the doc |
| Proved dev build stack use 3×, proved baseline 10× an unproved dev build (one test) | `compiler/backend/README.md` | One test |
| O3 can overflow at recursion depth ~100 in short programs | `THREAT_MODEL_DETAILS.md` | Stated |
| Generic tables: up to 4,096 per `dyn` copy prebuilt before `main`; default cache 256 MiB | `abi/tables/README.md` | Design limits |
| zlib and ray tracer whole-program numbers | [runtime](runtime.md#6-performance) | Preliminary; not memory-specific |

The heap's own stress test checks peak RSS per scenario, not speed (`library/heap/tests/stress/measure.sh`). Swift-style run-time generics cost table lookups unless the optimizer specializes ("Each call of a `dyn`'s generic method takes a lookup"); no number was found for that overhead.

---

## 17. What it costs the programmer

**Annotations.** Rust's lifetimes, plus `#[derive(Drop)]` on nearly every type and `T: Drop` on generic code that discards values. Linear types need explicit consumption patterns (`destroy_empty`, `while let`, `Some(_rest) => unreachable!()`). Contracts are needed wherever an operator could fail.

**Real compiler errors** (expected outputs under `compiler/borrowck/tests/`):

```
error: a value that can't be dropped is lost here; pass it on, or give its type `Drop` by a derive or a bound
  --> moves.rt:25:71
   |
25 | fn bad_linear_lost_on_one_path(c: bool, it: Linear) -> Option<Linear> { if c { Some(it) } else { None } }
   |                                                                       ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^
note: the value is at moves.rt:25:41
```

```
error: this is moved while it is borrowed
  --> moves.rt:21:58
   |
21 | fn bad_moved_while_lent(b: Box<u8>) -> u8 { let r = &*b; eat(b); *r }
   |                                                          ^^^^^^
note: the borrow is at moves.rt:21:55
```

```
error: this type has a written `Drop`, so a field can't be moved by itself; if `drop` has no body, use a pattern that names every field
  --> moves.rt:34:99
```

```
error: a generic type may not live long enough
  --> captures.rt:18:41
   |
18 | fn bad_captures_a_parameter<T>(it: T) { keep(move || it) }
   |                                         ^^^^^^^^^^^^^^^^
```

The most frequent errors across all 445 `.stderr` files (our count): "a lifetime may not live long enough" (193), "a borrowed value doesn't live long enough" (85), "a generic type may not live long enough" (77), "this value may have been moved" (33), "a value that can't be dropped is lost here" (23).

**Awkward or impossible patterns:**

| Pattern | Cost |
| --- | --- |
| Raw pointers, custom data structures | Every function that follows a pointer is proved by hand in separation logic ("much more work") |
| ~200 safe-code forms | "no proof can be generated yet"; the author proves the whole function by hand (`compiler/proving/proof-terms/README.md`) |
| Linear values across `await` or in `for` loops | Refused |
| `#[may_dangle]` drops | Many extra rules; using the marked lifetime in `drop` is unsupported |
| Specs about cell contents | Invisible to clauses; use `KeyedCell` |
| Stack requirements | Can't be stated; only running the build shows progress |
| Generic code nesting deeply | May compile and then abort at run time |

---

## 18. Rosetta: six small tasks

### 1. In-place map

**(real)** `tests/programs/allowing/reading/src/main.rt`. No allocation; `wrapping_mul` avoids the no-overflow proof obligation that `*item * 2` would create.

```rattle
pub fn double(items: &mut Vec<u8>) {
    for item in items.as_mut_slice() {
        *item = item.wrapping_mul(2);
    }
}
```

With `*item * 2` instead, the build leaves a goal that each element is below 128, which the caller must ensure through a `requires`.

### 2. Call a closure twice

**(sketch)**. `f` captures a heap `String`; `Fn` lets it be called by shared reference any number of times. `Unconditional` says it has no `requires`, so the two calls create no goals.

```rattle
fn apply_twice<F>(f: &F, x: Vec<u8>) -> Vec<u8>
where
    F: Fn(Vec<u8>) -> Vec<u8> + Unconditional,
{
    f(f(x))
}

fn caller() -> Vec<u8> {
    let tag: Vec<u8> = vec![7];
    let add = move |mut v: Vec<u8>| { v.extend_from_slice(&tag); v };
    apply_twice(&add, Vec::new())
}   // `add` (and its captured Vec) is dropped here: allowed because Vec<u8>: Drop
```

Memory: the closure is a struct on `caller`'s frame holding the captured `Vec` by value; each call appends to a heap buffer that may reallocate. If `tag` were a linear type, the closure would be linear and `caller` would have to consume it explicitly. Unverified: whether a closure with no clauses passes an `Unconditional` bound (the docs say callers "may pass only a closure with no `requires`"; an inferred `pre` might count as one, in which case drop the bound and prove each call's `pre`).

### 3. Tree with parent pointers

**(sketch)**, following the `Rc`/`Weak`/`RefCell` types used in `library/std/tests/knots`:

```rattle
#[derive(Drop)]
struct Node {
    value: u32,
    parent: RefCell<Weak<Node>>,
    children: RefCell<Vec<Rc<Node>>>,
}

fn build() -> Rc<Node> {
    let root = Rc::new(Node { value: 1, parent: RefCell::new(Weak::new()),
                              children: RefCell::new(Vec::new()) });
    let leaf = Rc::new(Node { value: 2, parent: RefCell::new(Rc::downgrade(&root)),
                              children: RefCell::new(Vec::new()) });
    root.children.borrow_mut().push(leaf);
    root
}   // dropping the returned root frees both nodes: parents are weak, so no cycle of strong counts
```

Memory: each node is one heap block holding the value and the counts. Strong counts are plain integers (not atomic); weak pointers keep the block but not the value alive. A recursive type through `Rc` needs `impl Model` with an `any` value if contracts must see it, and a contract sees nothing inside the `RefCell`s. A strong parent pointer would leak; nothing reports it. Alternatives: `std::collections::LinkedList` (proved doubly linked list), or a `Vec` arena with typed indices.

### 4. Open a file, use it, guarantee it is closed

**(real)** `tests/programs/cp/src/main.rt`, abridged:

```rattle
/// Each `?` drops the files that are open, which closes them.
fn copy() -> io::Result<()>
    requires io { length io.old ≡ 0 }
    always io { specs.Kept specs.Copying io.log }
    ensures io { specs.Finished result (specs.progress this-call.ends io.new) }
{
    let mut from = File::open("in")?;
    let mut options = OpenOptions::new();
    options.write(true).create(true);
    let mut to = options.open("out")?;
    copy_all(&mut from, &mut to)?;
    to.close()?;
    Ok(())
}
```

If `copy_all` fails, `?` returns and the compiler-inserted drops close both files. `to.close()` is called explicitly to see the error. The `always io` clause is checked after every system call, so the proof covers the closing calls too. A panic instead aborts with `SIGILL` and runs no drops; the kernel closes the descriptors.

### 5. Share a large immutable value between two concurrent tasks

**(sketch)** using `thread::join`, whose two closures may borrow from the caller's frame, so no reference count is needed (the shape of `examples/chunks`):

```rattle
fn sums(big: &Vec<u64>) -> (u64, u64) {
    let half = big.len() / 2;
    thread::join(
        || big[..half].iter().fold(0u64, |a, x| a.wrapping_add(*x)),
        || big[half..].iter().fold(0u64, |a, x| a.wrapping_add(*x)),
    )
}
```

Memory: no copy and no count; `&Vec<u64>` is `Sync` because `u64` is. `join` returns only after both threads finish, so the borrow cannot outlive `big`. For detached threads, `Arc<Vec<u64>>` with atomic counts is the alternative. Note `join` returns its results directly, with no `Result`, "since a panic aborts" (`library/std/README.md`).

### 6. Use after move

**(real)** `compiler/borrowck/tests/moves.rt` and `moves.stderr`. The compiler rejects it:

```rattle
fn bad_whole_after_part(t: Two) -> Two { eat(t.a); t }
```

```
error: this value may have been moved
  --> moves.rt:17:52
   |
17 | fn bad_whole_after_part(t: Two) -> Two { eat(t.a); t }
   |                                                    ^
note: the move is at moves.rt:17:42
```

Through a raw pointer, a use after free compiles inside `unsafe` but gets no proof: a by-hand proof would have to show `raw_bytes` for bytes it gave back to `deallocate`, which `no_use_after_free` shows is impossible. In an unproved build it would run and corrupt memory.

---

## 19. Takeaways as options

| Option | What it buys | What it costs |
| --- | --- | --- |
| **Ownership checker as untrusted search + proved checker** | The borrow checker can be clever (Polonius-style, path-by-path) without growing the trusted base; its bugs cost completeness, not soundness | A whole program logic, a certificate format, and a checker proved in a proof assistant; ~200 forms with no generated proof |
| **Linear by default, `Drop` opt-in** | Must-consume resources for free; no forgotten tokens | `derive(Drop)` everywhere; friction with loops, `await`, matches; still no leak freedom |
| **Kind depending on lifetime (`Copy` only at `'static`)** | Fine-grained resource rules | Surprising errors |
| **No aliasing model in the IR; heap safety only in the logic** | Simple IR semantics; allocators are ordinary code that can be swapped and proved | Memory safety is no longer a property of the language alone: it rests on trusted library contracts and on proofs; unproved builds are unsafe |
| **Allocator as a trait that issues a free-right token** | Use-after-free and double-free proved once for every allocator; arenas and bump allocators fit the same API | Every heap-owning type needs `impl Owns` and hand proofs |
| **Ghost names for `&mut` final values instead of prophecy variables** | Function specs can talk about `.new` without a prophecy machinery in the logic | Only works because ownership never depends on a final value; loops need "updates" invariants |
| **Run-time generic layouts (compile once, tables at run time)** | Each generic function verified once for all types; small code | Run-time aborts (`type_overflow`, `table_overflow`) that proofs can't exclude; a table runtime outside the source language |
| **No unwinding** | No unwind-safety reasoning; drops never run mid-panic | Resources rely on process exit after a panic |
| **Limits that ban "runs out of heap"** | A verified "never aborts for lack of memory" claim | Code must use `try_` methods throughout |
| **Leaving stack depth unprovable** | Simpler theorem | A program that overflows at once meets every contract; stack use varies 3–10× between builds |

---

## Corrections applied to other pages

Applied to the sibling pages on 2026-12-20.

- [overview](assessment.md#limitations-and-known-holes) says "**Resource exhaustion.** Stack and heap overflow are allowed anywhere". For the heap this is too strong: running out of heap can be ruled out by a `limited_to (λ _. all_but runs_out_of_heap)` spec plus `try_` methods (`docs/GUIDE.md`: "only a special limit rules out running out of heap"; `tests/programs/allowing/frugal`, `fallible`). Stack overflow can indeed never be ruled out. Note also that "heap overflow" in the threat model means overflowing a block's bounds, which *is* ruled out.
- [runtime](runtime.md#2-memory-allocation-and-concurrency) and [type-system](type-system.md#2-ownership-and-borrows) say "There is no GC and no RC in the language." That is true of the language, but `std` ships `Rc`, `Arc` and `Weak` with Rust's API (non-atomic and atomic counts), proved safe as `unsafe impl Owns` types. A reader may otherwise conclude that no reference counting exists at all.
- [type-system](type-system.md#2-ownership-and-borrows) lists only "`core`/`alloc`/`std` contracts" as what rules out heap overflow, use-after-free and double free. `docs/THREAT_MODEL_DETAILS.md` names `core`, `alloc`, `heap`, `global` and `std`. Minor.
- [type-system](type-system.md#2-ownership-and-borrows) says the borrow checker "tracks loans separately along each path". More precisely, each loan is first checked with all flows merged, and only a loan that fails is followed path by path (`compiler/borrowck/README.md`, "Big ideas" 1). The effect for the programmer is the same.

---

## Sources

All from the repository `anthropics/rattle` (https://github.com/anthropics/rattle), commit `3237c14`, read from a local clone. No web pages were used for this page; nothing was built or run.

| Path | Used for |
| --- | --- |
| `rattle/docs/GUIDE.md`, `REFERENCE.md` (read in full) | Linear/Drop/Copy, panics, stack overflow signal, generics compiled once, table space, threads, pinning, async rules, missing features |
| `rattle/docs/THREAT_MODEL.md`, `THREAT_MODEL_DETAILS.md` (read in full) | What a verified build guarantees, trusted contracts for heap safety, unproved-build hazards, known holes, the OOM-vacuity example, machine assumptions |
| `rattle/docs/BY_HAND.md` (read in full) | Separation-logic assertions, `&mut` ghost names, `impl Owns` |
| `rattle/logic/README.md`, `logic/guarantees/README.md`, `logic/semantics/README.md`, `logic/typing/README.md`, `logic/checker/README.md`, `logic/futures/README.md`, `logic/coroutines/README.md`, `logic/foreign/README.md` | Memory model of MIR, `IsVerified`, what `IsCorrect` doesn't say, prophecy-free `&mut`, checker design |
| `rattle/logic/checker/src/Proofs/Soundness.antt` | `checker_is_sound` |
| `rattle/logic/semantics/language/src/Layout/Rules.antt` | Field order |
| `rattle/compiler/borrowck/README.md`; `tests/{moves,loans,drops,captures}.rt` + `.stderr` | Borrow checker design; real error messages |
| `rattle/compiler/proving/derivation/README.md`, `statements/README.md` (closures, cells, recursive types, derived drops), `proof-terms/README.md` (unsupported forms) | Closures' inferred contracts, cells, recursion, limits |
| `rattle/compiler/backend/README.md`, `abi/tables/README.md`, `abi/layout/src/lib.rt`, `runtime/src/lib.rt` | Stack use, run-time tables, overflow trap |
| `rattle/library/core/README.md`, `core/src/alloc/allocator.rt`, `core/specs/Lemmas/Unsafe/Allocator/Safety.antt` | Allocator trait, safety lemmas, cells, `Slot` |
| `rattle/library/std/README.md`, `std/src/rc.rt`, `std/src/fs/file.rt`, `std/tests/knots/src/lib.rt` | `Rc`/`Arc`/`Weak`, `File`, cycles |
| `rattle/library/{alloc,heap,arena,bump,os}/README.md`, `heap/src/lib.rt`, `heap/tests/stress/measure.sh` | Allocators and their limits |
| `rattle/tests/programs/linear/**`, `allowing/{reading,frugal,fallible}`, `cp/src/main.rt`; `examples/chunks/src/lib.rt`; `tests/language/futures/sent/refused.stderr` | Rosetta and example code |
| `rattle/RELATED_WORK.md` | Mimalloc paper; Verus/Creusot ghost owner in `LinkedList` |
| `x86-model/x86/docs/MEMORY.md` (first 60 lines) | Departures from TSO |
| `antt/docs/soundness-record.md` (summary rows and §5) | Memory-related kernel faults J4/J5; Rattle's audit |

Not read: the borrow checker's and heap's `.rt`/`.antt` sources beyond the files named; `x86-model` beyond the first part of `MEMORY.md`; the rest of `antt/docs/soundness-record.md`.
