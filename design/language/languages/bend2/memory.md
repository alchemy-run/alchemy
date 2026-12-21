# Bend 2: memory model

Bend 2 has no garbage collector. Values are **affine**: each live variable is used at most once, so the place that consumes a value is its one owner. A `match` reads a node's fields and frees the node on the spot. Copying is allowed only at kind `Data`, and only where the programmer writes `+`. At those sites the compiler counts references. A whole-program **share inference** decides which types need counts at all, and a **borrow inference** lends arguments a callee only reads. The predecessor runtimes (HVM1–HVM4) also had no GC, but they reached it by a different route: interaction nets with lazy, incremental cloning. Back to [overview](overview.md); the runtime pipeline is on [runtime](runtime.md#bendrt-the-runtime).

| | |
| --- | --- |
| Mechanism | Affine ownership in the type system; frees compiled into each `match`; reference counts only for `Data` types that the compiler finds shared |
| Decided when | Copyability: compile time (kinds and quantities). Which types are counted, which arguments are borrowed: compile time (whole-program analysis). Counts: run time |
| GC? | None on native targets. The JS target runs on the host's GC |
| RC? | Yes, but only for "hot" `Data` types. The count lives in a separate one-word *redirect* cell, never on the node. Atomic on the host |
| Programmer writes | `+x` (reusable, `Data` only), `-x` (erased), plain `x` (affine, the default), `~f` (template), `@unsafe` (opt out) |
| Can go wrong at run time | Out of memory (fatal fail-stop), a share count past 2^24−1 (fail-stop on C), an unbalanced array (fail-stop), stack overflow, leaked handles (affine values may be dropped), races through `@unsafe` `Array.fork` |

Sources for every claim are at the bottom. Snippets are **(real)** when copied or lightly abridged from a cited file, **(sketch)** when I wrote them; sketches were not compiled.

---

## 1. The model in one example

The BendRT paper's running example builds a tree and sums it. The tree is used once, so nothing is counted: `build` allocates nodes and `sum` frees them as it matches. **(real, BendRT §2)**

```python
import Base

type Tree is Type:                 # Type = affine; values used at most once
  Leaf{x: U32}
  Node{l: Tree, r: Tree}

def build(+d: Nat, +i: U32) -> Tree:   # +d, +i: Data, may be used many times
  match d:
    case 0n:
      Leaf{i}                      # one word-sized field: packed in the term word, no heap
    case 1n+p:
      l r = build(p, (i * 2 : U32)) build(p, (i * 2 + 1 : U32))   # parallel let
      Node{l, r}                   # 2-word node from this lane's free list

def sum(t: Tree) -> U32:
  match t:                         # sum owns t: reads both fields, frees the node
    case Leaf{x}:
      x
    case Node{l, r}:
      a b = sum(l) sum(r)          # l and r move into the two child tasks
      (a + b : U32)

def main() -> IO(Unit):
  t = build(20n, 0)                # t lives in the heap shared by CPU and GPU
  IO.print(U32.show(sum!(t)))      # sum! runs on the GPU; the GPU frees the tree
```

What the compiler emits for the `Node` arm. **(real, BendRT §3.2, abridged)**

```c
WL_CASE(FID_SUM) {
  Term t = r0;
  if (term_aux(t) == CID_LEAF) {
    WL_RET(term_loc(t));               // packed: no node
  } else {
    u64 nd = term_loc(t);
    Term l = e.mem[nd + 0];
    Term r = e.mem[nd + 1];
    heap_free(e, cls_fit(2), nd);      // owned: the match frees the node
    ...                                // fork or run sequentially
  }
}
```

| Value | Lives in | Freed by | When |
| --- | --- | --- | --- |
| `d`, `i` | Registers (unboxed words) | Nothing to free | — |
| `Leaf{i}` | Inside the 64-bit term word | Nothing to free | — |
| `Node{l, r}` | A 2-word heap node | The `match` in `sum` | The instant it is matched |
| The task for `sum(l)` | A heap node `[args, cont, idx]` | The worker that runs it | When it starts |
| `t` if it had been `+t` and used twice | A node plus a 1-word redirect holding a count | The last `drop` | When the count reaches zero |

## 2. Where values live

A **term** is one 64-bit word. Small values are stored inside the word (*packed*); everything else is a pointer into one flat heap. The bit layout, from the runtime source in `comp.ts`. **(real, abridged)**

```c
// bit 63: RFC_BIT (this is a counted pointer to a redirect cell)
// bits 56..62: tag     bits 40..55: aux (constructor or function id)     bits 0..39: loc
#define TAG_PAK 1ull   // packed: a word, a Nat < 2^48, a one-word constructor
#define TAG_CTR 2ull   // constructor node
#define TAG_CLO 3ull   // closure node
#define TAG_BUF 4ull   // flat block of packed u32 cells (an Array of words)
#define TAG_TSK 5ull   // task
#define TAG_ARR 6ull   // flat block of terms (an Array of boxed values)
#define LOC_MASK  ((1ull << 40) - 1)
#define RFC_BIT   (1ull << 63)
#define RFC_CNT   ((1u << 24) - 1)
#define NAT_IMM   ((1ull << 48) - 1)
```

Every executor shares one array of words, the **corpus**: a header, the task rings, the per-lane value stacks, then the heap. "The host maps 8 GB and doubles it in place as the heap fills, up to 8 TB" (BendRT §4.1). There is no C call stack for Bend code; recursion depth is bounded by the value stack ("a guarded 2 GB mapping per host worker, a fixed window per device lane").

| Question | Answer |
| --- | --- |
| Stack vs heap | Locals and parameters live in a bank of registers `r0..rn` and a per-lane value stack. Nodes, closures, tasks and arrays live in the heap |
| Boxed vs unboxed | `U32`, `F32`, `Nat` below 2^48, and constructors with at most one word-sized field are unboxed. Records of scalars "ride in registers through every call and fork" (SHADERS guide) |
| Layout control | None in the language. The compiler picks a layout per constructor; arity is capped at 247 words |
| Value types | All values are immutable; there are no references in the language. `Array<T>` is the only thing updated in place |
| Arenas / regions | None in the language |

**Size classes.** Every allocation is rounded up to a power of two: class `c` holds `2^c` words. Class 0 (one word) is used for redirect cells. **(real, `comp.ts`)**

```c
INLINE u32 cls_fit(u32 words) {
  return words > 1 ? 32 - clz(words - 1) : 0;     // ceil(log2(words))
}
```

**Free lists.** Each lane (one CPU thread or one GPU lane) has its own free chain per class. An allocation pops the head of its own list; a free pushes onto it. Neither touches another thread. **(real, `comp.ts`, abridged)**

```c
INLINE u64 heap_alloc(Env e, u32 cls) {
  u64 h = ALC_AT(e, cls);                // this lane's free chain for the class
  if (h) {
    ALC_AT(e, cls)   = e.mem[h];         // pop: the free node's first word links the next
    ALC_LEN(e, cls) -= 1ull << cls;
    return h;
  }
  return heap_alloc_miss(e, cls);        // cold chain, shared bank, or fresh pages
}

INLINE void heap_free(Env e, u32 cls, u64 loc) {
  e.mem[loc]       = ALC_AT(e, cls);     // push: "a free is two stores"
  ALC_AT(e, cls)   = loc;
  ALC_LEN(e, cls) += 1ull << cls;
  if (!DEVICE && ALC_LEN(e, cls) >= KEEP_WORDS) {
    heap_hand(e, cls);                   // too much free memory on this lane: hand a chain to the bank
  }
}
```

