# Vine: memory model

Vine has no garbage collector and no reference counting. A running Vine program is an **interaction net**: a graph of small nodes ("agents") joined by wires. Each wire end belongs to exactly one node, so every node has exactly one owner, and memory is freed as a side effect of the rewrites themselves. Copying and discarding are explicit nodes (a *duplicator* and an *eraser*), and in the language they appear as two traits, `Fork` and `Drop`. Values are linear by default: the compiler rejects a value that is used twice or not at all, unless its type implements `Fork` or `Drop`. Back to [overview](overview.md). The surrounding facts are on [runtime](runtime.md) and [type-system](type-system.md).

| | |
| --- | --- |
| Mechanism | Interaction-net rewriting on the IVM. Erasers free nodes; duplicators copy lazily, one node per interaction. Mutation is rewiring. |
| Decided when | **Compile time:** where `fork`/`drop` calls go, and whether a type may be copied or dropped. **Run time:** the actual copying and freeing, one local rewrite at a time. |
| GC? | No. No tracing and no pauses. |
| RC? | No. No counts are kept anywhere. |
| Programmer writes | Flexibility marks on types, parameters and closures (`T`, `T?`, `T+`, `T*`; `fn?`, `fn*`); `&` for references; `~` for inverses; `Fork`/`Drop` impls for custom types; `safe`/`unsafe` around low-level code. |
| Can go wrong at run time | A **vicious circle**: a cycle of wires with no active pair, which deadlocks and leaks (detected after the run as Allocated ≠ Freed). Heap exhaustion ("OOM" panic, 4 GiB default heap). Errors from misused `unsafe` code or from extrinsics (a linear extrinsic copied or erased). Unbounded work if a dropped argument diverges (the IVM is strict). |

**Version read.** Every Vine docs page (Typst sources at `main`, the same text as https://vine.dev/docs/), and the source of `VineLang/vine` at `cf0c325` (2026-08-24, still the latest commit on 2026-12-20): `ivm/src/runtime/*`, `ivm/src/host/{runner.rs,ext/common.rs}`, the compiler's coercion, analyzer, local-emission, closure and backend passes, and `root/` (`util.vi`, `ops/flex.vi`, `data/{List,Array,Set,Map}.vi`, `IO/{IO,File}.vi`, `numeric/{N64,F64}`). We did not build or run anything. **(real)** snippets are copied from those files, with abridgements marked. **(sketch)** snippets were written for this page and never compiled.

---

## 1. The model in one example

Here is a whole program with its memory story. **(real)**: the body of `sub_min` is `vine/examples/sub_min.vi`. **(sketch)**: the comments.

```vi
pub fn main(&io: &IO) {            // `io` is the only IO handle (linear: no Fork, no Drop)
  let list = [4, 3, 7, 9];         // 4 cons nodes (γ agents) in the IVM heap; one owner: `list`
  sub_min(&list);                  // `&list` = (current list, hole for the final list)
  io.println("{list.show()}");     // `list` used again: reads the value written into the hole
}                                  // `list` is now unused → compiler inserted `list.drop()`:
                                   // an eraser walks the 4 cells and frees them
pub fn sub_min(&list: &List[N32]) {
  let loop min: N32;               // a wire whose value arrives later
  let min_acc = None[N32]();
  for &val in list.iter_ref() {    // each element is a place: value in, new value out
    if min_acc is Some(m) impl val < m { min_acc = Some(val); }   // `val` used twice → fork (an N32 copy is O(1))
    val -= min;                    // overwrite in place = rewire the element's slot
  }
  min = min_acc.assume();          // fills `min`; the value flows back to every iteration
}
```

Who frees what, and when:

| Thing | Lives | Freed by | When |
| --- | --- | --- | --- |
| A list cell | A 16-byte node in the IVM heap | The interaction that consumes its two wires: a match annihilates it, or an eraser commutes through it | As soon as that interaction fires |
| An `N32` | Inside the 64-bit port word itself (no heap) | Nothing to free | — |
| The old value of `val` | A wire end | Pattern match plus rewire | Immediately |
| `io` | An opaque extrinsic value | Never: it must come back out of `main` | Checked at the end ("the net did not return its `IO` handle") |

## 2. Where values live

There is no stack and no separately managed heap at the language level. There is one **net**, stored in one big IVM heap of fixed size, plus a few Rust-side boxes for host objects (open files, I/O errors).

### Words and nodes

Everything is a 64-bit **port word**. **(real)** `ivm/src/runtime/port.rs`, abridged:

```rust
/// - the top 16 bits are its *label*
/// - the next 45 bits are the non-alignment bits of its *address*
/// - the bottom 3 bits are its tag
pub enum Tag { Wire = 1, Graft = 2, Erase = 3, ExtVal = 4, Comb = 5, ExtFn = 6 }
```

A binary node (a constructor γ, duplicator δ, or extrinsic function) is a 16-byte, 16-aligned pair of atomic words. Each word holds what is on the other end of one auxiliary wire. The node's principal port is not stored in the node: it is a pointer to the node, held by whoever is linked to it. **(real)** `heap.rs`:

```rust
/// An aligned region of memory storing two atomic words.
#[repr(align(16), C)]
pub(crate) struct Node(pub AtomicWord, pub AtomicWord);
```

Nilary agents take no heap at all. These are the eraser, a reference to a global net ("graft"), and small extrinsic values (`N32`, `F32`, `Bool`, `Char`, `IO`), which all sit inside the port word. An `N32` is stored as `value << 3` in the 45-bit payload (`common.rs`).

### What does not fit in a word

| Type | Representation | Copy cost |
| --- | --- | --- |
| `N32`, `I32`, `Char`, `Bool`, `F32` | Inline extrinsic value, marked copyable | One interaction, O(1) |
| `N64` | A Vine struct: `struct N64(pub (N32, N32))` | `duplicate`: lazy, two words |
| `F64` | A **non-copyable** extrinsic that is boxed into an IVM heap pair (`make_pair`) | An explicit `vi:f64:fork` extrinsic |
| `File`, `io::Error`, extrinsic lists | A Rust `Box` outside the IVM heap; the port holds the pointer | Not copyable |
| Tuples, structs, enums, `List`, `Array`, `Map` | Trees of γ nodes | Lazy, one node per interaction (§5) |

### Boxed vs unboxed, and layout control

There are two kinds of value: the inline (unboxed) extrinsic scalars, and everything else, which is a tree of nodes. You cannot choose a layout in any other way. At the IVM level, the compiler turns tuples, functions, references and "interfaces" into binary `ivm:x` nodes, and every duplicator into `ivm:y`. **(real)** `vine/src/backend.rs`:

```rust
replace_name([vi.ref_, vi.fn_, vi.tuple, vi.dbg, vi.interface], ivm.x),
replace_name([vi.dup], ivm.y),
chain_binary([ivm.x, ivm.y]),
```

A struct and its content share one representation, because the `Struct` view is the identity net ([metaprogramming](metaprogramming.md#the-method-bodies-are-synthesized-nets)). There is no packing, no arrays of unboxed scalars, and no contiguous memory: `Array[T]` is a balanced binary tree (§5).

### Code

A function is a named global net. A reference to it is a nilary `Graft` port that points to read-only instructions. It costs no heap until it meets something, and then it is expanded ("grafted"), node by node.

## 3. Who frees, and when

### Why no GC and no RC is needed

An interaction rewrites two nodes that face each other principal to principal. Each rule consumes both nodes and reconnects their wires. Every wire end has exactly one owner, so once a node is consumed nothing else can reach it, and no count or trace is needed. The three rule shapes, and their memory effect:

| Rule | Example | Memory |
| --- | --- | --- |
| Annihilate (same label) | A constructor meets a pattern match | Frees 2 nodes, allocates 0 |
| Erase (eraser meets a node) | `drop` of a pair | Frees 1 node; the eraser is copied onto both sub-wires (erasers are free words) |
| Commute (δ meets γ) | `fork` of a pair | Frees 2 nodes, allocates 4: one constructor copied, with the copying pushed down |

### What the freeing code does

A node's memory is two wire slots. Following or linking through a wire frees that slot. When both halves of a node are free, the node goes onto the worker's free list. **(real)** `allocator.rs`:

```rust
pub(crate) fn free_wire(&mut self, wire: Wire<'ivm>) {
  self.stats.mem_free += 1;
  unsafe {
    let free = Word::from_bits(!0b111);
    let addr = wire.addr();
    addr.as_word().store(free);
    if addr.other_half().as_word().load() == free {
      let addr = addr.left_half();
      if addr.as_word().compare_exchange(free, Word::from_ptr(self.alloc.head.0)).is_ok() {
        self.alloc.head = addr;
      }
    }
  }
}
```

Allocation pops from the free list and otherwise bumps a pointer. When both run out it panics: **(real)** `self.alloc = self.alloc_pool.pop().expect("OOM");`. There is no compaction and no moving.

### What the compiler inserts

The distiller (the compiler pass that lowers typed code to flow graphs) and the emitter turn every extra use into a `Fork::fork` call and every missing use into a `Drop::drop` call. A place used as a value calls `fork`, and overwriting a place calls `drop` on the old value. **(real)** `vine/src/features/coerce.rs`, abridged:

```rust
Inverted(false) => match flex.fork {
  Some(impl_) => { /* Step::Ref(value, space); Step::Call(fork_rel, [ref], out) */ }
  None => Port::error(ty, self.diags.error(Diag::CannotFork { span, ty })),
},
Inverted(true) => match flex.drop {
  Some(impl_) => { /* Step::Call(drop_rel, [space], nil) */ }
  None => Port::error(ty, self.diags.error(Diag::CannotDrop { span, ty })),
},
```

For locals, the emitter wires the one source to its single sink directly. With several sinks it chains `fork` calls, and with none it calls `drop` (`features/local.rs`, `finish_local`). The last use of a variable is therefore a move, with no copy.

### `become`: the generic copy collapses to one δ

A `List[T]`'s `fork` is written as `self.map_ref(Fork::fork)`. When the element's `Fork` is the primitive `duplicate`, the attribute `#[safe become(duplicate)]` makes the whole impl specialize to `duplicate` itself: a single `vi:dup` node that copies the list lazily. **(real)** `root/data/List.vi` and `root/util.vi`:

```vi
#[safe become(duplicate)]
pub impl [T+]: Fork[List[T]] {
  fn fork(&self: &List[T]) -> List[T] { self.map_ref(Fork::fork) }
}

pub unsafe fn duplicate[T](&value: &T) -> T {
  $ivy { ${value} = vi:dup(${~value} ^) }
}
```

`Drop` does the same with `become(erase)`: one eraser node frees the whole structure as it spreads. The specializer applies the substitution only when every element impl also becomes `duplicate`/`erase` (`specializer.rs`, `impl_.rs::resolve_tir_impl_become`).

### Cost per operation

| Operation | Interactions | Heap |
| --- | --- | --- |
| Move (last use) | 0 (a wire link) | 0 |
| `fork` of an `N32` | 1 copy | 0 |
| `fork` of an n-node structure | About n commutes, done only as both copies are consumed | Up to +n nodes |
| `drop` of an n-node structure | About n erases | −n nodes |
| `x = v` (overwrite) | A `drop` of the old value plus links | −old |

Speed per interaction, from the docs: about 63M interactions per second on one thread, on unstated hardware ([runtime](runtime.md#4-statistics-and-performance)).

### What the statistics say

**(real)** the docs' statistics page:

```
Memory
  Heap                   784 B
  Allocated      242_850_688 B
  Freed          242_850_688 B
```

`Heap` is the high-water mark. Allocated and Freed are totals over the run, counted in 8-byte words. "These numbers should always match; if they differ, that indicates that there was a vicious circle in the interaction net." The runner raises the flag mechanically. **(real)** `host/runner.rs`:

```rust
self.runtime.flags.vicious = self.runtime.stats.mem_free < self.runtime.stats.mem_alloc;
```

Real snapshots at `cf0c325` show a tiny peak heap against huge allocation churn: `stream_primes` allocates 2.78 GB in total with a 227 KB peak, and `fib` allocates 271 KB with an 8.3 KB peak. Memory reuse through the free list is the common case.

## 4. Static vs runtime: what is checked when

| Property | When | By what |
| --- | --- | --- |
| A value is used exactly as often as its flexibility allows | Compile time | The analyzer's dataflow over stages (`CannotFork`, `CannotDrop`) |
| A variable is read only after it is written | Compile time | The same analysis (`UninitializedVariable`) |
| No use-after-free, no double free, no dangling reference | **By construction**, not by a check | A wire has two ends; a consumed node is unreachable |
| No data races | By construction | Interactions are local, and two active pairs never share a node |
| `IO` is neither duplicated nor dropped | Compile time (no impls), plus a run-time flag for `unsafe` misuse | Type system; `ext_copy`/`ext_erase` flags |
| No leaks | **Run time, after the fact** | Allocated vs Freed when the run ends |
| No deadlock (vicious circle) | **Not checked** statically | Detected only as leaked memory |
| Heap bound | Run time | An "OOM" panic |
| Correct use of `unsafe` primitives (`transmute`, `erase`, unsafe enum fields) | Not at all | The programmer's `safe` assertion |
| Recursion depth | n/a | There is no call stack (recursion is graph growth, bounded by the heap) |

## 5. Aliasing, sharing and mutation

### Values, spaces, places

Every expression is a **value** (data out), a **space** (data in), or a **place** (both). Mutation is plugging a new value into a space. **(real)** the docs:

```vi
let x = 1 + 2;   // value
x + 1;           // place → value: fork
x = 5;           // place → space: drop the old 3
x *= 2;          // place: read 5, write 10
```

### References without lifetimes

A *borrow* (Rust's term for a temporary reference that must not outlive what it points to) needs lifetimes so the compiler can prove the target is still alive. A Vine `&T` needs none. A reference is a pair of the current value and a **space for the final value**, the hole the owner will read from next. The owner's later reads are already wired to that hole, so the reference cannot dangle: the owner simply waits on the wire. The docs' commented-out sketch of the coercions says it directly. **(real)** `docs/features/values_spaces_places.typ` (comment in the source):

```vi
// fn place_to_space[T; Drop[T]](&place: &T) -> ~T {
//   let &(value; space) = &place;
//   Drop::drop(value)
//   ~space
// }
```

Splitting a reference into field references, and mutating through it. **(real)** the docs:

```vi
fn increment(&n: &N32) { n += 1; }

fn increment_pair(r: &Pair) {
  let &Pair(*x, *y) = r;   // x: &N32, y: &N32
  increment(x);
  increment(y);
}
```

Since a reference is itself a linear value, "two references to the same place" means two *sequential* borrows. Forking a reference re-borrows it, and dropping one writes the unchanged value back. **(real)** `root/ops/flex.vi`:

```vi
pub impl ref[T]: Fork[&T] { fn fork(&&value: &&T) -> &T { &value } }
pub impl ref[T]: Drop[&T] { fn drop(&_: &T) {} }
```

Because nothing forbids it statically, a reference can outlive its owner's scope: the final write just lands in a variable that is then dropped. **(sketch, unverified whether it compiles)**:

```vi
fn leak_ref() -> &N32 {
  let x = 1;
  &x            // fine in Vine: x's later "reads" are just its drop at scope end
}
```

### The inverse `~T`

`~T` is an expectation of a `T` that someone must fill. A space becomes a value with `~`, and `~~T = T` (see [type-system](type-system.md#4-the-inverse-t)). The standard `List` relies on it for memory: a list is a front stream plus an **inverse of its back**, the unfilled tail hole. That makes `++` O(1) and allocation-free: it plugs `a`'s hole with `b`'s front. **(real)** `root/data/List.vi`:

```vi
pub struct List[T](pub.root (N32, Stream[T], ~Stream[T]));

pub impl [T]: Concat[List[T], List[T], List[T]] {
  fn concat(List[T](a_len, a_front, a_back), List[T](b_len, b_front, b_back)) -> List[T] {
    ~a_back = b_front;
    List(a_len + b_len, a_front, b_back)
  }
}
```

This is a *difference list* (a list carrying a pointer to its unfilled end), with linearity guaranteeing that the hole is filled exactly once.

### Mutation is rewiring, and "in place" means "no copy"

`val -= min` inside `iter_ref` takes the element out, wires in the new element, and frees the old wire slot. No second list exists, though individual nodes are freed and reallocated from the free list. Imperative-looking code is still pure: there is no shared mutable memory, only wires.

### Sharing immutable data

Vine has no shared pointer. Using a value in two places always means `fork`, so two readers each end up holding a copy of whatever part they traverse. The copy is **lazy**: the δ node copies one constructor per interaction, only as both sides consume it, and a part that one side drops is erased before it is ever copied. Constants and functions are the exception: a graft reference crosses a duplicator by being copied as a word (`(Graft, Comb) if label != 0 => self.copy(c, d)` in `interact.rs`), so code is shared, not copied.

### Copy cost of the standard data structures

From the doc comments and the `Fork` impls in `root/data/*.vi`:

| Type | Shape | Index | Fork | Drop |
| --- | --- | --- | --- | --- |
| `List[T]` | Stream plus back hole | O(i) | `map_ref(fork)`, or one δ via `become` | Iterate, or one ε |
| `Array[T]` | Braun-like binary tree (`unsafe enum Node { leaf, branch }`) | O(log n) | `Node::fork` recursion, or δ | `Node::drop`, or ε |
| `Map[K, V]` | `struct* Map(Set[(K, V)])` | O(log n) | Via `Set` | Via `Set` |
| `Set[T]` | Weight-balanced tree, `Nullable[(Set, T, Set)]` | O(log n) | `node.data.fork()`, or δ | ε |
| `String` | `List[Char]` | O(i) | δ | ε |

A whole-structure copy is O(n) in work. It is lazy and parallel, and a copy that is never fully traversed is never fully built. A **persistent** structure (an immutable structure that shares unchanged parts between versions) is impossible here, because sharing is copying.

## 6. Linearity, affinity, uniqueness in the types

Every type has a **flexibility**: whether `Fork[T]` and/or `Drop[T]` exist. The marks follow regex quantifiers. *Linear* means used exactly once, *affine* at most once, *relevant* at least once, and *unrestricted* any number of times.

| Mark | Fork | Drop | Uses | Name |
| --- | --- | --- | --- | --- |
| none | no | no | exactly 1 | linear |
| `?` | no | yes | 0–1 | affine |
| `+` | yes | no | ≥ 1 | relevant |
| `*` | yes | yes | any | unrestricted |

**(real)** the docs:

```vi
pub struct* Named[T](String, T);      // derives Fork/Drop when T has them
fn lots_of[T*](value: T, length: N32) -> List[T] { ... }   // ≡ [T; Fork[T], Drop[T]]
let called_at_most_once = fn? (...) { ... };
```

Linearity is **the default**, and flexibility is **ordinary trait resolution**. That makes it polymorphic for free: `List[T]` is `Fork` exactly when `T+` holds (`impl [T+]: Fork[List[T]]`), and is droppable when `T?` holds. There is no separate kind system. A type with neither impl, such as `IO` or `File` (`pub type File;` has no impls), is a must-use resource.

Inverses flip the sense: the flex search also looks at `~T` (`finder.rs::_find_flex`), and finding impls on both `T` and `~T` is an error (`BiFlexible`). The compiler's own test shows how strict the rule is. **(real)** `tests/fail/inflexible.vi` and its snapshot, abridged:

```vi
struct None();
struct? Drop();

pub fn normal() {
  let none: None;
  None() = none; // error
  none = None(); // error
  ...
}
```

```
error: variable of type `None` read whilst uninitialized
    @ inflexible.vi:11:12
error: cannot drop `None`
    @ inflexible.vi:12:3
 12 |   none = None(); // error
error: cannot fork `Drop`
    @ inflexible.vi:34:12
```

**Uniqueness** (the guarantee that a value has a single reference, so it can be updated in place) is not a separate concept in Vine, because every value is unique by construction. **Inference:** flexibility of locals is inferred, and annotations appear only on declarations (types, generic parameters, closures).

## 7. Closures

A closure's flexibility says how often it may be called: `fn` once, `fn?` at most once, `fn+` at least once, `fn*` any number of times. The compiler generates the closure's fork and drop bodies only when the mark allows (`fn_.rs::distill_closure`: `closure.flex.fork().then(...)`).

A closure captures outer variables as **places**, so it can mutate them, and those mutations are visible to the enclosing scope. **(real)** `tests/programs/sort.vi`:

```vi
let i = 0;
let rng = Pcg32::seeded("Nils made me seed this");
let list = List::from_fn(len, fn* () {
  i += 1;
  (rng.gen_n32() % 100, i)
});
```

`from_fn` calls the `fn*` closure `len` times, and `i` and `rng` advance from call to call. Our reading of the emitter, **unverified**: forking a closure emits two sequential transfers to the closure's interface (`Header::Fork(former, latter)`), so the captured places thread through the copies in order. Copies of a closure therefore form a chain of reads and writes, not independent clones. Copying a closure copies (forks) its captured values; a `fn*` closure that captures a `File` is rejected because `File` cannot be forked.

`apply_twice` needs a `fn+` or `fn*` bound. **(sketch)**, using the `fn F(T) -> U` bound syntax from `root/data/List.vi`:

```vi
fn apply_twice[T, F+; fn F(T) -> T](f: F, x: T) -> T {
  f(f(x))     // `f` used twice → fork; the second copy runs after the first
}
```

Closures cannot be "sent elsewhere" in any special way, because there are no threads. A closure is a value like any other.

## 8. Cyclic and shared data

A net can contain cycles of *wires*, but not of *ownership*: every node has one parent wire. So:

- **A parent pointer or doubly linked list is not expressible** as two-way node references. The idioms are a zipper (sketch below), an index into an `Array`/`Map`, or the inverse for "a value from later" (`sub_min`, the `List` back hole).
- **A cycle that never resolves is a vicious circle**: no active pair is left, the nodes are never freed, and the run reports it. Inverses make such a cycle writable in safe code. **(sketch, unverified)**:

```vi
let add_one: (~N32, N32) = do { let x: N32; (~x, x + 1) };   // docs' "DIY function"
let (~i, o) = add_one;
i = o;     // output wired to its own input: no value ever arrives
           // expected at run end: "Error: the net created a vicious circle"
```

**(real)** `flags.rs`: `errors.push("Error: the net created a vicious circle");`

- **Shared immutable data** is lazily copied (§5); **caches** are values threaded through `&` references.

## 9. Resources that are not memory

Resources are linear extrinsic values with no `Fork` and no `Drop`, so the type checker forces a program to release them. `File::close` is the only way to get rid of a `File`. **(real)** `root/IO/File.vi`, abridged:

```vi
pub type File;                         // no Fork, no Drop

pub mod File {
  pub fn open(&io: &IO, path: String) -> Result[File, Error] { ... }
  pub fn .close(file: File, &io: &IO) {
    safe $ivy { ${io} = vi:ext#2[root:io:file:close](${file} ${~io}) }
  }
  pub fn .read_byte(&self: &File, &io: &IO) -> Result[Option[N32], Error] { ... }
}
```

Usage. **(real)** `tests/programs/file.vi`, abridged:

```vi
let missing_file = File::open(&io, "no-way-this-file-exists.txt");
match missing_file {
  Ok(f) { f.close(&io) }
  Err(_) {}
}
```

Leaving out the `Ok` arm's `close` is `cannot drop File` at compile time. `io::Error` *is* droppable, through an explicit `root:io:error:drop` extrinsic that frees the Rust `Box`.

**On error.** There are no exceptions and no unwinding. Early exit is ordinary control flow (`return`, `.try`), so a live `File` on the early-exit path is a compile error. A *runtime* error such as `debug::error` or a failed `assume` produces an error node. In release mode the program reports only "the net did not return its `IO` handle". If an `unsafe` path erases a linear extrinsic, the runtime sets `ext_erase` ("a linear extrinsic was erased"), and the Rust `Box` behind a `File` is then never dropped: our reading, **unverified**. **(real)** `tests/snaps/programs/nothing_lasts_forever/output.txt` (the program does `safe #root::util::erase(&io)`):

```
Error: the net did not return its `IO` handle

Error: a linear extrinsic was erased
```

**Locks:** none, since there is no shared mutable state (§11). **Destructors:** `Drop` impls are user code that runs when the compiler inserts a drop, so a custom `Drop` can release a resource.

## 10. Effects, continuations and async

There are no handlers and no first-class continuations ([effects](effects.md#the-linear-io-handle)). The effect discipline is the linear `IO` token, which is threaded by reference. The handle is "updated after every low-level IO operation", which orders effects even though "IO calls are asynchronous and do not block the execution of the rest of the program". A continuation in a net would be a wire, and so linear by default. Multi-shot continuations would need `fork` on a value containing pending duplicators: the labelled-fan correctness hazard ([runtime](runtime.md#optimal-sharing-and-the-dup-of-dup-oracle-problem)). Vine does not offer them. Cancellation does not exist. The closest thing is dropping a computation's result: erasers then consume whatever was feeding it, but the IVM is **strict** (it reduces every active pair, including inside values that are later dropped), so a dropped divergent computation still runs forever. The third-party `vine-aviary` experiments put it this way: "The IVM reduces every redex, including those inside an argument that is later dropped."

## 11. Concurrency

There are no threads, tasks, channels or locks in the language. Parallelism is implicit: every active pair is independent work, and `vine run --workers n` spreads pairs across threads. **(real)** `parallel.rs`: each worker owns a `Runtime` with its **own allocator, carved out of the shared heap**.

```rust
let alloc = self.alloc_pool.pop().unwrap_or(self.alloc.fork(i, threads));
```

Data-race freedom follows from the rewrite rules: two active pairs never share an agent, and the only cross-thread contact is linking a wire, done with relaxed atomics (`swap` on the wire's target word; `compare_exchange` when freeing). There is no atomic reference counting, because there are no counts. Memory consequences:

| Fact | Source |
| --- | --- |
| The heap is split into per-worker chunks at start; a worker that exhausts its chunk panics "OOM" even if others have room | `Allocator::fork` plus `expect("OOM")`; our reading |
| A freed node goes to the freeing worker's free list, wherever it was allocated | `free_wire` |
| Memory statistics vary between parallel runs | Docs: "can vary when executed in parallel" |
| Interaction counts stay identical | Strong confluence |

Session-typed "channels" exist only as a library pattern over inverses (`tests/programs/par.vi`, [type-system](type-system.md#session-types-from-inverses-real-example)). They are values, not OS primitives.

## 12. Escape hatches

`unsafe` marks functions, constants, impls and enums, and `safe expr` asserts that an unsafe use is fine. **(real)** `tests/fail/unsafe_.vi` with its snapshot:

```vi
pub fn baz() {
  foo; // error
  $ivy {} // error
  safe foo; // ok
}
```

```
error: this is unsafe
    @ unsafe_.vi:20:3
 20 |   foo; // error
```

The unsafe primitives are in `root/util.vi`: `duplicate` (a raw δ), `erase`, `eraser`, `move`, and `transmute`. They build `Fork`/`Drop` for any type and drop a type's linearity. **(real)**:

```vi
pub unsafe fn move[T](&value: &T) -> T { replace(&value, eraser) }
pub unsafe fn transmute[C, T](value: C) -> T { $ivy { ^ = ${value} } }
```

Other hatches:

- **Inline Ivy** (`$ivy { ... }`) splices raw net code ([metaprogramming](metaprogramming.md#inline-ivy-writing-nets-by-hand)).
- **`unsafe enum`** gives unchecked variant access (`safe node.data`, `safe node.null`). `Array`, `Set`, `Nullable` and `List::Stream` are built this way, and unsafe enums cannot carry a flex mark.
- **Extrinsics** are the FFI. They are a fixed, host-registered set of Rust closures: arithmetic, stdio, files, args, `F64`, extrinsic lists. A Vine program cannot register new ones (docs: "In the future, this will be extensible").

There are no raw pointers, custom allocators or arenas. The heap size is the one allocator knob.

What misuse produces: `transmute` to the wrong extrinsic type makes the extrinsic fail ("an extrinsic function encountered an unspecified error", `tests/programs/invalid_extrinsics.vi`). Copying or erasing a linear extrinsic sets a flag. An `ivm:x` meeting an extrinsic it has no rule for is an "invalid interaction". The runtime survives all of these, because each is a flag on the run, not a crash.

## 13. What can still go wrong

| Failure | Possible? | Why |
| --- | --- | --- |
| Use-after-free, double free | No | One owner per wire end; freeing is consuming |
| Dangling reference | No | A reference's hole is wired to the owner's next read |
| Data race | No | Local rewrites; atomics on links |
| Leak | **Yes, in two ways** | A vicious circle (detected after the run); an erased linear extrinsic's Rust box (flagged) |
| Deadlock | **Yes** | The same thing as a vicious circle |
| OOM | **Yes** | The heap is fixed at start: 4 GiB by default on 64-bit (`1 << 32`) and 1 GiB on 32-bit pointers (`1 << 30`), halved until the OS grants it. `--heap`/`-H` with `K`/`M`/`G` suffixes. Exhaustion is a panic |
| Stack overflow | No call stack | Deep recursion grows the net instead (heap) |
| GC pauses | No | |
| Fragmentation | Little | Every node is 16 bytes, so the free list never fragments. Rust-side boxes are separate |
| Runaway work | Yes | The IVM is strict; dropped divergent work still runs |
| Silent wrong answer from `unsafe` | Yes | `transmute`, unsafe enum fields, inline Ivy |

The 45-bit address field in a port limits addressable memory to 2^48 bytes. Words are always 64-bit, with no 32-bit-word mode, so a 32-bit host still uses 64-bit ports (`word.rs`).

## 14. Proofs and erasure

n/a. Vine has no prover and no ghost values. The type system's linearity is the only static memory reasoning, and there are no proofs about aliasing.

## 15. Other targets

Vine compiles only to Ivy for the IVM (`backend.rs`: `enum Target { None, Ivm }`). There is no JS, Wasm or LLVM backend for programs. Only the language server builds for `wasm32`. Hedera makes Ivy agnostic to the interaction system, so a different runtime could consume Vine-system Ivy ([runtime](runtime.md#heterogeneous-nets-hedera-257)). The memory model would carry over unchanged to any interaction-net runtime, because it *is* the rewrite rules.

**Second-hand, unverified:** a DEV Community article (Nov 2026) reports that Architect Labs announced a "Frostbite" CPU, programmed in Vine via Ivy, with per-tile local memories. It also reports that "Tendrils", described as the company developing Vine, raised money to build a many-core processor. We did not read the primary announcements. Hardware numbers in that article are pre-silicon claims.

## 16. Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| 63.4M interactions/s sequential; 569M interactions/s on 16 workers (48M per worker) for an 11.1M-interaction program | Docs statistics page (pre-Hedera format, hardware unstated) | Low to medium: old, one program, no hardware |
| Peak heap far below total allocation (784 B vs 243 MB; `stream_primes` 227 KB vs 2.78 GB) | Docs; `tests/snaps/examples/*/stats` at `cf0c325` | High: deterministic for sequential runs |
| Allocated = Freed in every non-failing snapshot | Snapshots | High |
| Interaction counts are identical on every machine | Docs; strong confluence | High |
| Ideal parallel speedup (Breadth): fib 13, `par` 9, `mandelbrot` 422, `stream_primes` 382 | Snapshots (`--breadth-first`) | High as an upper bound; says nothing about wall time |
| Overhead roughly 50–100× native per core | Our estimate on [runtime](runtime.md#our-estimate-of-the-overhead-unverified-back-of-envelope) | Low |

No published comparison against GC'd or RC'd runtimes was found.

## 17. What it costs the programmer

**Annotations.** Few: a flex mark on each `struct`/`enum` and generic parameter, and `&` on parameters that are mutated or read without copying. Forgetting `*` on a data type is the most common failure, and its message is short. **(real)** a snapshot from `tests/snaps/fail/inflexible.error`:

```
error: cannot drop `Fork`
    @ inflexible.vi:21:3
 21 |   fork = Fork(); // error
```

The analyzer also warns `ValueLaterUsedHere` beside `CannotFork`.

**Silent copies.** Passing a variable by value when it is used again inserts a `fork`. For a list that is O(n) work, and nothing warns about it. The docs call this out themselves. **(real)**:

```vi
let e = is_empty(x); // inefficient; clones the whole list
```

The fix is to write `&self` APIs (as `List::len` does).

**Awkward or impossible patterns:**

- Doubly linked lists, graphs with back-edges, and parent pointers cannot be built; use indices or zippers.
- Persistent sharing: every `fork` is a real (lazy) copy.
- Resources on error paths: every exit path must close linear values by hand. There is no `defer`, but the compiler checks it.
- A reference stored in a structure ties up the owner's later reads until the structure is dropped. Ordering is implicit in wiring, which is easy to get wrong in your head.
- Release-mode errors are opaque ([tooling](tooling.md#debug-and-release-modes)).

## 18. Rosetta: six small tasks

### 1. In-place map

Double every element of a uniquely held list. **(sketch)**, following `sub_min`'s real `iter_ref` loop:

```vi
fn double_all(&list: &List[N32]) {
  for &val in list.iter_ref() {
    val *= 2;           // rewire each element slot; no second list exists
  }
}
```

Memory: each old element value is consumed and its wire slot reused. The peak heap stays at one list. `Array.at(i)` gives the same kind of per-element `&T`.

### 2. Call a closure twice

`apply_twice` is shown in §7. With `f = fn* (x: N32) { x + list.len() }` capturing a `List` by place, forking `f` threads `list` through both calls in order. **(sketch, the ordering is unverified)**. With a `fn` (linear) closure, the second call is rejected with `cannot fork`.

### 3. Tree with parent pointers

Not expressible: a node cannot have two incoming owners. A zipper keeps the path to the root explicitly. **(sketch)**:

```vi
enum* Tree { Leaf(), Node(Tree, N32, Tree) }
enum* Crumb { WentLeft(N32, Tree), WentRight(Tree, N32) }
struct* Zipper((Tree, List[Crumb]));   // focus + path back to the root
```

To free it, do nothing: at scope end the compiler inserts `drop`, which `become`s one eraser that spreads through the whole tree. An inverse can fake "a value from the parent" for a one-pass computation (repmin, [type-system](type-system.md#time-travel-sub_min-real-example)), but that is data flow, not a pointer.

### 4. Open a file, use it, guarantee it is closed

**(sketch)** on the real `File` API:

```vi
fn first_byte(&io: &IO, path: String) -> Result[Option[N32], File::Error] {
  let file = File::open(&io, path).try;
  let byte = file.read_byte(&io);      // no `.try` here: an early return would leak `file`
  file.close(&io);
  byte
}
```

Writing `file.read_byte(&io).try` instead should fail with `cannot drop File`, because the early-return path drops a `File` (unverified: we did not compile it). The guarantee comes from linearity. There is no destructor and no `defer`; the compiler simply refuses to let the file go unclosed.

### 5. Share a large immutable value between two concurrent tasks

There are no tasks. Two independent subcomputations run in parallel automatically, and giving both the value means a `fork`. **(sketch)**:

```vi
let big: List[N32] = load();
let a = sum(big);        // `big` used twice → big.fork() → one lazy δ (become duplicate)
let b = max(big);        // a and b reduce in parallel under --workers
```

Memory: not zero-copy. The duplicator copies each cell as both consumers pull it, which is up to 2× the list, built incrementally and in parallel. Passing `&big` to both instead serializes them, because the second borrow reads the first borrow's output.

### 6. Use after move

Using a linear value twice is a compile error. **(real)** the compiler's own test (`tests/fail/inflexible.vi`):

```vi
let fork: Fork;  ...  let drop: Drop;
Drop() = drop;
drop = Drop();
Drop() = drop; // error
```

```
error: cannot fork `Drop`
    @ inflexible.vi:34:12
```

For a `T*` type a second use is not "after move" at all: it is a fork, so it works. Use-after-free cannot be written outside `unsafe`.

## 19. Takeaways as options

| Option | What it buys | What it costs |
| --- | --- | --- |
| Linear by default, with copy and drop as traits (`T`, `T?`, `T+`, `T*`) | Resource safety and no GC/RC, with polymorphism from ordinary trait resolution | A flex mark on every data type; silent O(n) forks when a value is reused |
| Compiler-inserted `fork`/`drop` at extra or missing uses | Code reads like a GC'd language | Copy cost is invisible in the source |
| `become`: a generic copy collapses to one primitive lazy copy | O(1) to start a structural copy, paid incrementally | Needs a runtime with lazy duplicators |
| A reference as (value, hole for the final value) | Mutable borrows with no lifetimes and no dangling | References serialize access; aliasing reads costs copies |
| An inverse `~T` / write-once hole | O(1) list append (difference lists), out-parameters, circular programs | Cycles become writable: deadlocks are possible and only detected at run time |
| Must-use resources as no-`Fork`/no-`Drop` opaque types (`IO`, `File`) | Closing is checked on every path, including errors | Manual close on each path; no `defer` sugar |
| Leak detection as an invariant (Allocated = Freed) | A cheap, exact end-of-run leak and deadlock check | Detects leaks after the fact, not before |
| One fixed-size heap with 16-byte cells and a per-worker free list | No fragmentation, no pauses, no moving | A hard heap cap; static per-worker partitioning |
| Sharing equals copying (no shared immutable pointers) | No RC and no races | No persistent data structures; 2× memory for two readers |

## Corrections applied to other pages

Applied to the sibling pages on 2026-12-20.

- [runtime](runtime.md#current-snapshots-in-the-repo-deterministic-counts) says the snapshots' "Speedup … cB" "matches 10·log₁₀(Breadth) in centibels: our reading, unverified". The source formula is `((interactions / depth).log10() * 100.0).round()` (`ivm/src/runtime/stats.rs`), i.e. **100·log₁₀(Total/Depth)** centibels: fib's 114 cB = 100·log₁₀(12,481/898). This is now verified.
- [runtime](runtime.md#current-snapshots-in-the-repo-deterministic-counts) lists `hello_world` as 341 interactions and 640 B, which are the docs' numbers. The snapshot at `cf0c325` is **291 interactions, 704 B heap**.
- [tooling](tooling.md#cli) says "default heap 4 GB". More precisely, the default is `1 << 32` bytes (4 GiB) on 64-bit and `1 << 30` (1 GiB) on 32-bit hosts, halved until allocation succeeds. `--heap` has the short form `-H` and takes `K`/`M`/`G` suffixes (`cli/src/common.rs`, `ivm/src/runtime/heap.rs`).
- [effects](effects.md#extrinsics-are-the-effect-system) describes the extrinsic set through the (pre-Hedera) docs list of stdio primitives only. The current host also registers **file IO** (`root:io:file:{open,create,close,read_byte,read_char,write_byte,write_char}`), CLI args, I/O errors, `F64` and extrinsic lists. `File` is a linear opaque type (`pub type File;`) that must be closed. The set is still fixed by the host and cannot be extended by programs.
- [type-system](type-system.md#references) says "Passing by value forks". That holds only when the variable is used again afterwards. A last use is a move with no fork (`features/local.rs`, `finish_local`).

## Sources

- Vine docs, read in full from the Typst sources (same text as https://vine.dev/docs/): [fork-drop](https://vine.dev/docs/features/traits/fork-drop) (flexibility, closures), [values-spaces-places](https://vine.dev/docs/features/values-spaces-places) (coercions, the commented reference sketch), [references](https://vine.dev/docs/features/references), [inverse](https://vine.dev/docs/features/inverse), [io](https://vine.dev/docs/features/io), [variables](https://vine.dev/docs/features/variables), [standard types](https://vine.dev/docs/features/types/standard) (complexities), [composite](https://vine.dev/docs/features/types/composite), [methods](https://vine.dev/docs/features/methods), [patterns](https://vine.dev/docs/features/patterns), [traits/standard](https://vine.dev/docs/features/traits/standard), [usual](https://vine.dev/docs/features/usual), [root](https://vine.dev/docs/features/root), [hello-world](https://vine.dev/docs/starting/hello-world) (stats), [cli](https://vine.dev/docs/tooling/cli) (heap flag, breadth-first), [debug](https://vine.dev/docs/tooling/debug), [architecture](https://vine.dev/docs/compiler/architecture), [sfg](https://vine.dev/docs/compiler/sfg), [ivy-ivm](https://vine.dev/docs/ivy-ivm/), [interaction-system](https://vine.dev/docs/ivy-ivm/interaction-system), [ivm](https://vine.dev/docs/ivy-ivm/ivm), [extrinsics](https://vine.dev/docs/ivy-ivm/extrinsics), [statistics](https://vine.dev/docs/ivy-ivm/statistics) (Allocated = Freed, vicious circles, performance figures).
- Repository https://github.com/VineLang/vine at `cf0c325` (latest commit, 2026-08-24; checked 2026-12-20):
  - IVM: `ivm/src/runtime/{heap,allocator,addr,word,wire,port,interact,graft,parallel,flags,stats,ext}.rs` (layout, freeing, OOM, parallel allocators, flags, the speedup formula) and `ivm/src/host/{runner.rs,ext/common.rs}` (vicious and no-IO checks, extrinsic registry, `File`, boxed `F64`/`u64`).
  - Compiler: `vine/src/features/{coerce,local,fn_,impl_}.rs`, `vine/src/components/{analyzer,finder,emitter,specializer}.rs`, `vine/src/backend.rs`, `vine/src/compiler.rs`, `vine/src/structures/diag.rs` (fork/drop insertion, flex search, closures, `become`, targets, diagnostics).
  - Standard library: `root/util.vi`, `root/ops/flex.vi`, `root/ops/ops.vi`, `root/data/{List,Array,Set,Map}.vi`, `root/logical/{Nullable,Option}.vi`, `root/IO/{IO,File}.vi`, `root/numeric/{N64.vi,F64/F64.vi}`, `root/Ext.vi`, `root/debug/debug.vi`.
  - Tests: `tests/fail/{inflexible,unsafe_,bad_try}.vi` with their `.error` snapshots; `tests/programs/{file,sort,iterator_party,nothing_lasts_forever,invalid_extrinsics,cyclist,become}.vi`; stats snapshots for `examples/{fib,sub_min,mandelbrot,stream_primes,hello_world}` and `programs/{par,lambda,file,become}`; `vine/examples/sub_min.vi`.
  - `gh api repos/VineLang/vine` (commit list, star count, push date).
- Third party, not primary: https://github.com/sigilante/vine-aviary (the IVM's strictness, tested at `cf0c325`); https://dev.to/jamilxt/interaction-nets-explained-the-programming-model-behind-the-frostbite-cpu-4k68 (Nov 2026; second-hand reports of the Frostbite CPU and Tendrils; the article's author states they did not run Vine).
- Sibling pages: [overview](overview.md), [runtime](runtime.md), [type-system](type-system.md), [effects](effects.md), [tooling](tooling.md), [metaprogramming](metaprogramming.md).

**Unverified on this page:** the closure-copy ordering (§7, Rosetta 2); the reference-outliving-its-scope sketch (§5); the vicious-circle sketch (§8); that `.try` with an open `File` fails with `cannot drop File` (Rosetta 4); that a `File` box leaks when erased through `unsafe` (§9); that per-worker heap partitioning makes one worker hit OOM early (§11). No sketch was compiled.