A miss takes a "cold" chain, then a chain from the shared **bank** (a stack of free chains per class), then fresh pages claimed from one global bump counter (pages are 128 words; a lane claims a quantum of them at once). The bank is guarded by a spinlock on the host; on the device `LOCK` is a no-op and passes are compacted between dispatches (source comment: "a device pass pops below rd and pushes above top, compacted after it").

## 3. Who frees, and when

Three operations cover every case where generated code cannot simply move a value. In BendRT's words (§4.2): **take** consumes a value at a match; **keep** gives a value a second owner; **drop** releases an owner.

| Operation | Emitted where | Cost when the type is not hot | Cost when the type is hot |
| --- | --- | --- | --- |
| Move | Every last use of a binder | Copy one word | Copy one word |
| Take (`match`) | Every match on an owned value | Read fields, two stores to free | Count 1: collapse the redirect and own the node. Count > 1: copy fields out, bump each field's count, drop the pointer |
| Keep | A binder's second and later uses (`term_keep`) | Not emitted (a non-hot type cannot be used twice) | First keep allocates a one-word redirect; later ones are an atomic add |
| Drop | A binder that is never used again (`term_sink`) | Iterative walk freeing every node | Decrement; the last owner walks and frees |
| Borrow | A callee that only reads an argument | `term_peek`: read in place, no count | Same: no count |

The redirect cell is how counting works without a header on every node. **(real, `comp.ts`)**

```c
OUTLINE Term rfc_wrap(Env e, Term t, u32 cnt) {
  if (term_tag(t) == TAG_CLO || term_tag(t) == TAG_TSK) {
    err_post(e.mem, ERR_RFCS);                    // closures and tasks are never counted
    return t;
  }
  u64 r = heap_alloc(e, 0);                       // one word
  e.mem[r] = (term_loc(t) << 24) | cnt;           // target address over a 24-bit count
  return (t & ~LOC_MASK) | RFC_BIT | r;           // the term now points at the redirect
}

INLINE void rfc_bump(Env e, u64 r, u32 k) {
  u32 c = a32_add(a32_at(e.mem, r), k);           // atomic add on the low 32 bits
  if ((c & RFC_CNT) >= RFC_CNT - k) {
    err_post(e.mem, ERR_CNTS);                    // "a value has more than 2^24-1 live copies"
  }
}
```

**Drop is the only collector.** `term_drop` is an iterative walk that threads its worklist through the nodes it is freeing, so it allocates nothing and needs no stack (BendRT: "it allocates nothing and runs from any code on either processor. There is no tracing, no epoch and no deep copy anywhere").

**Share inference** (the term is BendRT's). A constructor type is **hot** when "some binder of it is used more than once, when a hot type's live field reaches it, or when it is boxed in an array". Only hot types carry counts. The catch, documented since 2.0.39: a hot type pays on **every** node, shared or not, because "each stored field is sealed with a count at build time" (BendRT §4.2). The SHADERS guide says it bluntly: "An owned use of a value that is used later shares it: a count on the value and, since sealing is per type, on every node of that type, silently."

**Borrow inference.** "Each live argument of a datatype starts borrowed and flips to owned on any escape, to a fixpoint" (BendRT §3.1). From the SHADERS guide: "The compiler decides borrows; `+` does not. The checker needs `+` for a second use. The compiler borrows a boxed parameter (not an `Array`) that the def only matches or passes to a borrower: every read is `term_peek`, no count. It owns one that the def returns, stores in a constructor, or passes to an owner." The fixpoint loop over the whole program is in `c_units`. **(real, `comp.ts`)**

```ts
do {
  was = FL.facts.size;
  FL.units.forEach(unit_emit);
  const lent = graph_close(new Set(us.flatMap((u) => [...u.lent])), ...);
  for (const [k] of done_defs()) {
    brw_of(k).forEach((b, i) => b && !lent.has(arg_key(k, i))
      && fact_add("own", arg_key(k, i)));       // a borrowed slot that escapes flips to owned
  }
} while (was !== FL.facts.size);
```

A test that pins the subtle case where only some types are hot. **(real, `tests/rfc/cold_in_hot.bend`, header comment)**

```python
# keep shares a List<U32>, so Con is hot: every Con build seals its head and every
# Con match takes its fields through ctr_take. pairs builds a List<Duo> that nobody
# shares, so Duo alone would stay cold and open raw, yet its node arrives behind
# the count-1 cell the hot Con put in front of it. ... With that fixpoint gone ...
# the raw open read the cell as the node and both C lanes died "bend: error 8"
```

This shows the analysis is whole-program and fragile: a missed fact silently corrupts memory instead of failing to compile. Several CHANGELOG entries fix such bugs.

## 4. Static vs runtime: what is checked when

| Property | When | By what |
| --- | --- | --- |
| A live variable used at most once | Compile time | Usage counting in `bend.ts` (`uses_close`) |
| Copy only at `Data` (no copying functions, arrays, handles) | Compile time | Kind check: `+x : A` needs `A : Kind(&2)` |
| No use after move | Compile time | Same affinity check |
| No double free | Compile time, given a correct compiler | Each value has one owner; the C runtime is unverified |
| Freeing at the right time | Compile time | The compiler places take/keep/drop |
| Which types carry counts | Compile time | Share inference (whole program) |
| Borrow vs own per argument | Compile time | Borrow inference (whole program) |
| Count reaches zero | Run time | Atomic decrement in `term_drop` |
| Count overflow (> 2^24−1) | Run time (C only) | `rfc_bump` fail-stop. JS keeps no count |
| Array index in range | Run time | Indexes wrap (masked by size). `@unsafe Array.get_unchecked` skips the mask |
| Array tree balanced | Run time | Fail-stop on an unbalanced `ANode` (WONTFIX #808) |
| Out of memory | Run time | Fail-stop; never a recoverable error (WONTFIX #792) |
| Handles closed | Not at all | Affine, not linear: dropping a `File` is allowed |
| Data races | Compile time for safe code; not at all under `@unsafe` `Array.fork` | Affinity; atomics by hand |
| Termination | Compile time | Descent check; `@unsafe` opts out |

## 5. Aliasing, sharing and mutation

There are no references, pointers or borrows in the language. Sharing only happens through `+` on a `Data` value, and is invisible: the program cannot tell a shared value from a copy, because nothing is mutable except arrays, and arrays are never `Data`.

**In-place update of immutable values** exists only for `Array<T>`. An array has kind `Type`, so it has one owner, so a write can overwrite the slot. A read returns the array beside the element, because returning only the element would consume the array. **(real, guide)**

```python
def main() -> Array<U32> & U32:
  a = [0 : U32*8n] # new array with 8 copies of 0
  a[5] <- 42       # performs an in-place rewrite
  a[5]             # reads index 5
```

"A write followed by another statement re-binds its array: `a[5] <- 42` on its own line is `a = a[5] <- 42`." In the source theory, `Array<T>` is a perfect binary tree (`ALeaf`/`ANode`); the backends store it as one flat block (packed 32-bit cells for words, one term per cell otherwise). Get, set and swap compile to an indexed load or store. Matching the tree is the expensive path: "A match on the tree copies each half into its own block, and a node copies both back: a walk to the leaves copies O(n log n) words" (BendRT §4.3).

Copying an array is explicit and needs `Data` elements. **(real, `base.bend`)**

```python
def Array.clone(-T: Data, a: Array<T>) -> Array<T> & Array<T>:
  match a:
    case ALeaf{+x}:
      (ALeaf{x}, ALeaf{x})
    case ANode{xs, ys}:
      Array.clone.node(T, Array.clone(T, xs), Array.clone(T, ys))
```

**Cheap reads of shared data** come from borrow inference, not from the programmer. The SHADERS guide gives measured costs of getting it wrong: reading a scene "through counts" doubled a frame from 8.0 to 16.5 ms; "a def that returns its argument shares it: `Bool.pick(Cloth, c, a, b)` on a tree gave 14 keeps and a hot type". The advice is to check the emitted C: "`term_peek` is a borrow; `term_keep`, `ctr_take` and `rfc_seal` are counts."

## 6. Linearity, affinity, uniqueness in the types

**Affine** means "used at most once"; **linear** means "used exactly once". Bend 2 is affine: a value may be dropped. Every binder has a **quantity** (a number saying how many times it may be used), and every type has a **kind** that caps the quantity. **(real, guide)**

```python
# -A: erased (gone at runtime)
#  n: affine (used at most once)
# +x: reusable (requires A to be Data)
def replicate(-A: Data, n: Nat, +x: A) -> List<A>:
  match n:
    case 0n:
      Nil{}
    case 1n+p:
      x <> replicate(A, p, x)
```

| Quantity | Spelling | Meaning | Allowed at |
| --- | --- | --- | --- |
| `&0` | `-x` | Erased: types and proofs only, deleted by the compiler | Any kind |
| `&1` | `x` | Affine: at most one live use. Default | Any kind |
| `&2` | `+x` | Copyable: any number of uses | Only `Data` = `Kind(&2)` |

Kinds are polymorphic over quantities, so a list is exactly as copyable as its elements. **(real, guide)**

```python
def length(a, -A: Kind(a), xs: List<a, A>) -> Nat:
  ...
def main() -> Nat:
  length(&2, U32, [1, 2, 3])        # length(&1, U32 -> U32, fs) works on closures too
```

What makes this different from Idris 2's quantitative types: an affine `Data` value may be **passed to** a `+` parameter, and the callee copies it. The checker's header comment calls this "certify-once" and names the cost. **(real, `bend.ts`)**

```
so a Lone Data value may enter a + binder, let or field, and the
callee copies the value. QTT forbids this: a 1 never becomes an ω
... Bend's default is Lone, so without promotion only
closed data would ever be reusable, and input only by an O(n) walk.
```

The three invariants the checker relies on are stated in the same comment: "no pass duplicates a term ...; a type with runtime ownership (File, Socket, Array) is Type, never Data; a compiler may drop a copy the source spelled, never add one."

What the checker rejects, with real messages. A `+` parameter at a non-`Data` type. **(real, `tests/check/plus_binder_note.bend`)**

```python
def two(+name: String, +res: Result<&1, &1, U32 & String, Unit>) -> Unit:
  Unit{}

#|Error:
#|- expected : Data
#|- observed : Type
#|Note: +res can be used many times, so its type must be Data.
```

A non-`Data` value smuggled into a `Data` type through a constructor-local quantity, the "Leak exploit". **(real, `tests/grade/reject_leak.bend`, abridged)**

```python
type Leak<-R: Type> is Data:
  MkLeak{L, -A: Kind(L), same: {A == R : Type}, value: A}

#|- expected : Data
#|- observed : Kind(L)
#|Location: MkLeak
```

Uniqueness (Clean's "this reference is the only one") is not a separate concept: the `Type` kind gives it for arrays and handles. There is no ownership inference at the type level; only the compiler's share and borrow analyses are inferred.

## 7. Closures

A closure is lifted to a top-level segment `f$c` plus a heap node holding its captures (`term_clo`). It is **affine whatever it captures**: "A closure is affine: it can be called at most once, even when everything it captures is `Data`. Only top-level definitions can be called freely. Partial applications like `U32.add(2)` are closures too" (guide). The runtime enforces the same thing: `rfc_wrap` refuses to count a closure. The reason is the type theory, not the runtime: the classical paradoxes copy a function, and forbidding that is what keeps `Type : Type` consistent ([type-system: BendTT](type-system.md#9-bendtt-type--type-consistent-by-affinity)).

The ordinary `map` is rejected. **(real, BendTT §6)**

```python
def map(f: Nat -> Nat, l: List<Nat>) -> List<Nat>:
  match l:
    case Nil{}:
      Nil{}
    case Con{h, t}:
      Con{f(h), map(f, t)}
# Error:
# - expected : f
# - observed : f (consumed more than once)
# Location: map
```

**The `~f` template workaround.** A `~` parameter receives a *closed* term (no captured locals) and is substituted at compile time, one specialized copy per distinct argument, so `f` is no longer a runtime value and may be called any number of times. Details on [metaprogramming: templates](metaprogramming.md#templates-substitution-of-syntax). **(real, guide)**

```python
def twice(~f: U32 -> U32, x: U32) -> U32:
  f(f(x))

def main() -> U32:
  twice(~(x => (x + 1 : U32)), 40)
```

A template cannot capture a runtime value. The third workaround is to write the loop as its own def with the captured value as a `+` parameter. **(real, BendTT §6)**

```python
def addk(+k: U32, xs: List<U32>) -> List<U32>:
  match xs:
    case Nil{}:
      Nil{}
    case Con{h, t}:
      Con{(h + k : U32), addk(k, t)}
```

| Question | Answer |
| --- | --- |
| What is captured | The live variables the lambda's body mentions, moved into the closure node |
| Where it lives | A heap node of the closure's capture count, freed when the closure is applied |
| Copy | Never: function types are always `Type` |
| Call twice | No (checker error); templates or a named def instead |
| Send to another task | Yes, by move: closures cross parallel lets (`tests/compile/fork_closure_capture.bend`) |
| Escape hatch | Inside an `@unsafe` def's types, "a + domain forms at any kind, so a function may sit under a + binder" (`tests/check/unsafe_many.bend`) |

## 8. Cyclic and shared data

Cycles cannot be built. There is no mutable reference, no laziness to tie a knot, and no way to point back at a node from its child. All runtime data is a tree (or, for shared `Data`, a DAG through counted redirects, which cannot form a cycle because a value cannot reference a node built after it). So there are no reference-count cycle leaks.

Parent pointers, doubly linked lists and graphs have to be encoded as indices. The idiomatic structure is an `Array` of records indexed by `U32`, which is an arena: one owner, in-place updates, freed as one block. Base's `Map` is a string-keyed trie of `Data` values. See Rosetta task 3.

Shared immutable data is a `+` value of a `Data` type. Every node of that type is counted from then on, so the advice in the SHADERS guide is to keep large structures owned by one place and lent to readers: "the scene is host-owned, borrowed by the bang, and returned."

## 9. Resources that are not memory

Handles (`File`, `Socket`, `Listener`, `Window`, `Audio`, `Mic`) are declared in Base as constructor-less laws of kind `Type`: unforgeable and affine. **(real, `base.bend`)**

```python
# A handle is opaque, a law with no constructor and no field, so no
# program forges one, and linear (Type), so none copies or reuses one.
law File:
  Type
```

(The comment says "linear", but the checker enforces only affine use: a `File` may be dropped. See *Corrections* below.) Every effect on a handle returns the handle beside the result, **including on failure**, so no error path can lose it. **(real, `base.bend`)**

```python
def File.read(file: File, max: U32) ->
  IO(File & Result<&1, &1, U32 & String, String>):
  import "./effs/file_read.c"
  import "./effs/file_read.js"

def File.close(file: File) -> IO(Unit):
  import "./effs/file_close.c"
  import "./effs/file_close.js"
```

There are no destructors, no `defer`, no scopes, no finalizers. Closing is an ordinary effect that consumes the handle. A dropped handle's descriptor stays open until the process exits; I found no check or warning for it. On the C side, the effects guide states the ownership protocol: "A handle owns its descriptor, on both sides ... only a close effect (`Socket.close`, ...), which consumes the handle, closes it."

`Chan(A)` is the exception: it is a `Data` law, wrapped in a reference count at birth. "Close wakes waiters but preserves buffered values for copied handles; dropping the last handle releases the block and unread values" (effects guide).

On a runtime error there is no unwinding: "Out of memory is fatal everywhere" (WONTFIX #792), and fail-stops print one line and exit. Cleanup of the OS resources is left to the OS.

## 10. Effects, continuations and async

`IO(A)` is a library type: a continuation function over a three-constructor request type ([effects](effects.md#io-via-do-blocks)). A continuation is a closure, so it is affine: **every continuation is one-shot by construction**. Multi-shot resumption cannot be written in live code. There are no algebraic effects or handlers.

The runtime side (BendRT §8): a foreign effect "compiles to one segment that packs its arguments and its continuation into a request". The event loop runs on one thread, evaluates `main` to a request, runs the C handler, applies the continuation, and repeats. "Effects never run inside an evaluator, and the machine performs no IO." So effects and parallel evaluation never share memory at the same time.

Concurrency between computations is `IO.fork`, which starts a computation and returns a `Chan`. There is no cancellation: "IO.within bounds the wait; the losing effect still runs to its end" (WONTFIX #1034), so memory held by a losing action is held until it finishes.

## 11. Concurrency

Two levels, with different memory stories.

**Parallel lets (pure fork/join).** `a b = f(x) g(y)` forks. Each child task is a heap node that **owns** its arguments, so "a fork moves memory and never shares it, and the only cross-thread protocol is delivering an answer into a join" (BendRT §1). A join has one slot per child; delivery writes the slot and decrements a remaining-count with release ordering; the lane that takes it to zero runs the join. Data-race freedom follows from affinity: two tasks cannot both own a value.

Memory is split between workers by lane: each lane allocates from its own free lists and claims fresh pages from a global counter. A node allocated on one lane and freed on another goes onto the freeing lane's list; surplus chains go to the shared bank. So memory migrates between lanes through frees, not through stealing tasks.

Sharing across tasks is a `+` value used in both branches. The fork siblings each take a counted handle, and the counts are atomic. **(real, `tests/rfc/share_forked.bend`, abridged)**

```python
# two forked walks consume ONE shared tree across threads: the fork
# siblings each take a counted handle, their matches unshare layer by
# layer, and the last consumer frees.
law two:
  for +t: Tree
  U32

def two(t):
  a b = sum(t) sum(t)
  U32.add(a, b)
```

The ordering protocol for a counted value. **(real, BendRT §4.2)** "Every decrement is a release and whoever sees zero acquires first, so a field read never races a free."

**IO computations.** `IO.fork` computations interleave on one event loop "as in Node.js", and communicate through ref-counted `Chan` values.

**Shared mutable arrays** need `@unsafe`. `Array.fork` gives two handles to one array in O(1), and racing writes must go through the atomics. **(real, `base.bend`)**

```python
# A fork is two handles to one array in O(1). Both read and write the
# same cells, so racing writes go through the atomics; a match on a
# handle copies its part, as a clone does.

@unsafe
def Array.fork(-T: Type, +a: Array<T>) -> Array<T> & Array<T>:
  (a, a)

law Array.atomic.add:
  for  a: Array<U32>
  for +i: U32
  for +v: U32
  Array<U32> & U32
```

## 12. Escape hatches

| Hatch | What it allows | What it costs |
| --- | --- | --- |
| `@unsafe def` / `def f?` | Free recursion, calls to later defs, `+` binders at any kind (so a function can be copied) | `bend` runs it; any check prints `SOME PROOFS FAIL` and names every def that depends on it |
| `Array.fork` / `Array.join` (`@unsafe`) | Two owners of one array | Races are your problem; use `Array.atomic.*` |
| `Array.get_unchecked` (`@unsafe`) | Skip the index mask | Out-of-range reads are undefined |
| Foreign effects (`import "./x.c"` + `"./x.js"`) | Arbitrary C or JS against the runtime's internals (`Term`, `io_hand`, `heap_alloc`) | No ABI promise ("a release may rename any of them"); proofs depending on foreign code fail the gate |
| Custom allocators, arenas, raw pointers | None | — |

There is no FFI beyond effects, and an effect can only run on the event loop, never inside pure or GPU code.

## 13. What can still go wrong

| Failure | Possible? | Why / ruled out by |
| --- | --- | --- |
| Use after free / use after move | Ruled out in safe code | Affinity check; relies on an unverified compiler (BendRT: "the C runtime is unverified") |
| Double free | Ruled out in safe code, same caveat | One owner per value. Bugs have happened: the CHANGELOG records a library name collision making "C ... take the wrong arm or free into the wrong size class" (2.0.35) |
| Memory corruption from a wrong share-inference fact | Has happened | `tests/rfc/cold_in_hot.bend` and `share_kind.bend` pin two such bugs |
| Leaks of memory | Ruled out for cycles (no cycles). Possible through compiler bugs: "rebuilding a list in C no longer leaks 16 bytes", "a loop over a list no longer keeps the old list's cells (81.6 MB to 1.6 MB)" (CHANGELOG) | |
| Leaks of handles | Possible | Affine, not linear |
| Out of memory | Possible, fatal | WONTFIX #792. On Metal the heap span is fixed before the first dispatch (2 GB default) |
| Count overflow | Possible on C past 2^24−1 copies | WONTFIX #1267; e.g. `Array.new(T, d, x)` with computed `x` stops at depth 24 |
| Stack overflow | Possible | Value stack bounded (2 GB per host worker, a fixed window per GPU lane); JS overflows the host stack on deep non-tail recursion (WONTFIX #798) |
| GC pauses | None on C; host GC on JS | |
| Long drops | Possible | Dropping a big structure walks it on one lane: "a whole image sunk on one lane, 19.8" ms vs 1.6 ms when dropped by a forked walk (SHADERS guide) |
| Fragmentation | Possible | Power-of-two classes waste up to half of each block; freed memory stays in per-class lists (my reading of the source; no measurement found) |
| Data races | Ruled out in safe code; possible under `@unsafe Array.fork` | |

## 14. Proofs and erasure

The prover knows about **affinity**, not about memory. Every term is split into *live* code (checked for affinity and termination) and *dead* code (types, `-` arguments, proofs), which may use anything any number of times and is deleted by the compiler. **(real, BendTT §2.3)**

```python
law twice:                      # a law is dead: f is used four times
  for f: Nat -> Nat
  for x: Nat
  {f(f(x)) == f(f(x)) : Nat}

def twice(f, x):
  {==}
```

Erased fields take no storage: "a -field is absent from storage and dead" (`bend.ts`). An equality proof is `Data` because "evidence is erased". The Lean-checked theorems (consistency, termination of live code, subject reduction) cover the calculus; "the companion paper's theorems stop at the calculus" (BendRT §10). There are no proofs about the heap, counts, borrows or the scheduler, and no way to state a property of memory use in a `law`. The memory-relevant invariant the proofs lean on, "a compiler may drop a copy the source spelled, never add one", is a rule for the compiler's authors, not a checked property.

Affinity also limits proofs: a hypothesis used twice must be `+`, so only `Data` evidence can be reused. Taelin posted about this on 2026-09-19 ("proofs cannot reuse a hypothesis, which makes some proving patterns pervasive in Mathlib unrepresentable in Bend"; only the opening of the post was retrievable).

## 15. Other targets

### GPU (Metal, CUDA)

The same C file is the GPU program: segments become the cases of one switch, and "the binary carries its own source text" which is compiled for the device. CPU and GPU address the same corpus. On Apple's unified memory, Metal "wraps the host mapping in one zero-copy buffer at the same addresses"; CUDA uses managed pages that "fault in on demand". The CPU and GPU never compute at the same time.

What the memory model must guarantee there, read from the runtime source:

| Requirement | How it is met |
| --- | --- |
| No allocation from the OS mid-kernel | The span is fixed before the first dispatch (`--gpu 4GB`); `corpus_grow` on the device just stops (`*e.stop = 1`) |
| No locks | Free lists are per lane; the bank's `LOCK` is a no-op on the device; deliveries are one atomic decrement |
| Coherent stores across threadgroups | `coherent(device)` on MSL 3.2+ ("or M1-class parts lose stores across threadgroups"); `__threadfence()` on CUDA |
| Count reads that may tear | A redirect cell's address bits never change, only its low count bits: "the device's plain load may tear into two halves with the same loc" |
| No abort | "A device cannot abort, so failure is a protocol": the first failing lane CASes an error code into a header word, every long loop polls it, and `heap_free` does nothing once an error is posted |
| No recursion on a C stack | The flat worklist evaluator; each lane has a fixed value-stack window. 2.0.38 let a full Metal lane spill to the heap so "non-tail recursion under `!` no longer faults at 1023 frames"; 2.0.39 removed the spill ("A full lane fails with `ERR_DEEP` again") because it slowed GPU builds 17% |
| Cross-bus traffic on discrete GPUs | Not solved: "a scene built by the host and read by the device faults each page over PCIe, both ways: 17-19 FPS on an RTX 4090 ... for the frame the M4 draws in 8" (SHADERS guide) |

Sharing is expensive on the GPU: "a `+` tree pays an atomic per node per pixel" (SHADERS guide), and "an `Array` has one owner, so it cannot go down a fork tree: build lists."

### JavaScript

"The same rewritten definitions print as plain JavaScript over the host's garbage collector: one function per live definition, constructors as tagged objects; tail calls trampoline, forks run in sequence" (BendRT §9). Consequences:

| C lane | JS lane |
| --- | --- |
| Counts, frees, fail-stop at 2^24−1 copies | No counts: "JS keeps no count and runs on" |
| Arrays are flat blocks | Arrays are JS arrays; an `Array` passed in from JS "is the caller's own array, updated in place, so copy it first if you keep it" (guide) |
| F32 bit-exact | F32 is a JS number; NaN payloads differ, and "the arm JS takes may duplicate an affine value" (WONTFIX #872) |
| Value stack | Host stack: deep non-tail recursion overflows |

## 16. Performance evidence

All numbers are self-reported by HOC on one Apple M4 Max unless stated. BendRT and the guides say they were written by an AI from the author's notes.

| Claim | Source | Trust |
| --- | --- | --- |
| Sequential build 0.8–1.5x the time of a hand-written C twin over 12 benchmarks | BendRT §9, pin 2026-08-31 | Self-reported; the C twins are HOC's |
| 16 threads 8.8–12.1x over one | Same | Same; the suite forks equal halves by design |
| GPU up to 67x on uniform work; loses to 16 threads on n-queens, symbolic regression | Same | Metal only; CUDA "not measured" |
| Reading a scene through counts: frame 8.0 → 16.5 ms | SHADERS guide | One app; "single-run medians vary 0.3-0.5 ms across days" |
| `+` where one use would do: symreg 2.83 → 3.30 s | SHADERS guide | Same |
| Parallel tree-matmul peak memory 68.5 → 14.5 MB after a scheduler change | CHANGELOG 2.0.35 | Self-reported |
| HVM2 single-thread "about 5x slower than GHC", up to 100x on loops and arrays | HVM2 paper §Limitations | Authors' own statement |
| HVM1 single-thread "usually 3x slower than GHC" | HVM1 README FAQ | Same |
| Full Lamping bookkeeping would cost "about 10x" | HVM2 paper; HVM1 README | Estimate, not measured in the paper |
| HVM2 GPU peak 74,000 MIPS on a tree-map; bitonic sort 1,300 → 12,000 MIPS with `!`-flagged sharing | HVM2 paper | RTX 4090; interactions per second, not wall time |

## 17. What it costs the programmer

**Annotation burden.** Every def has a signature; every second use needs `+`; every `+` needs a `Data` type. The compiler then decides counts and borrows by itself, so the performance of a program can change silently when one binder elsewhere becomes shared. The SHADERS guide's remedy is to read the generated C and count `term_keep` calls.

**Error messages** are short and point at the binder. A closure used twice. **(real, `tests/check/let_lambda_twice.bend`)**

```python
def main():
  k0 = {(x => x) : U32 -> U32}
  P12{k0(1), k0(2)}

#|Error:
#|- expected : k0
#|- observed : k0 (consumed more than once)
#|Location: main
#|14>|   k0 = {(x => x) : U32 -> U32}
```

Asking for a copyable function. **(real, BendTT §2.3)**

```python
law dupf:
  for +f: Nat -> Nat
  Nat
# Error:
# - expected : Data
# - observed : Type
```

| Pattern | Status |
| --- | --- |
| `map(f, xs)` with a capturing `f` | Rejected; write a specialized loop with `+k`, or a template if `f` is closed |
| Church numerals, iterating a function | Rejected in live code |
| A higher-order evaluator | Must count down fuel; a closure is applied once |
| Reading an array | Returns the array back; every read threads it |
| Arrays of non-`Data` elements | `Array.swap` instead of `Array.get` |
| Sharing an array between tasks | Only via `@unsafe Array.fork` |
| Parent pointers, graphs, caches | Index into an `Array` arena by hand |
| Proofs that reuse a non-`Data` hypothesis | Not expressible |
| Holding a handle in a data structure | Possible (a `Type` field), but then the structure is affine too |

## 18. Rosetta: six small tasks

### 1. In-place map

`Array.map` in Base allocates a fresh output array (`Array.new`) and fills it, so it is not in place. Doubling in place is a loop over `Array.get` and `Array.set` on the same array. **(sketch, against Base's signatures)**

```python
def dbl.go(n: Nat, +i: U32, a: Array<U32>) -> Array<U32>:
  match n:
    case 0n:
      a
    case 1n+p:
      (b, +x) = Array.get(U32, a, i)          # read hands the array back
      c = Array.set(U32, b, i, (x * 2 : U32))  # overwrite the slot
      dbl.go(p, U32.inc(i), c)

def dbl(a: Array<U32>, n: Nat) -> Array<U32>:
  dbl.go(n, 0, a)
```

Memory: one block for the whole array; each step is an indexed load and store. No allocation, no count (`Array` is never shared). On a `List`, `map` matches a cell (freeing it to the lane's free list) and builds a new cell of the same class, which the LIFO free list will usually hand straight back; I did not find this documented as a guaranteed reuse.

### 2. Call a closure twice

Rejected. **(real, BendTT §6)**

```python
def two(-A: Type, f: A -> A, x: A) -> A:
  f(f(x))
# Error:
# - expected : f
# - observed : f (consumed more than once)
```

With a closed function it works as a template (the `twice` example in §7). With a captured heap value it must be restructured as a def taking the value as `+`. **(sketch)**

```python
def add_all_twice(+k: List<&2, U32>, x: U32) -> U32:
  add_all(k, add_all(k, x))       # add_all(+k: List<&2, U32>, x: U32) -> U32, defined above
```

Memory: `List<&2, U32>` becomes hot; `k`'s cells are counted; if `add_all` only reads `k`, borrow inference lends it and no count traffic happens at these calls.

### 3. Tree with parent pointers

Not expressible as pointers. An arena of parent indices is the substitute. **(sketch)**

```python
type Node is Data:
  N{parent: U32, value: U32}

def tree() -> Array<Node>:
  a = Array.new(Node, 2n, N{0, 0})          # 4 slots; slot 0 is the root
  b = Array.set(Node, a, 1, N{0, 10})       # child of 0
  c = Array.set(Node, b, 2, N{0, 20})       # child of 0
  Array.set(Node, c, 3, N{1, 30})           # child of 1
```

Memory: one flat block (`Node` is boxed, so one term per cell). Freeing is dropping the array, which frees the block and each cell's node. Because every `Array.new` cell is a copy of `N{0, 0}`, `Node` is likely hot (boxed in an array), so cells carry counts; I did not verify this in emitted C.

### 4. Open a file, use it, guarantee close

No guarantee is available; the type system only stops a second use. What Base does guarantee is that failure cannot lose the handle. **(real, `tests/io/fail_keeps_handle.bend`, abridged)**

```python
def read_fail(m):
  (f, r) = m                          # the handle comes back beside the Result
  match r:
    case Done{data}:
      do IO<File>:
        p : Unit <- IO.print("read-succeeded")
        return f
    case Fail{error}:
      (code, message) = error
      do IO<File>:
        p : Unit <- IO.print(message)
        return f

def main():
  do IO<U32>:
    +salt : U32 <- IO.try(U32, IO.random_u32())
    f  : File <- IO.try(File, File.open(tmp(salt), "w"))
    m  : File & Result<&1, &1, (U32 & String), String> <- File.read(f, 8)
    f2 : File <- read_fail(m)
    ...
    x  : Unit <- File.close(f3)
```

If a step calls `IO.die` or `IO.try` fails, the program exits and the OS closes the descriptor. Forgetting `File.close` compiles.

### 5. Share a large immutable value between two concurrent tasks

A `+` binder used in both arms of a parallel let. **(real, `tests/rfc/share_forked.bend`)**

```python
law two:
  for +t: Tree
  U32

def two(t):
  a b = sum(t) sum(t)
  U32.add(a, b)
```

Memory: no copy. `Tree` becomes hot, so every `Tree` node carries a count in a redirect cell; each task takes a counted handle; each match on a node with count > 1 copies the fields out and bumps their counts; the last consumer frees. Counts are atomic on the host. Across `IO.fork` computations, the sharing vehicle is a `Chan` or capturing a `Data` value in the forked action.

### 6. Use after move

Rejected at compile time. **(real, `tests/check/negative_data_reuse.bend`)**

```python
def omega(t):
  match t:
    case Ln{f}:
      f(Ln{f})          # f applied and also stored

#|Error:
#|- expected : f
#|- observed : f (consumed more than once)
#|Location: omega
```

For a `Data` value, a second use is accepted only with `+`, and then it is a copy, not a use after move.

---

## 19. Takeaways as options

| Option | What it buys | What it costs |
| --- | --- | --- |
| Affine-by-default with copy allowed only at a "plain data" kind | No GC; no RC on most values; frees compiled into pattern matches; data-race freedom for fork/join | Closures become one-shot; `map` with a capturing function is rejected; Church encodings unusable |
| Kinds that carry copyability, polymorphic over the quantity (`List<a, A: Kind(a)>`) | One generic definition serves copyable and affine elements | A quantity parameter on every generic type |
| "Certify-once": an affine `Data` value may flow into a `+` parameter and be copied there | Avoids QTT's need to mark callers' values reusable | A narrower subject-reduction theorem (only for by-value reduction), per the checker's own comment |
| Counts in a separate redirect word, minted at the second use | No header on nodes; unshared values pay nothing | A hot type pays on every node, shared or not; 24-bit count cap |
| Whole-program share inference | Counts only for types that need them | Separate compilation is harder; a missed fact corrupts memory silently (two pinned regressions) |
| Whole-program borrow inference | Read-only walks of shared data with no count traffic | Performance depends on distant code; programmers inspect emitted C |
| Templates (`~f`) for closed higher-order arguments | Reusable functions in an affine world, zero runtime cost | Closed arguments only; code size grows per instance |
| Arrays as the one in-place mutable structure, owned by one variable | Pure semantics with O(1) writes | Reads thread the array back; no sharing across tasks without `@unsafe` |
| Handles as affine abstract types, returned beside every result | No use after close; no handle lost on an error path | Affine, not linear: forgetting to close compiles |
| Per-lane free lists plus a shared bank | No cross-thread traffic on allocate/free | Memory drifts between lanes; power-of-two waste |
| Tasks own their arguments; no work stealing | One scheduler for CPU and GPU, no locks on the task path | Unequal forks lose parallelism silently |
| Interaction nets (HVM) instead | Automatic parallelism, optimal sharing under lambdas, GC-free by construction | Per-core cost (HVM2 ~5x behind GHC), label hazards unless bookkeeping (~10x), fixed-width heaps in practice |
| JS target on a host GC | Same source runs in browsers | Count caps and NaN bits differ; one target can duplicate an affine value |

## Appendix: the HVM lineage

Bend 2 inherits its "no GC because affine" stance from HOC's earlier runtimes, which reached it through interaction nets. The comparison of what nets gave and cost is on [runtime](runtime.md#hvms-model-what-nets-gave-and-what-they-cost); this section is the memory side.

### Interaction-combinator memory

An **interaction net** is a graph whose nodes connect through ports; computation rewrites a pair of nodes joined at their main ports (an *active pair* or *redex*) by a local rule. Every wire has exactly two ends, so the graph is linear by construction, and nothing is ever shared by pointer. HVM2's paper: "Since HVM2 is based on Interaction Combinators, which are fully linear, there is no global 'garbage collection' pass required ... data is granularly allocated as needed, and freed as soon as they become unreachable."

Three node roles carry memory management:

| Node | Role | Rule |
| --- | --- | --- |
| **Eraser** (`ERA`, `*`) | Frees whatever it touches | ERASE: an eraser meeting a binary node becomes two erasers on its children; VOID: two nullary nodes annihilate. "The rule performs a granular, parallel garbage collection" (HVM2 paper) |
| **Duplicator** (`DUP`, `! x &L= v`) | Makes one value available in two places | DUP meets a constructor: copy one layer, leave a DUP on each child (COMMUTE) |
| **Superposition** (`SUP`, `&L{a, b}`) | Two values in one place | Dual of DUP; DUP meets SUP of the same label: they annihilate, each side taking one value |

**Lazy, incremental cloning.** A duplicated value is copied one layer at a time, only when both copies are read. **(real, HVM4 `interaction_calculus.md`)**

```
! x &= [1, 2, 3];
(x₀, x₁)
--------------------------------------- DUP-CTR, DUP-NUM
! t &= [2, 3];
(1 <> t₀, 1 <> t₁)
```

Duplicating a lambda makes its bound variable a superposition, so the body is shared and computed once by both copies; this is the source of *optimal sharing* (work never duplicated, even inside lambdas). **(real, same file)**

```
! f &= λx.(x + 1);
(f₀(10), f₁(20))
------------------------------ DUP-LAM
! b &= (&{$x0, $x1} + 1);
((λ$x0.b₀)(10), (λ$x1.b₁)(20))
```

The HVM1 README put the memory claim in Rust's terms: "HVM shares the same initial core as Rust (an affine λ-calculus), has great memory management (no thunks, no garbage-collection)", and "instead of adding loops and references (plus a 'borrow checker'), HVM adds recursion and a *lazy, incremental cloning primitive*."

### The dup-of-dup / label collision hazard

A DUP meeting a SUP **annihilates** if their labels are equal and **commutes** (copies through) if they differ. The rule is right for λ-calculus only when each duplication has its own label, or when full Lamping-style bookkeeping tracks nesting. Without that, two duplications that should be independent can meet with the same label and pair up wrongly. Bend 1's docs: "when two dups interact, they destructively interfere with each other ... it's well defined at the HVM level, but is incorrect at a lambda-calculus level. ... a variable should not duplicate another variable that itself duplicates some variables." **(real, Bend 1 `docs/dups-and-sups.md`)**

```py
def main() -> _:
  # This lambda duplicates `x` and is itself duplicated by the map function.
  # This will result in wrong behavior.
  return List/map([1, 2, 3], lambda x: (+ x x))
```

HVM2 made this worse by having only one `DUP` node type, so every duplication shares the same label. Its paper states the required invariant: "*A higher-order lambda that clones its variable can not be cloned*", and says the fix (bookkeeping nodes) "has the consequence of bringing a constant-time overhead, decreasing performance by about 10x. Because of that, it wasn't included." HVM1's README states that unsupported terms like `λx.(x x) λf.λx.(f (f x))` give deterministic answers in Interaction Calculus semantics, which disagree with λ-calculus.

Bend 2's affine closures remove the hazard from the other side: a closure can never be duplicated at all, which is stronger than HVM2's invariant.

### HVM2's fixed 32-bit node heap

A HVM2 **port** is 32 bits: a 3-bit tag and a 29-bit value. A node is two ports (64 bits). **(real, HVM2 `src/hvm.c`)**

```c
typedef u8  Tag;  // Tag  ::= 3-bit (rounded up to u8)
typedef u32 Val;  // Val  ::= 29-bit (rounded up to u32)
typedef u32 Port; // Port ::= Tag + Val (fits a u32)
typedef u64 Pair; // Pair ::= Port + Port (fits a u64)

#define RLEN (1ul << 24) // max 16m low-priority redexes
#define G_NODE_LEN (1ul << 29) // max 536m nodes
#define G_VARS_LEN (1ul << 29) // max 536m vars
```

Limits that followed, in the paper's words: "a total of about 500 million nodes, or about 4 GB. Modern GPUs come with as much as 256 GB ... Moreover, its 29-bit unboxed numbers only allow for 24-bit machine ints and floats." Bend 1 users hit exactly this ("u24 numbers (yes), 2 GB memory limit", Taelin on HN). Moving to 64-bit ports would need 128-bit nodes, and "modern GPUs don't come with 128-bit atomic operations". Allocation scanned a thread's slice of the buffer for a zero word; running out printed `OOM` with a `FIXME` beside it. Every substitution went through a separate `vars` map with atomic linking, because a wire can connect redexes held by different threads.

### Why per-core cost was high

From the authors' own statements:

| Cause | Source |
| --- | --- |
| Every step is a graph rewrite: allocate nodes, write fresh variables, atomically link 2–4 wires (`interact_comm` allocates 4 nodes and 4 vars) | HVM2 paper §Example Interaction |
| No native constructors in HVM2: "algebraic datatypes have to be λ-encoded, which brings a 2x-5x memory overhead" | HVM2 paper §Limitations |
| No loops or mutable arrays: "can grow to 100x on programs that involve loops and mutable arrays" | Same |
| Ultra-eager evaluation: "if you allocate a big structure, but only read one branch, HVM2 will allocate the entire structure" | Same |
| Cloning is per layer: some functions GHC runs in linear time are quadratic, "a limitation of the underlying theory" | HVM1 README FAQ |
| "the graph overhead prevents us from compiling to maximally efficient assembly" | Taelin, X, 2026-09-17 |

### What HVM3 and HVM4 changed

HVM3 (Haskell front end plus a C runtime) went back to HVM1's **lazy** evaluation of the Interaction Calculus, with 64-bit terms: "**64-bit**: 1-bit sub | 5-bit tag | 18-bit lab | 40-bit val" (HVM3 `HVM.md`), a 2^40-word heap reserved with `mmap`, labels per duplication, native constructors, and variables that point at their binder's slot instead of a separate substitution map ("that location is reused as a subst map entry, and we set the 'sub' bit"). Allocation is a bump pointer with no free list in the C runtime I read. **(real, HVM3 `runtime/heap.c`)**

```c
Loc alloc_node(Loc arity) {
  if (*HVM.size + arity > MAX_HEAP_SIZE) {
    printf("Heap memory limit exceeded\n");
    exit(1);
  }
  u64 old = *HVM.size;
  *HVM.size += arity;
  return old;
}
```

HVM4 (one C file, `src/hvm.c`, last pushed 2026-05-30) keeps 64-bit terms laid out as `TAG (8) | EXT (24) | VAL (32)`, with 24-bit labels, a 2^32-word heap with the same bump allocator ("Out of heap memory"), dynamic labels computed at run time (`DSU`, `DDU`), lazily expanded book references (`ALO`), and a "collapse" mode that turns superpositions back into λ-terms. Neither README claims parallelism today; the C runtimes I read are single-threaded. I found no public HVM5 repository, although Taelin posted about HVM5 on 2026-12-07 and Bend 2 ships `demos/pure_hvm5_mini`, an Interaction Calculus evaluator written in Bend.

### Why Bend 2 moved off HVM

The authors' statements are collected on [runtime: why Bend 2 left HVM](runtime.md#why-bend-2-left-hvm). The two that speak to memory:

> HVM evaluates interaction combinators: optimal sharing and parallelism at every redex. BendRT keeps the goals and drops the mechanism: affinity gives unique ownership directly, so the graph and its duplication machinery become unnecessary. Lost is optimal reduction of shared redexes; gained are native-speed sequential code, flat memory and a cost model a programmer can read. (BendRT §Related Work)

> Bend2 doesn't have interaction nets, because I could not make them as fast as lower-order variants on everyday hardware, and Bend2 is designed to be practical, not idealistic ... It is closer to C than it is to Haskell. (Taelin, X, 2026-09-16)

And on the Rust comparison (2026-09-18, replying to a community note): "'Rust manages memory via compile-time ownership and borrowing rules' — yes. exactly like Bend."

| | HVM2 | HVM3 / HVM4 | Bend 2 (BendRT) |
| --- | --- | --- | --- |
| Word | 32-bit port, 64-bit node | 64-bit term | 64-bit term |
| Address space | 2^29 nodes (~4 GB) | 2^40 (HVM3), 2^32 (HVM4) words | 40-bit loc; corpus up to 8 TB |
| Allocation | Scan a per-thread slice for an empty slot | Bump pointer | Per-lane free lists per power-of-two class |
| Freeing | Eraser interactions | Erasers / overwrite | Compiled free at each match; iterative drop |
| Sharing | DUP nodes, one label | Labelled DUP/SUP, lazy clone | Counted redirect cells, only for hot `Data` types |
| Closure duplication | Allowed, unsound if nested | Allowed, labels | Forbidden by the type system |
| Evaluation | Strict, parallel at every redex | Lazy, sequential runtime | Strict, parallel only at parallel lets |


## Corrections applied to other pages

Applied to the sibling pages on 2026-12-20.

- [type-system.md](type-system.md#what-cannot-be-shared) row "`Nat`, `U32`, ... A reference count on a redirect word, only for 'hot' types the compiler finds shared": correct, but incomplete in a way that matters for cost. Since 2.0.39 the docs say a hot type "counts the fields of every node, shared or not" (CHANGELOG, BendRT §4.2). Also `Nat` below 2^48 and `U32`/`F32` are packed words and never counted.
- [runtime.md](runtime.md#bendrt-the-runtime) says "the task cube needs no locks". True for the task path (BendRT: "no lock on the task path"). The heap's shared bank of free chains and corpus growth do take a spinlock on the host (`LOCK(bank_lock)` in `comp.ts`); on the device it is a no-op.
- `base.bend`'s own comment calls handles "linear (Type)". The checker treats `Type` as affine (at most once); dropping a handle is accepted. [effects.md](effects.md#handles) correctly says "affine".
- [overview.md](overview.md) lists "HVM3/HVM4/HVM5 (still alive)". HVM3 and HVM4 repositories exist (last pushed 2026-01-29 and 2026-05-30); I found no public HVM5 repository under HigherOrderCO, only Taelin's posts and the `pure_hvm5_mini` demo.
- [type-system.md](type-system.md#2-definitions-and-quantities) "Nothing is inferred": true of types and quantities; memory is the exception, since sharing (which types carry counts) and borrowing are inferred by the compiler.

## Sources

Bend 2 repository (`bendlang/bend`, fetched 2026-12-20; README pin 2.0.41):

- BendRT paper source, read in full (memory layout, ownership, arrays, cube, GPU, JS, results, limitations): https://github.com/bendlang/bend/blob/main/bend2/docs/BendRT/main.typ
- BendTT paper source, §2 (quantities, kinds, dead code), §4 (live check), §6 (what affinity costs), related work: https://github.com/bendlang/bend/blob/main/bend2/docs/BendTT/main.typ
- `bend2/comp.ts`: C runtime template (term layout, constants, heap, free lists, bank, redirects, `term_drop`, `ctr_take`, blocks, device macros, `corpus_grow`), `facts_hot`, `bind_pop`, `emit_args`, `emit_clo`, `c_units`, `ERRS`: https://github.com/bendlang/bend/blob/main/bend2/comp.ts
- `bend2/bend.ts`: THEORY header comment, `uses_close`, `term_check` (Lam, Let, Mat cases), `term_infer` (App): https://github.com/bendlang/bend/blob/main/bend2/bend.ts
- `bend2/base.bend`: handle laws, `Chan`, `Array.*` (clone, fork, join, atomics, get, set, map), `File.*`: https://github.com/bendlang/bend/blob/main/bend2/base.bend
- Guide (closures, arrays, quantities, kinds, templates, IO, under the hood): https://github.com/bendlang/bend/blob/main/guide/GUIDE.md
- Shaders guide (ownership, data, cost model, CUDA PCIe numbers): https://github.com/bendlang/bend/blob/main/guide/SHADERS.md
- Effects guide (handle ownership, `Chan` counting): https://github.com/bendlang/bend/blob/main/guide/EFFECTS.md
- WONTFIX (OOM, 2^24 cap, unbalanced arrays, JS affine duplication, no cancellation): https://github.com/bendlang/bend/blob/main/WONTFIX.txt
- CHANGELOG 2.0.30–2.0.41, searched for memory, leak, share, borrow, count, free: https://github.com/bendlang/bend/blob/main/CHANGELOG.md
- `bend2/effs/file_close.c`: https://github.com/bendlang/bend/blob/main/bend2/effs/file_close.c
- Tests, read in full: `tests/check/{lambda_single_use,let_lambda_twice,negative_data_reuse,plus_binder_note,unsafe_many,kind_none_lone_binder,data_contraction,data_call_share,closure_pipeline_cost,capture_soundness,unsafe_field,array_never_copyable,array_not_data,array_get_copy}.bend`, `tests/rfc/{share_forked,share_kind,match_drop,cold_in_hot}.bend`, `tests/cost/shared_tree_walk.bend`, `tests/grade/reject_leak.bend`, `tests/io/{fail_keeps_handle,file_read_after_error}.bend`, `tests/compile/{fork_array_capture,fork_closure_capture}.bend` under https://github.com/bendlang/bend/tree/main/tests

HVM lineage (HigherOrderCO):

- HVM1 README, FAQ section (memory, lazy cloning, quadratic cases, full λ-calculus): https://github.com/HigherOrderCO/HVM1
- HVM2 README and paper source (interactions, memory layout, 32-bit architecture, GC, limitations): https://github.com/HigherOrderCO/HVM2 , https://github.com/HigherOrderCO/HVM2/blob/main/paper/HVM2.typst
- HVM2 `src/hvm.c` (types, buffer sizes, allocator): https://github.com/HigherOrderCO/HVM2/blob/main/src/hvm.c
- HVM3 README, `HVM.md` (memory layout), `src/HVM/Runtime.h`, `src/HVM/runtime/{memory,heap}.c`: https://github.com/HigherOrderCO/HVM3
- HVM4 README, `docs/theory/interaction_calculus.md` (dups, sups, labels), `docs/hvm/memory.md`, `src/hvm.c` (bit layout, heap): https://github.com/HigherOrderCO/HVM4
- Bend 1 `docs/dups-and-sups.md`: https://github.com/HigherOrderCO/Bend1/blob/main/docs/dups-and-sups.md
- Repository list and push dates via the GitHub API (no public HVM5 found)

Statements by Victor Taelin (X, via the X API; long posts are truncated by the API):

- 2026-09-16 launch post: https://x.com/VictorTaelin/status/2100374221671051472
- 2026-09-17 "inets without the overhead": https://x.com/VictorTaelin/status/2100387075648373242
- 2026-09-18 "exactly like Bend" (ownership and borrowing): https://x.com/VictorTaelin/status/2101024678512902608
- 2026-09-19 proofs cannot reuse a hypothesis (opening only): https://x.com/VictorTaelin/status/2101306793930399873
- 2026-07-11 unchecked array indexing (opening only): https://x.com/VictorTaelin/status/2076074783230317014
- 2026-07-02 GPU kernel allocation failure (opening only): https://x.com/VictorTaelin/status/2072778294471143887
- Others as listed on [overview](assessment.md#sources)

Not verified:

- Every **(sketch)** block (Rosetta 1, 2 helper, 3). In particular whether `(b, +x) = Array.get(...)` checks as written, and whether `Node` in Rosetta 3 becomes hot.
- Whether the compiler reuses a just-freed node for a same-class constructor deliberately (the `spares` mechanism suggests deferred frees in tail position); I only read that the free list is LIFO.
- Fragmentation behaviour: no measurement found.
- That HVM3/HVM4 runtimes are single-threaded: based on the C files I read, not on a statement by the authors.
- Full texts of the truncated X posts.
