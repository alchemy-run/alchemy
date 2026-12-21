# Memory concepts

A primer on memory management, as a sibling to the type-theory glossary in [concepts.md](./concepts.md). The 42 `languages/<lang>/memory.md` pages and [perspectives/memory.md](./perspectives/memory.md) assume the vocabulary defined here. Each technique is shown in the language where it is best documented: Go, Java, OCaml, Swift, Koka, Clean, Idris 2, Granule, ATS, Austral, Rust, Cyclone, Hylo, Mojo, Vale, Pony, OxCaml. This page was written before most of these had their own folder; Swift, Koka, Idris 2, ATS, Rust, Hylo, Vale and OxCaml (and Haskell, Move, Agda, Effekt and others cited below) now do, and each section links to the folder that covers its language in depth. Where those folders found this page wrong or incomplete, it has been corrected with a link to the evidence.

Nothing here decides anything. Where a technique touches an open choice, the open question is linked ([open question 21: Linearity](./design.md#open-question-21-linearity), [open question 11: Continuations](./design.md#open-question-11-continuations)).

**How snippets are labelled.** **(real)** means copied or lightly abridged from the cited source. **(sketch)** means written for this page and never compiled. Error messages quoted inside a sketch are the ones the real compiler prints for that situation, with the source cited.

---

## 0. Two running programs

Two tiny programs recur in every section, so the differences between techniques stay visible.

```
P1  bump(xs): take a list, add 1 to every element, return it.
    Question: can the list be updated in place, or must a new one be allocated?

P2  alias(a): hold two references r1, r2 to the same object; write through r1, read through r2.
    Question: is this allowed, rejected, or checked at run time?
```

```ts
// TypeScript, for reference (sketch): GC, sharing is free, nothing is checked
function bump(xs: number[]): number[] { for (let i = 0; i < xs.length; i++) xs[i] += 1; return xs }
function alias(a: { n: number }) { const r1 = a, r2 = a; r1.n = 5; return r2.n }   // 5
```

TypeScript answers "in place, if you write it that way" and "allowed". Every technique below gives a different pair of answers.

---

## 1. The problem

Memory management is deciding **when a piece of memory can be reused**. Reuse too early and a live pointer reads someone else's data. Reuse too late, or never, and the program runs out of memory. C makes the programmer decide, and these are the classic ways that goes wrong. All snippets are **(sketch)**, plain C.

**Use-after-free**: reading memory after it was returned to the allocator.

```c
int *p = malloc(sizeof *p);
*p = 1;
free(p);
printf("%d\n", *p);   // undefined: the allocator may already have handed this memory to someone else
```

**Double free**: returning the same memory twice, which corrupts the allocator's own bookkeeping.

```c
char *s = malloc(16);
free(s);
free(s);              // undefined: often exploitable
```

**Leak**: never returning memory that is no longer reachable.

```c
for (;;) { char *buf = malloc(4096); handle(buf); }   // buf is never freed: memory grows until OOM
```

**Dangling stack pointer**: returning the address of a local variable, whose stack slot is reused by the next call.

```c
int *make(void) { int x = 42; return &x; }   // x's slot dies when make returns
int *p = make(); other_call(); printf("%d\n", *p);   // reads whatever other_call left there
```

**Data race**: two threads touch the same memory at the same time, at least one writes, and nothing orders them.

```c
int counter = 0;
void *work(void *_) { for (int i = 0; i < 1000000; i++) counter++; return 0; }
// two threads running work: the final counter is usually < 2000000, and in C11 the behaviour is undefined
```

**Iterator invalidation**: a pointer into a container survives a mutation that moved the container's storage.

```c
int *v = malloc(4 * sizeof *v); int n = 4;
int *first = &v[0];
v = realloc(v, 1000 * sizeof *v);   // may move the buffer
*first = 7;                          // writes into freed memory
```

Which technique rules out which failure (✓ = ruled out by construction, ~ = partly, ✗ = not):

| Failure | Tracing GC | RC | Linear / affine types | Ownership + borrows (Rust) | Regions | Mutable value semantics | Generational refs |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Use-after-free | ✓ | ✓ | ✓ | ✓ (compile time) | ✓ (compile time) | ✓ | ✓ (trap at run time) |
| Double free | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Leak | ~ (reachable garbage still leaks) | ✗ for cycles | ✓ for linear values, ~ for affine | ✗ (leaks are "safe") | ~ (region lives too long) | ~ | ✗ |
| Dangling stack pointer | ✓ (escape analysis heap-allocates) | ✓ | ✓ | ✓ | ✓ | ✓ (no stored refs) | ✓ (trap) |
| Data race | ✗ (Java/Go: racy but memory-safe) | ✗ | ~ (unique ⇒ no sharing) | ✓ (`Send`/`Sync`) | ~ (Pony, Verona) | ✓ for values | ✗ |
| Iterator invalidation | ✗ (Java throws `ConcurrentModificationException` at run time) | ✗ | ✓ | ✓ | ~ | ✓ | ✓ (trap) |

The rest of this page is about the price of each ✓.

---

## 2. Stack, heap, values, boxes

### 2.1 Stack and heap

The **stack** is a region of memory that grows by one **frame** per function call and shrinks when the call returns: allocation is moving a pointer, and freeing is automatic and free. The **heap** is memory obtained from an allocator (`malloc`) that lives until someone frees it. Everything in §3–§11 is about the heap; the stack manages itself.

```c
void f(void) {
  int a[4];                         // stack: freed when f returns, at zero cost
  int *b = malloc(4 * sizeof *b);   // heap: lives until free(b), or forever
  free(b);
}
```

### 2.2 Value types and reference types

A **value type** is stored inline, wherever its variable or field is: assigning it copies the bits. A **reference type** is stored on the heap, and variables hold a pointer to it: assigning copies the pointer, so two variables can name one object. That second case is P2.

```csharp
// C# (sketch): struct = value type, class = reference type
struct PointS { public int X; }  class PointC { public int X; }
var s1 = new PointS { X = 1 }; var s2 = s1; s2.X = 9;   // s1.X is still 1 (copied)
var c1 = new PointC { X = 1 }; var c2 = c1; c2.X = 9;   // c1.X is now 9 (shared)
```

### 2.3 Boxing

**Boxing** is putting a value on the heap behind a pointer so it can be treated uniformly with references, for example to store it in a generic container. It costs an allocation and an indirection.

```java
// Java (sketch): List<int> is not allowed; each element is a heap-allocated Integer
List<Integer> xs = new ArrayList<>();
xs.add(42);          // allocates an Integer object (small values come from a cache)
```

OCaml and Lean avoid boxing small integers by **tagging**: a word whose lowest bit is 1 is an integer, otherwise it is a pointer. JavaScript engines do the same for small integers ("Smis" in V8).

### 2.4 Escape analysis

**Escape analysis** is a compiler pass that asks "can this object be reached after the function that created it returns?". If not, the object can live on the stack (or be split into registers, "scalar replacement") instead of the heap. Go runs it on every build and reports its decisions:

```go
// Go (sketch); `go build -gcflags=-m` prints the analysis
func sum() int { p := &point{1, 2}; return p.x + p.y }   // p does not escape: stack
func mk() *point { p := point{1, 2}; return &p }          // "moved to heap: p"
```

This is why the C dangling-pointer bug (§1) cannot happen in Go: the compiler silently moves `p` to the GC heap. Java's HotSpot JIT and the V8 JavaScript engine do the same analysis at run time. A language without a GC can "silently move to the heap" only if something else frees it: Swift does this with reference counting, moving an escaping closure's captured `var`s into counted heap boxes ([Swift memory §7](./languages/swift/memory.md#7-closures)). Otherwise it must reject the escape (Rust, Cyclone, OxCaml `local`, C# `Span`) or copy the value out (Hylo).

---

## 3. Tracing garbage collection

A **tracing garbage collector (GC)** periodically finds every object reachable from the **roots** (globals, stack slots, registers) by following pointers, and reuses the memory of everything else. The programmer writes nothing. It is the model JavaScript, Java, Go, OCaml, C# and Scala use.

### 3.1 Mark-sweep

**Mark-sweep** is the basic algorithm: mark everything reachable, then sweep the heap and free what is unmarked.

```
mark(roots):  for r in roots: visit(r)
visit(o):     if o.marked: return; o.marked = true; for p in o.pointers: visit(p)
sweep(heap):  for o in heap: if o.marked: o.marked = false else free(o)
```

(sketch). Cost is proportional to live data (mark) plus heap size (sweep). Objects never move, so the heap can fragment: free memory exists but is scattered in small holes.

### 3.2 Copying collection and bump allocation

A **copying collector** (Cheney, 1970) splits the heap in two halves, copies every live object from the full half into the empty one, and abandons the old half wholesale. Live objects end up packed together, so the free space is one contiguous block, and allocation becomes **bump allocation**: return the current pointer and add the size.

```c
// bump allocation (sketch): this is the whole fast path
void *alloc(size_t n) {
  if (top + n > limit) collect();   // rare
  void *p = top; top += n; return p;
}
```

That is as cheap as a stack push, which is why GC languages often allocate faster than `malloc`, which must search free lists. The cost moved elsewhere: copying needs twice the memory, and objects move, so every pointer to them must be updated.

### 3.3 Generational collection and write barriers

The **generational hypothesis** says most objects die young. A **generational GC** allocates into a small **nursery** (young generation), collects it often and cheaply (few survivors, so little copying), and promotes survivors to an **old generation** collected rarely.

The catch: a young collection must not scan the whole old generation, yet an old object may point to a young one. So every pointer store goes through a **write barrier**, a few instructions the compiler emits on each store that record "this old object now points somewhere young" (often by marking a "card" in a table). The barrier is the price of mutation, not of generations: on the BEAM (Erlang, Elixir) terms are immutable, so an old object can never be made to point at a young one, and its generational collector has no write barrier ([Elixir memory §3](./languages/elixir/memory.md#the-per-process-collector)).

```c
// write barrier for `obj.field = val` (sketch, card marking)
obj->field = val;
card_table[(uintptr_t)obj >> CARD_SHIFT] = DIRTY;   // young GC scans only dirty cards
```

### 3.4 Concurrent collection, read barriers, pauses

A **pause** (stop-the-world) is time when the program is halted so the GC can work. **Incremental** and **concurrent** collectors do most work while the program (the "mutator") runs, which needs barriers to keep the two consistent. A **read barrier** (or load barrier) is code emitted on pointer *loads*; moving concurrent collectors use it to fix up a pointer to an object that has been relocated.

| Collector | Kind | Barriers | Pause claim (source) |
| --- | --- | --- | --- |
| Go (1.26, "Green Tea" default) | Concurrent mark-sweep, **non-moving**, non-generational | Write barrier during marking | Green Tea: "10–40% reduction in garbage collection overhead" in GC-heavy programs ([Go 1.26 notes](https://go.dev/doc/go1.26)) |
| Java ZGC (JDK 24+: generational only) | Concurrent, moving, generational | Load barriers (coloured pointers) + store barriers for old→young | "Sub-millisecond" pauses independent of heap size, 8 MB–16 TB ([dev.java](https://dev.java/learn/jvm/tool/garbage-collection/zgc-overview/)) |
| OCaml 5 | Per-domain minor heaps (copying) + shared major heap (mostly concurrent mark-sweep); minor collections stop the world across all domains | Write barrier | No headline number; design in "Retrofitting Parallelism onto OCaml" (ICFP 2020) ([OxCaml memory §3](./languages/oxcaml/memory.md#the-gc-ocaml-5)) |

ZGC made generational mode the default in JDK 23 ([JEP 474](https://openjdk.org/jeps/474)) and removed the non-generational mode in JDK 24 (JEP 490). A secondary benchmark notes ZGC's hidden cost: "allocation stalls" of tens to hundreds of ms for the allocating thread when the collector falls behind, which pause-time metrics do not show (unverified, secondary).

### 3.5 What a GC needs from the compiler

A **precise** GC must know, at any moment it may run, which stack slots and registers hold pointers. The compiler provides:

- **Stack maps**: for each point in the code where a collection can start, a table of which frame slots are pointers.
- **Safepoints**: the points where a thread may stop for the GC (function calls, loop back-edges); the compiler inserts polls in long loops so a thread cannot delay a collection forever.
- **Barriers** (§3.3, §3.4) on every pointer store and, for moving concurrent GCs, every load.

LLVM supports this through `gc.statepoint`, which relocates pointers across safepoints. The cheap alternative is a **conservative** GC (Boehm): treat any word that looks like a heap address as a pointer, need no stack maps, never move objects, and occasionally retain garbage that a random integer happens to point at. Reference counting needs none of this machinery (§4), which is one reason Koka and Lean compile to plain C.

### 3.6 The running programs

```ocaml
(* OCaml (sketch): GC *)
let bump xs = List.map (fun x -> x + 1) xs   (* allocates a fresh list; the old one becomes garbage if unused *)
let alias a = let r1 = a and r2 = a in r1.n <- 5; r2.n   (* allowed: returns 5 *)
```

P1 always allocates: the GC cannot know the old list is unshared, and functional code never mutates. P2 is allowed. Arrays can be mutated in place, with P2's aliasing visible.

### 3.7 Costs for a language that is both native and JavaScript

| On native (LLVM) | On JavaScript / WasmGC |
| --- | --- |
| Ship a runtime: allocator, collector, threads for concurrent marking | Free: the host GC already exists |
| Compiler must emit stack maps, safepoints and barriers, or accept a conservative GC | Nothing to emit |
| Pauses or allocation stalls, memory overhead (copying, headroom) | Same host pauses as any JS app |
| Destruction time is not deterministic, so files and sockets need `finally`/`using`/`defer`, or (BEAM) an owning process whose exit closes them ([Elixir memory §9](./languages/elixir/memory.md#9-resources-that-are-not-memory)) | Same |
| Object identity is observable (`===`), so the language semantics include sharing | Native fit |

Tracing GC is the model that maps most directly onto a JS target. It is also the one the stated preference ("native without a GC") excludes, so most of this page is about what replaces it and how each replacement degrades on JS ([§12.8](#128-compiling-to-javascript-or-wasmgc)).

---

## 4. Reference counting

**Reference counting (RC)** stores a counter in each heap object: the number of pointers to it. Copying a pointer increments the count; dropping one decrements it; when it reaches zero the object is freed immediately, and its children are decremented in turn. No tracing, no stack maps, deterministic destruction.

### 4.1 Naive RC

```c
// naive RC (sketch)
typedef struct { long rc; /* fields */ } obj;
obj *retain(obj *o)  { o->rc++; return o; }                 // a.k.a. dup, incref
void release(obj *o) { if (--o->rc == 0) { release_children(o); free(o); } }   // a.k.a. drop, decref
```

Naively, every pointer copy costs a memory write, including copies that live for one function call. Freeing a long chain recursively can blow the stack or cause a pause proportional to the chain (RC has pauses too, just not global ones).

### 4.2 Atomic vs non-atomic counts

If two threads can hold pointers to one object, increments and decrements must be **atomic** instructions, which are much slower than plain ones. Swift and Rust's `Arc` pay this on every count operation. Measurements from the literature:

- Perceus paper, citing Ungar et al.: "slowdowns up to 50% when atomic reference counting operations are used" ([Perceus](https://www.microsoft.com/en-us/research/wp-content/uploads/2021/06/perceus-pldi21.pdf) §2.7.2).
- **Biased reference counting** (Choi, Shull, Torrellas, PACT 2018): each object is "owned" by the thread that created it; that thread updates a private count with plain instructions, other threads use an atomic shared count. Reported: Swift programs spend 32% of run time on RC; BRC makes client programs 22.5% faster on average ([paper](https://iacoma.cs.uiuc.edu/iacoma-papers/pact18.pdf)). CPython's free-threaded build uses biased RC (PEP 703).

Koka and Lean take a third route: every object starts thread-local, and is marked "thread-shared" (recursively, once) only when it is passed to another thread. The count operation tests the mark and takes the atomic path only for shared objects. Koka encodes "shared" as a negative count so one comparison covers both slow paths:

```c
// Koka runtime (real, from the Perceus paper §2.7.2)
static inline void drop( block_t* b ) {
  if (b->header.rc <= 1) drop_check(b);  // slow path: free, or atomic decrement if thread-shared
  else b->header.rc--;
}
```

That is the 2020 paper's encoding. Koka's current runtime starts a unique object at count 0 ("for a faster free test in drop"), so the test is `rc <= 0`, and thread-shared counts grow downward from −1 ([Koka memory §2](./languages/koka/memory.md#boxed-words-and-the-header)).

### 4.3 Cycles and weak references

RC cannot free a **cycle**: two objects that point at each other each keep the other's count at 1 forever. The three standard answers:

**Weak references**: a pointer that does not count. The programmer breaks every cycle by making one edge weak.

```swift
// Swift ARC (sketch): the child's back-pointer is weak, so parent and child can be freed
final class Node {
  var children: [Node] = []
  weak var parent: Node?        // does not keep the parent alive; becomes nil when it dies
}
```

```rust
// Rust (sketch): Rc counts strong owners, Weak does not
use std::rc::{Rc, Weak};
struct Node { parent: RefCell<Weak<Node>>, children: RefCell<Vec<Rc<Node>>> }
```

**A backup cycle collector**: CPython uses RC plus a tracing collector that only looks at container objects for unreachable cycles. Nim's default `--mm:orc` is RC plus a cycle collector "via trial deletion"; `--mm:arc` is the same without it, and cycles "Leak" ([Nim docs](https://nim-lang.org/docs/mm.html)).

**Make cycles impossible**: in a language whose data is immutable and evaluated eagerly, a new value can only point at older values, so a cycle cannot form. Koka relies on this: "inductive data types cannot form cycles", leaving only explicit mutable `ref` cells as a source of cycles, for which Koka has no collector ([Koka book §2.4](https://koka-lang.github.io/koka/doc/book.html#why-perceus); Perceus paper §1). Lean is in the same position.

### 4.4 Perceus: precise, optimised RC (Koka)

**Perceus** (Reinking, Xie, de Moura, Leijen, PLDI 2021, distinguished paper) is the RC algorithm of Koka, derived from Lean 4's. Its claims, from the paper:

- **Precise**: the compiler inserts `dup` (increment) and `drop` (decrement) instructions so that each object is dropped right after its *last use*, not at the end of its scope. The paper proves this "garbage free": in a cycle-free program, only reachable objects are retained.
- **Drop specialisation**: when a function matches on a value and then drops it, the drop is inlined, so if the object is unique, its fields' counts are not touched at all.
- **Reuse analysis**: when a pattern match consumes a constructor and the branch builds a constructor of the same size, the old cell is reused if its count is 1.
- **Borrowing**: a parameter marked borrowed (`^x`) is not counted on entry or exit; the callee may read it but not consume or return it.

This is P1 in Koka:

```koka
// Koka (real, from the Koka book §2.5)
fun map( xs : list<a>, f : a -> e b ) : e list<b>
  match xs
    Cons(x,xx) -> Cons( f(x), map(xx,f) )
    Nil        -> Nil
```

And the code it compiles to, after reuse and tail-recursion-modulo-cons turn the recursion into a loop:

```c
// generated C, simplified (real, from the Koka book §2.5)
void map( list_t xs, function_t f, list_t* res ) {
  while (is_Cons(xs)) {
    if (is_unique(xs)) {    // if xs is not shared..
      box_t y = apply(dup(f),xs->head);
      if (yielding()) { ... } // if f yields to a general ctl operation..
      else {
        xs->head = y;
        *res = xs;          // update previous node in-place
        res = &xs->tail;    // set the result address for the next node
        xs = xs->tail;      // .. and continue with the next node
      }
    }
    else { ... }            // slow path allocates fresh nodes
  }
  *res = Nil;
}
```

**FBIP, "functional but in-place"**: the programming style this enables. A purely functional algorithm adapts at run time: on a unique structure it mutates in place; on a shared one it copies exactly the shared spine. The Koka book shows Okasaki's red-black tree insertion running with no allocation on the fast path, "much like the usual non-persistent rebalancing algorithm in C" ([§3.5.1](https://koka-lang.github.io/koka/doc/book.html#sec-fbip)).

The cost is invisibility: performance depends on a count you cannot see. One extra reference anywhere, and the in-place update becomes a full copy, silently. [Lean's page](./languages/lean4/runtime.md#reference-counting-and-reuse-functional-but-in-place) collects the practical consequences.

**Borrow inference** (Ullrich and de Moura, "Counting Immutable Beans", 2019) infers which parameters can be borrowed instead of asking the programmer. Lean does this. In Koka's compiler the inference pass exists but is off by default; its flag is described as "enable reuse inference (does not work cross-module!)", so Koka relies on explicit `^` annotations ([`Compile/Options.hs`](https://github.com/koka-lang/koka/blob/master/src/Compile/Options.hs), read 2026-12-20).

In depth: [Koka memory](./languages/koka/memory.md), [Koka effects](./languages/koka/effects.md), [Koka runtime](./languages/koka/runtime.md).

### 4.5 FP2: guaranteed fully in-place functions

FBIP is best-effort. **FP²** (Lorenzen, Leijen, Swierstra, ICFP 2023) adds a checked guarantee: a function marked `fip` is proven to execute with no allocation, no deallocation and constant stack space, provided its owned arguments are unique at run time. (In Koka's compiler a failed `fip` check is a warning, so the program still compiles.) `fbip` relaxes this to "reuses in place, but may deallocate and use stack". `fip(n)` allows at most n allocations (a splay-tree insert is `fip(1)`).

```koka
// Koka (real, from the FP² paper §1.4.2): what the compiler generates for a fip function
fip fun reverse-acc( xs : list<a>, acc : list<a> ) : list<a>
  match! xs
    Cons(x,xx) ->
      val ru = if is-unique(xs) then &xs else { dup(x); dup(xx); decref(xs); alloc(2) }
      reverse-acc( xx, Cons@ru(x,acc) )
    Nil -> acc
```

`ru` is a **reuse token**: the address the next `Cons` will be built at. The paper names the two ways to embed such functions in a larger language, which is exactly the static/runtime split this page is about:

> "a static approach based on uniqueness typing, or a dynamic approach based on precise reference counting."

With uniqueness types (§5.2) the guarantee is static, but each function may need two versions, one for unique and one for shared arguments. With RC, one definition serves both and "adapts dynamically when the list, or any sublist happens to be shared". Koka chose RC. In the FP² calculus closures are restricted: only top-level functions may be passed to a `fip` function, because calling a closure is a borrowed use and it could not update its captures in place. Koka's implementation relaxes this: a `fip` function may take borrowed function parameters (`^f`), and the check holds "modulo the borrowed function parameters" ([Koka memory §6](./languages/koka/memory.md#what-fip-checks-concretely)).

### 4.6 Other optimised-RC designs

| Language | Mechanism | Source |
| --- | --- | --- |
| **Lean 4** | RC + reuse + borrow inference; the origin of Perceus' ideas | [Lean page](./languages/lean4/runtime.md#reference-counting-and-reuse-functional-but-in-place) |
| **Roc** | RC; "opportunistic mutation" (in-place when count = 1, credited to Perceus); read-only arguments are not counted, by automatic analysis; compiler being rewritten from Rust to Zig, no 0.1 release yet | [langref](https://www.roc-lang.org/docs/main/langref/expressions/), [rewrite status](https://rtfeldman.com/rust-to-zig) |
| **Lobster** | "Compile-time RC": picks one owner per allocation and makes other uses borrows; inserts a count increment only where a second owner appears ("in Rust, this would cause an error instead"); removes "around 95% of runtime reference count operations"; cycles reported at exit | [Lobster docs](https://aardappel.github.io/lobster/memory_management.html) |
| **Nim 2** | ARC (RC with move semantics and destructors, no cycle collector) or ORC (default: ARC + cycle collector); `atomicArc` for threads | [Nim docs](https://nim-lang.org/docs/mm.html) |
| **Swift** | ARC: compiler-inserted atomic RC with optimisation passes; weak/unowned for cycles | Swift docs |
| **Mojo**, **Hylo** | Mostly no RC for values (none in Hylo); ownership plus destruction at last use, "ASAP destruction" in Mojo's term (Hylo: a binding's lifetime "ends after its last use") (§8) | §8, [Hylo memory §3](./languages/hylo/memory.md#3-who-frees-and-when) |

### 4.7 The running programs

```koka
// Koka (sketch)
fun bump(xs : list<int>) : list<int> { xs.map(fn(x) x + 1) }   // in place if xs is unique at run time, else copies
fun alias(a : ref<global,int>) { val r1 = a; val r2 = a; r1 := 5; !r2 }   // allowed: 5 (refs are the only mutable sharing)
```

---

## 5. Substructural types

A **substructural type system** restricts how many times a variable may be used. The name comes from logic: ordinary type systems silently allow three "structural rules", and each substructural system drops some of them.

| Structural rule | Meaning for a variable | Dropped by |
| --- | --- | --- |
| **Weakening** | You may ignore it (use it zero times) | Linear, relevant |
| **Contraction** | You may use it twice (duplicate it) | Linear, affine |
| **Exchange** | You may use variables in any order | Ordered |

| Discipline | Uses | Example |
| --- | --- | --- |
| Unrestricted | any | ordinary values |
| **Affine** | at most once | Rust moves; Bend 2 by default |
| **Linear** | exactly once | Austral, Linear Haskell `%1`, Idris 2 quantity `1` |
| **Relevant** | at least once | rare; ordinary in Move (a type with `copy` but not `drop`, [Move memory §6](./languages/move/memory.md#6-linearity-affinity-uniqueness-in-the-types)); "must use" results are a weak form |
| **Ordered** | exactly once, in order | stack-like resources; research |

[concepts.md §6](./concepts.md#6-affine-and-linear-values) gives the one-paragraph version. This section is about the variants that matter for memory.

### 5.1 Why "used once" gives memory management

If a value is used exactly once, then at the point of use nobody else holds it, so the use may destroy it: free it, or reuse its memory for the result. No count and no tracing are needed. The cost moves to the programmer: every value must be threaded through the program by hand.

```
// linear P1 (sketch, generic syntax)
bump : List Int ⊸ List Int          -- ⊸ is the linear arrow: the argument is consumed
bump xs = map (+1) xs               -- map may reuse every cell: it holds the only reference
let ys = bump xs in length xs       -- rejected: xs used twice
```

### 5.2 Uniqueness types vs linear types (Clean)

They sound alike and are often confused. The precise difference:

- **Unique** = "no other reference to this value exists *now*". A statement about the **past**: the value has not been duplicated so far. A unique value may later be shared (it just stops being unique).
- **Linear** = "this value *will* be used exactly once". A statement about the **future**: whoever receives it promises not to duplicate or drop it. A linear function may be given a shared value; it only promises how it will use it.

This "past vs future" framing is from Marshall, Vollmer and Orchard, "Linearity and Uniqueness: An Entente Cordiale" (ESOP 2022), which puts both in one system (implemented in Granule) and shows they are dual. For memory, **uniqueness is what permits in-place update** (no one else can observe the mutation); linearity alone does not, because a linear function might have been handed a shared value. OxCaml's modes ([§10](#10-modes-on-a-gc-oxcaml)) use the same past/future vocabulary.

Clean (1987–) is the canonical uniqueness-typed language. A `*` marks a unique type; the file system is updated in place because the type proves nobody else holds the old file.

```clean
// Clean (real, from the Clean language report, ch. 9)
fwritec :: Char *File -> *File

WriteABC :: *File -> *File
WriteABC file = fwritec 'c' (fwritec 'b' (fwritec 'a' file))
```

Using the file twice, as in `(file, fwritec 'a' file)`, is rejected; the compiler's message reads `"file" demanded attribute cannot be offered by shared object` ([report ch. 9](https://clean.cs.ru.nl/download/html_report/CleanRep.2.2_11.htm); error text from a secondary source).

### 5.3 Linear Haskell: multiplicity on the arrow

GHC's `LinearTypes` extension puts the linearity on the **function arrow**, not on the type: `a %1 -> b` is a linear function, `a -> b` (= `a %Many -> b`) an ordinary one. The same list type serves both; only functions promise how they use it. The guarantee: "when its result is consumed *exactly once*, then its argument is consumed *exactly once*" ([GHC user guide](https://ghc.gitlab.haskell.org/ghc/doc/users_guide/exts/linear_types.html)).

```haskell
-- GHC (real, from the user guide)
data T1 a = MkT1 a

construct :: a %1 -> T1 a
construct x = MkT1 x

deconstruct :: T1 a %1 -> a
deconstruct (MkT1 x) = x  -- must consume `x` exactly once
```

`a %m -> b` is **multiplicity polymorphism** (one definition for linear and unrestricted callers), which the guide calls "incomplete and experimental". GHC's run time is still a tracing GC: linearity is used for API safety (mutable arrays in `linear-base` that can be updated in place because the API forces single use), not to remove the GC. Outside the GC heap it does drive manual memory: `linear-base`'s `Foreign.Marshal.Pure` allocates with `malloc` and frees with `deconstruct`, and linearity guarantees each box is freed once ([Haskell memory §6](./languages/haskell/memory.md#what-linearity-is-used-for)).

In depth: [Haskell memory](./languages/haskell/memory.md), [Haskell type system](./languages/haskell/type-system.md).

### 5.4 Idris 2: Quantitative Type Theory

**Quantitative Type Theory (QTT)** (McBride 2016, "I Got Plenty o' Nuttin'"; Atkey 2018) attaches a **quantity** to every variable binding, drawn from a small algebra (a semiring). Idris 2 uses three ([Idris 2 docs](https://idris2.readthedocs.io/en/latest/tutorial/multiplicities.html)):

| Quantity | Meaning |
| --- | --- |
| `0` | **Erased**: may appear in types and proofs, not used at run time |
| `1` | **Linear**: used exactly once at run time |
| unrestricted (ω) | any number of times |

The key move for a dependently typed language: **type checking happens at quantity 0**. Mentioning a variable inside a type does not count as a use. So a linear value can appear in the types that describe it, and an erased value can index a type without existing at run time. One mechanism gives both linearity and erasure.

Erasure first. Implicit arguments are `0` by default; using one at run time is an error.

```idris
-- Idris 2 (real, from the docs)
ignoreN : (0 n : Nat) -> Vect n a -> Nat        -- n is in the type only

vlen : {n : Nat} -> Vect n a -> Nat              -- n requested unrestricted: kept at run time
vlen xs = n

sumLengths : Vect m a -> Vect n a -> Nat
sumLengths xs ys = vlen xs + vlen ys
-- error: m is not accessible in this context
```

Linearity: a protocol whose states live in the type. Forgetting a step is a type error, and "used" means pattern-matched or applied.

```idris
-- Idris 2 (real, from the docs)
data DoorState = Open | Closed
data Door : DoorState -> Type where
     MkDoor : (doorId : Int) -> Door st

openDoor   : (1 d : Door Closed) -> Door Open
closeDoor  : (1 d : Door Open) -> Door Closed
newDoor    : (1 p : (1 d : Door Closed) -> IO ()) -> IO ()
deleteDoor : (1 d : Door Closed) -> IO ()

doorProg : IO ()
doorProg
    = newDoor $ \d =>
          let d' = openDoor d
              d'' = closeDoor d' in
              deleteDoor d''
-- leaving out deleteDoor:  There are 0 uses of linear name d''
-- writing duplicate x = (x, x) with (1 x : a):  There are 2 uses of linear name x
```

Idris 2's own `IO` is built this way: `MkIO : (1 fn : (1 x : %World) -> IORes a) -> IO a`, a linear world token threaded through every action. The guarantee is library-level: `unsafePerformIO` manufactures a fresh world ([Idris 2 memory §4](./languages/idris2/memory.md#4-static-vs-runtime-what-is-checked-when)).

Limits stated in the docs: you cannot pattern-match on an erased argument unless its value is determined by another argument; parametricity in `a` holds only if `a` has quantity `0`; and "higher quantities", multiplicity polymorphism, quantities in `Functor`/`Monad`, and **using linearity for memory management** are listed as open questions. Idris 2's default Chez Scheme backend uses Chez's tracing GC; quantity `1` is a correctness tool there, not a memory mechanism. The experimental RefC backend runs without a tracing GC: it reference-counts, and since v0.8.0 emits precise drops and reuses constructor cells whose run-time count is 1. That reuse comes from the counts, not from quantity `1`, which is erased on every backend ([Idris 2 memory §3](./languages/idris2/memory.md#refc-compiler-inserted-counts-eager-drops-run-time-reuse)).

Why this matters to a dependently typed design: QTT is the known way to combine (a) proofs and type indices that cost nothing at run time, (b) linear resources, and (c) full dependent types, with one annotation on binders. Bend 2's `-A`/`+x` binder marks are a related but weaker idea: a single-use `Data` value may be passed to a copyable parameter, which QTT forbids ([Bend 2 memory](./languages/bend2/memory.md)) ([concepts.md §6](./concepts.md#6-affine-and-linear-values)). Lean takes a different route: erasure by universe (everything in `Prop` is erased) and no linearity in types, with in-place updates left to RC ([§4.6](#46-other-optimised-rc-designs)). Agda has a `@0` erasure annotation without linearity in its released surface language (the compiler has an unexposed `Quantity1`, "Mostly TODO"), and unlike Idris 2 it does not erase implicit arguments by default ([Agda memory §6](./languages/agda/memory.md#6-linearity-affinity-uniqueness-in-the-types)).

In depth: [Idris 2 memory](./languages/idris2/memory.md), [Idris 2 type system](./languages/idris2/type-system.md), [Agda memory](./languages/agda/memory.md).

### 5.5 Granule: graded modalities

**Graded modal types** generalise quantities: a box `a [r]` says "this value may be used according to grade r", where grades come from any suitable algebra: exact counts, intervals, security levels. Granule is linear by default.

```granule
-- Granule (real, from the project page)
dup : forall {a : Type} . a [2] -> (a, a)
dup [x] = (x, x)

map : forall {a : Type, b : Type, n : Nat} . (a -> b) [n] -> Vec n a -> Vec n b
map [_] Nil = Nil;
map [f] (Cons x xs) = Cons (f x) (map [f] xs)    -- f is used exactly n times
```

The same machinery tracks information flow: `leak : Int [Private] -> Int [Public]` fails to type-check. Constraints are discharged by Z3. Granule is the research vehicle for linearity+uniqueness together (§5.2).

### 5.6 ATS: linear proofs of ownership

ATS combines dependent types with **linear views**: a view `a @ l` is a linear proof that location `l` holds an `a`. Reading or writing a pointer requires the proof; the proof is consumed and handed back. Everything left of `|` is proof, and the ATS book says programs are compiled "after proof erasure", so these proofs cost nothing at run time.

```ats
// ATS (real, from "Introduction to Programming in ATS", Views and Viewtypes)
fun{a:t@ype}
ptr_get0 {l:addr} (pf: a @ l | p: ptr l): (a @ l | a)
fun{a:t@ype}
ptr_set0 {l:addr} (pf: a? @ l | p: ptr l, x: a): (a @ l | void)

fn{a:t@ype}
swap0{l1,l2:addr}
( pf1: a @ l1, pf2: a @ l2 | p1: ptr (l1), p2: ptr (l2) ) : (a @ l1, a @ l2 | void) = let
  val (pf1 | x1) = ptr_get0<a> (pf1 | p1)
  val (pf2 | x2) = ptr_get0<a> (pf2 | p2)
  val (pf1 | ()) = ptr_set0<a> (pf1 | p1, x2)
  val (pf2 | ()) = ptr_set0<a> (pf2 | p2, x1)
in
  (pf1, pf2 | ())
end
```

`a? @ l` means "uninitialised". This is separation logic ([§12.10](#1210-formal-verification)) written as types: owning the proof for `l` is owning the memory at `l`. ATS shows raw pointers can be made safe with zero run-time cost in code that carries the proofs, at a steep annotation price. In practice ATS's own library builds complex linear structures (doubly linked lists, refcounted handles) with unsafe casts behind abstract interfaces, and non-linear values need a GC that ATS2 does not ship (Boehm is optional) ([ATS memory §3](./languages/ats/memory.md#non-linear-values-gc-or-nothing), [§8](./languages/ats/memory.md#what-the-library-actually-does)).

In depth: [ATS memory](./languages/ats/memory.md), [ATS type system](./languages/ats/type-system.md).

### 5.7 Austral: a minimal, specified design

Austral is a small systems language designed so its linearity rules fit in a few paragraphs. Types live in a **Free** universe (copy freely) or a **Linear** one; a type containing a linear value is itself linear. The rules ([introduction](https://borretti.me/article/introducing-austral)):

- "A value of a linear type must be used once and only once. Not *can*: *must*."
- In an `if`, a linear variable is used zero times in the statement, or exactly once in *each* branch.
- A linear variable defined outside a loop cannot appear in the loop body.

```austral
-- Austral (real, from the introduction; abridged)
type File : Linear;
function openFile(path: String): File;
function writeString(file: File, content: String): File;
function closeFile(file: File): Unit;

let f: File := openFile("test.txt");
let f1: File := writeString(f, "First line");
closeFile(f1);
```

Threading a new handle out of every call is tedious, so Austral adds borrowing, "stolen lock, stock, and barrel from Rust" but with **lexically named regions**: a reference `&[T, R]` is tied to a region `R` that exists only inside the `borrow` block, so it cannot escape by construction.

```austral
-- Austral (real, from the borrowing tutorial)
borrow buf as bufref in Reg do
    -- buf is unusable here; bufref : &[ByteBuffer, Reg]
end borrow;

let length: Index := length(&buf);    -- anonymous borrow for one statement
```

Its checker for linearity and borrowing is "less than 600 lines of code". Austral is the reference point for "how small can a linear type system with borrowing be".

### 5.8 The running programs

| | P1 `bump` | P2 `alias` |
| --- | --- | --- |
| Uniqueness (Clean) | In place, if the type says `*[Int]` | Rejected for the unique value; allowed once it is typed shared (then no in-place update) |
| Linear (Austral, Idris `1`) | Consume, return a new handle: in place by construction | Rejected: two names for one linear value is a second use |
| Affine (Rust moves) | Same as linear | Rejected the same way; dropping is allowed |

---

## 6. Ownership and borrowing (Rust)

**Ownership** means every heap value has exactly one owner variable, and the value is freed when its owner goes out of scope. It is affine typing (§5) applied to every non-`Copy` value. **Borrowing** is the escape from threading values through every call: a **borrow** is a temporary reference that does not take ownership, checked by the compiler so it cannot outlive the owner.

In depth: [Rust memory](./languages/rust/memory.md), [Rust effects](./languages/rust/effects.md), [Rust type system](./languages/rust/type-system.md).

### 6.1 Moves

```rust
// Rust (sketch; error code and text as rustc prints them)
let s = String::from("hi");
let t = s;              // s moved into t: s is no longer usable
println!("{s}");        // error[E0382]: borrow of moved value: `s`
```

At the end of `t`'s scope the compiler inserts a call to its destructor. That is all the "memory management" there is: no count, no GC.

### 6.2 Shared and mutable borrows

`&T` is a **shared borrow** (read-only, many allowed at once). `&mut T` is a **mutable borrow** (read-write, exclusive: no other borrow may be live at the same time). This rule, "aliasing XOR mutation", is what rules out data races and iterator invalidation.

```rust
// Rust (sketch; error code and text as rustc prints them)
let mut v = vec![1, 2, 3];
let first = &v[0];          // shared borrow of v
v.push(4);                  // error[E0502]: cannot borrow `v` as mutable because it is also borrowed as immutable
println!("{first}");        // ...the shared borrow is still used here
```

This is §1's iterator invalidation, rejected at compile time.

### 6.3 Lifetimes and elision

A **lifetime** is the compiler's name for the span of code in which a borrow is valid. Usually inferred; written `'a` when a function returns a borrow and the compiler must know which input it came from.

```rust
// Rust (real, from The Rust Programming Language, ch. 10.3)
fn longest<'a>(x: &'a str, y: &'a str) -> &'a str {
    if x.len() > y.len() { x } else { y }
}
```

**Lifetime elision** rules fill in the common cases (one input borrow → output has its lifetime; a `&self` method → output has `self`'s lifetime), so most signatures carry no `'a`.

### 6.4 NLL and Polonius

The first borrow checker used lexical scopes: a borrow lived until its `}`. **Non-lexical lifetimes (NLL)**, stable since 2018, ends a borrow at its last use. NLL still rejects some correct programs because it is not flow-sensitive about where a borrow is *returned*. The standard example:

```rust
// Rust (real, from the Rust blog, 2026-08-04)
fn get_mut_or_default<'r, K: Hash + Eq + Copy, V: Default>(
    map: &'r mut HashMap<K, V>,
    key: K,
) -> &'r mut V {
    match map.get_mut(&key) {
        Some(value) => value,
        None => {
            map.insert(key, V::default());   // NLL: map still borrowed; Polonius: not in this branch
            map.get_mut(&key).unwrap()
        }
    }
}
```

**Polonius** is the next borrow checker, which handles this case. Status on 2026-12-20: "Polonius Alpha" has been the default on nightly since nightly-2026-08-06 (announced 2026-08-04), with the stated aim "to stabilize prior to the end of the year" ([Rust blog](https://blog.rust-lang.org/2026/08/04/enabling-polonius-alpha-on-nightly/)); the 2026 project goal still lists a known soundness bug, a formal model and a stabilization report as open ([goal](https://goals.rust-lang.org/2026/polonius.html)). It is not in stable 1.100, nor in 1.101 (due 2026-12-24), whose release notes contain no borrow-checker change ([Rust memory §5](./languages/rust/memory.md#nll-and-polonius)). The same blog post reports mostly minimal slowdown on the top 10,000 crates; the 2–3× worst case was found in borrow-heavy crates outside them.

### 6.5 `Drop`, and why leaks are "safe"

`Drop` is Rust's destructor trait, run automatically when the owner's scope ends (RAII: "resource acquisition is initialisation"). It frees memory and also closes files, releases locks, and so on.

Rust's safety guarantee does **not** include "no leaks". `std::mem::forget` is a safe function, and an `Rc` cycle leaks. This was decided in 2015 (the "leakpocalypse") when it turned out a scoped-thread API relied on destructors running and was unsound; the sound replacement, `std::thread::scope` (1.63, 2022), joins every thread inside a closure so no guard can be forgotten ([Rust memory §9](./languages/rust/memory.md#leaks-are-safe-the-leakpocalypse)). Consequence: a Rust type cannot rely on its destructor for safety, and Rust's types are affine, not linear: a value may always be dropped (or forgotten) instead of used.

### 6.6 `Rc<RefCell<T>>`: the runtime-checked escape

Some structures need shared mutable access: graphs, observers, GUI trees. Rust's answer is to move the checks to run time: `Rc` for shared ownership (RC, §4) and `RefCell` for borrow checking at run time (§9.3).

```rust
// Rust (sketch): P2 with runtime checks
use std::{rc::Rc, cell::RefCell};
let a = Rc::new(RefCell::new(0));
let (r1, r2) = (Rc::clone(&a), Rc::clone(&a));
*r1.borrow_mut() = 5;
println!("{}", r2.borrow());        // 5
let m = r1.borrow_mut(); let _ = r2.borrow();   // panics: "already mutably borrowed"
```

### 6.7 `Send` and `Sync`: data-race freedom

Two marker traits, inferred by the compiler from a type's fields: `T: Send` means a `T` may be moved to another thread; `T: Sync` means `&T` may be shared between threads. `Rc` is neither (its count is non-atomic); `Arc` is both if its contents are. `thread::spawn` requires `Send + 'static`. Combined with aliasing-XOR-mutation, safe Rust has no data races (it can still deadlock).

### 6.8 Why `async` and borrows are hard

An `async fn` compiles to a state machine (a "future") that stores its local variables across `.await` points. If a local borrows another local, the future contains a pointer into itself: a **self-referential** value, which becomes dangling if the future is moved in memory. `Pin<P>` is a wrapper promising the pointee will not move again, which makes such futures safe to poll.

```rust
// Rust (sketch)
async fn f() {
    let buf = [0u8; 1024];
    let slice = &buf[..];        // borrow of a local, held across the await
    something().await;           // the future now stores both buf and a pointer into buf
    use_it(slice);
}
```

Spawned tasks usually require `'static` (no borrows of the caller's stack), because the runtime cannot know when the task ends. **Cancellation** is dropping the future at an `.await`; there is no async destructor on stable, so cleanup that must `await` cannot run in `Drop` (nightly has `async_drop`, with soundness bugs filed in October 2026: [Rust effects](./languages/rust/effects.md#async-drop)).

### 6.9 What a borrow checker costs

| Cost | Example |
| --- | --- |
| Annotation burden | Lifetimes in structs that hold borrows: `struct Parser<'a> { src: &'a str }`, propagating to every user |
| Self-referential structs | A struct holding a buffer and a slice into it cannot be written in safe Rust without crates or `Pin` |
| Graphs, doubly linked lists, parent pointers | Need `Rc<RefCell<_>>` + `Weak` (runtime checks), indices into a `Vec` (§9.2), arenas, or `unsafe` |
| Rejected correct programs | NLL problem case #3 (§6.4); some loops even Polonius Alpha rejects |
| Closures | A closure borrowing a local cannot outlive it; `move` closures take ownership instead |

### 6.10 The running programs

```rust
// Rust (sketch; error code and text as rustc prints them)
fn bump(mut xs: Vec<i32>) -> Vec<i32> { for x in &mut xs { *x += 1 } xs }   // owned in, owned out: in place, no allocation
fn bump_ref(xs: &mut [i32]) { for x in xs { *x += 1 } }                      // or borrow mutably

fn alias(a: &mut Point) -> i32 {
    let r1 = &mut *a;
    let r2 = &*a;                 // error[E0502]: cannot borrow `*a` as immutable because it is also borrowed as mutable
    r1.n = 5;
    r2.n
}
```

P1: in place, guaranteed, statically. P2: rejected; the fix is to not hold both, or `Rc<RefCell<_>>` (runtime check), or `Cell` for plain copyable fields.

---

## 7. Regions

A **region** is a named area of memory whose objects are all freed at once, when the region ends. Instead of tracking each object, the compiler (or programmer) tracks which region each pointer points into, and forbids a pointer from outliving its region.

Not every language uses the word this way. In Flix a region is a lexical scope that types and confines mutation, and nothing is freed when it ends ("regions are not used for static garbage collection"); it is closer to Haskell's `runST` than to an arena ([Flix memory §3](./languages/flix/memory.md#3-who-frees-and-when)).

### 7.1 Region inference (Tofte–Talpin, MLKit)

Tofte and Talpin (1994, journal version 1997) showed that for Standard ML a compiler can **infer** regions for every allocation and insert `letregion ρ in … end` blocks that free them, with no GC and no annotations. The ML Kit compiler implements it.

```
(* what region inference produces, conceptually (sketch, Tofte–Talpin style notation) *)
letregion ρ1 in
  let xs = [1, 2, 3] at ρ1          (* the list lives in ρ1 *)
  in sum xs end                      (* ρ1 is freed here, all at once *)
end
```

The lesson from MLKit: some programs (long loops that keep allocating into an outer region) leak badly under pure region inference, because a region can only be freed when its whole scope ends. Later versions of the ML Kit combine regions with a tracing GC for those cases (Hallenberg, Elsman, Tofte, PLDI 2002). For general-purpose ML, pure inference is not enough on its own; regions work best as a fast path. Ur/Web is a deployed exception for one domain: its server runtime is region-only with no GC fallback, made sound by keeping long-lived data in SQL and resetting the heap per request, growing and restarting instead of collecting ([Ur/Web memory §3](./languages/urweb/memory.md#3-who-frees-and-when)).

### 7.2 Cyclone: explicit regions in a safe C

Cyclone (AT&T/Cornell, ~2001–2006) is a safe dialect of C where every pointer type carries a region: `` int *`r `` points into region `` `r ``. The heap is `` `H ``, never freed (it was GC-collected); stack frames and `{ region r; … }` blocks are regions; region polymorphism lets functions work over any region.

```c
// Cyclone (real, from the Cyclone manual, "Region Common Uses")
int * f(int * x) { return x; }        // rejected: unannotated returns are assumed to point into `H
int *`r f(int *`r x) { return x; }    // accepted, for any region `r

$(int,int)*`r f(region_t<`r> r, int x, int y) {
   return rnew(r) $(x,y);              // allocate in the caller's region
}
```

Cyclone's region annotations are the direct ancestor of Rust's lifetimes: Rust's `'a` is Cyclone's `` `r `` for borrows.

### 7.3 Arenas: manual regions

An **arena** (bump allocator, "region" in Zig/Odin/Jai circles) is a region managed by hand: allocate many objects by bumping a pointer (§3.2), then free all of them with one call. No per-object frees, no safety checks.

```zig
// Zig (sketch)
var arena = std.heap.ArenaAllocator.init(std.heap.page_allocator);
defer arena.deinit();                       // frees every allocation below, at once
const alloc = arena.allocator();
const ast = try parse(alloc, src);          // thousands of nodes, never freed individually
```

Request-scoped work (a Lambda or Worker invocation, a compiler pass) fits this exactly. The safety gap: nothing stops a pointer into the arena from surviving `deinit`. Odin passes the allocator through an implicit `context`; Jai has a per-frame temporary allocator. [The Zig page](./languages/zig/memory.md) covers Zig in depth.

### 7.4 Rust lifetimes as regions

A Rust lifetime `'a` is a region for borrows: it names a span of code, and the checker ensures no borrow outlives the region of its owner. Rust's ownership still frees objects one by one, though; arena crates (`bumpalo`, `typed-arena`) give Rust true regions, with allocations borrowing the arena: `&'arena T`. Since 1.100 (2026-11-12) per-collection allocators are also stable (`Allocator`, `Vec::new_in`, `Box::new_in`) ([Rust memory §12](./languages/rust/memory.md#allocators-and-no_std)).

### 7.5 Reference capabilities: Pony and Verona

**Pony** attaches a **reference capability** to every reference, saying what aliases may exist: `iso` (isolated: the only reference to this object graph, so it can be sent to another actor), `val` (immutable, shareable), `ref` (mutable, local only), `box` (read-only view), `trn` (writeable now, will become `val`), `tag` (identity only, no read or write). The type checker uses these to guarantee data-race freedom between actors, with no locks. Memory is per-actor GC (the ORCA protocol), so this is capabilities on a GC, like OxCaml (§10).

**Project Verona** (Microsoft Research, research stage) groups objects into **regions** with a single entry point: an `iso` reference to the region's bridge object. Each region picks its own memory strategy (tracing GC, RC, or arena), and a region can be frozen into immutable shared data ("Reference Capabilities for Flexible Memory Management", OOPSLA 2023). The idea worth noting: memory management chosen **per region**, not per language.

Swift's concurrency checker uses a similar idea: **region-based isolation** (SE-0414) lets a non-`Sendable` value cross to another actor if the compiler can prove its whole region is disconnected from everything else.

---

## 8. Mutable value semantics

**Mutable value semantics (MVS)** means every variable holds its own value, mutation is allowed, and there are **no references a program can store**. Assignment means copy (logically). Passing to a function means a temporary, exclusive loan that ends when the call returns. Since nothing can alias, P2 cannot even be written, and every mutation is local. Swift avoids real copies with copy-on-write and by passing in place. Not every MVS implementation does: Hylo's own `Array` copies eagerly with no reference count ([Hylo memory §5](./languages/hylo/memory.md#collections-in-place-mutation-and-copy-on-write)), and P clones every argument eagerly, with no copy-on-write ([P memory §3](./languages/p/memory.md#3-who-frees-and-when)).

### 8.1 Swift: copy-on-write, `inout`, exclusivity

In depth: [Swift memory](./languages/swift/memory.md), [Swift effects](./languages/swift/effects.md), [Swift runtime](./languages/swift/runtime.md).

Swift's `Array`, `String` and `Dictionary` are values. Internally each holds an RC'd buffer; assignment copies the pointer, and the first mutation through a non-unique buffer copies it. This is **copy-on-write (CoW)**, which is RC used as a uniqueness test, just like Perceus reuse (§4.4).

```swift
// Swift (sketch)
var a = [1, 2, 3]
var b = a          // no copy yet: shared buffer, count 2
b.append(4)        // b's buffer not unique: copied now, then appended
// a == [1, 2, 3], b == [1, 2, 3, 4]
```

`inout` passes a variable for in-place mutation: semantically copy-in/copy-out, in practice a pointer. The **law of exclusivity** says no other access to a variable may overlap a modifying access. It is enforced statically where possible and **at run time** otherwise: for "escaping closures, properties of class types, static properties, and global variables" ([Swift blog](https://www.swift.org/blog/swift-5-exclusivity/)).

```swift
// Swift (real, from the Swift 5 exclusivity post)
func modifyTwice(_ value: inout Int, by modifier: (inout Int) -> ()) {
  modifier(&value)
  modifier(&value)
}
func testCount() {
  var count = 1
  modifyTwice(&count) { $0 += count }   // compile-time error: count read while being modified
  print(count)
}
// if count were a global, this traps at run time instead:
// Simultaneous accesses to ..., but modification requires exclusive access.
```

Since Swift 5 the run-time checks are on in release builds; the post says the impact "should be small in most cases".

### 8.2 Swift ownership: `borrowing`, `consuming`, `~Copyable`

Swift added explicit ownership on top of MVS. Parameter modifiers `borrowing` and `consuming` (SE-0377) control whether a call takes ownership. `~Copyable` types (SE-0390, Swift 5.9; generics over them in SE-0427, Swift 6.0) are affine, like Rust values: moved, never implicitly copied, with a `deinit`. SE-0571 (review ended 2026-12-17, outcome not yet known) would add Swift's first linear values: `@once` closures and the invertible `Deinitable` protocol ([Swift memory §6](./languages/swift/memory.md#6-linearity-affinity-uniqueness-in-the-types)).

```swift
// Swift (real, from SE-0390)
struct FileDescriptor: ~Copyable {
  private var fd: Int32
  init(fd: Int32) { self.fd = fd }
  func write(buffer: Data) { ... }
  deinit {
    close(fd)
  }
}

let x = FileDescriptor()
_ = consume x
use(x) // ERROR: x consumed by explicit `consume`
```

`~Escapable` types (SE-0446) cannot outlive the scope they came from; `Span` (SE-0447) is a non-escaping view into contiguous storage, Swift's safe equivalent of a Rust slice, and `Ref`/`MutableRef` (SE-0519, Swift 6.4) are the same for one value. **Status (2026-12-20):** annotations that let a function *return* a non-escaping value tied to a named argument ("lifetime dependencies") are still experimental: `@_lifetime` behind `-enable-experimental-feature Lifetimes` in Swift 6.4 toolchains, with "Pitch #3" on the forums in February 2026 ([pitch](https://forums.swift.org/t/pitch-3-compile-time-lifetime-dependency-annotations/84968)). This is Swift converging on Rust-style lifetimes from the MVS side.

### 8.3 Hylo: four parameter conventions and projections

Hylo (formerly Val) is a research language built entirely on MVS. **Status:** pre-release; a rewritten compiler lives in `hylo-lang/hylo-new` (release v0.0.11 on 2026-12-15, still active in December 2026), the original repository is labelled "Outdated Implementation of Hylo" and listed as `hylo-old`, and the site still warns the language is not ready for use ([Hylo overview](./languages/hylo/assessment.md#current-status-2026-12-20)). Its design is the clearest statement of MVS. Every parameter has one of four conventions ([language tour](https://docs.hylo-lang.org/language-tour/functions-and-methods)). The snippets below come from an older version of the tour: today's tour declares `type Vector2 = {Float64, Float64}` and uses `v.0` instead of named fields, and writes subscripts `-> Int` instead of `: Int` ([Hylo memory §5](./languages/hylo/memory.md#5-aliasing-sharing-and-mutation)).

```hylo
// Hylo (real, from the language tour)
fun offset_let(_ v: let Vector2, by delta: let Vector2) -> Vector2 {   // let: immutable loan (default)
  (x: v.x + delta.x, y: v.y + delta.y)
}
fun offset_inout(_ target: inout Vector2, by delta: Vector2) {         // inout: exclusive mutable loan
  &target.x += delta.x
  &target.y += delta.y
}
fun offset_sink(_ base: sink Vector2, by delta: Vector2) -> Vector2 {  // sink: ownership transferred
  &base.x += delta.x
  &base.y += delta.y
  return base        // OK; base escapes here!
}
fun init_vector(_ target: set Vector2, x: sink Float64, y: sink Float64) {   // set: initialise uninitialised storage
  target = (x: x, y: y)
}
```

The checker rejects the aliasing that MVS forbids. The tour shows messages that propose the copy; these are the tour's texts, not what any compiler prints ([Hylo memory §17](./languages/hylo/memory.md#error-messages-what-the-docs-promise-vs-what-compilers-print)):

```hylo
// Hylo (real, from the language tour)
offset_inout(&v, by: v) // error: overlapping `inout` access to `v`;
                        // pass `v.copy()` as the second argument instead.
fun duplicate(_ v: Vector2) -> Vector2 {
  v // error: `v` cannot escape; return `v.copy()` instead.
}
```

Instead of returning references (which could be stored), Hylo **projects**: a `subscript` yields access to a part of a value for the duration of the caller's use, then resumes to finish. A projection cannot escape, so no lifetime annotations are needed.

```hylo
// Hylo (real, from the language tour, Subscripts)
subscript min(_ x: Int, _ y: Int): Int {
  print("enter")
  yield if x > y { y } else { x }
  print("leave")
}
```

In depth: [Hylo memory](./languages/hylo/memory.md), [Hylo type system](./languages/hylo/type-system.md), [Hylo overview](./languages/hylo/overview.md).

### 8.4 Mojo

Mojo (Modular; docs at version 1.3.0 on 2026-12-20) uses ownership with value semantics and Python-like syntax. Argument conventions are `imm` (immutable reference, default), `mut`, `var` (takes ownership), `ref` (mutability chosen by the caller), `out` (initialise) and `deinit`. `^` transfers ownership. Values are destroyed **ASAP**: at their last use, not at the end of scope. Non-owning types (`Pointer`, `Span`) carry an **origin**, a compile-time parameter naming the storage they borrow from, which plays the role of a Rust lifetime ([ownership docs](https://mojolang.org/docs/manual/values/ownership)).

```mojo
# Mojo (real, from the ownership docs)
def show_transfer():
    var list: List = [1, 2, 3]
    var list2 = list^
    print(list2)  # [1, 2, 3]
    # print(list)  # error: use of uninitialized value 'list'
```

Note the keyword churn: earlier Mojo versions called these `read`/`borrowed`, `inout`, `owned`. Fast-moving.

### 8.5 What MVS cannot express

No stored references means no object graphs with pointers between them. The workarounds:

| Need | Workaround in MVS |
| --- | --- |
| Graph, tree with parent pointers | Store nodes in an array, refer by index (§9.2) |
| Shared mutable state | A reference type (Swift `class`, RC'd), stepping outside MVS; Hylo has no reference types, only unsafe `Pointer` ([Hylo memory §8](./languages/hylo/memory.md#8-cyclic-and-shared-data)) |
| Long-lived view into a value | Projection (Hylo), scoped to a call; or a non-escaping `Span` or `Ref`/`MutableRef` (Swift 6.4), which may live in locals and in fields of `~Escapable` types past a call, though returning one from a user function still needs the experimental `@_lifetime` ([Swift memory §5](./languages/swift/memory.md#borrows-without-references-inout-borrowing-views)) |
| Avoid a large copy | `sink`/`consuming` to move instead, or CoW so copies are lazy |

### 8.6 The running programs

```swift
// Swift (sketch)
func bump(_ xs: inout [Int]) { for i in xs.indices { xs[i] += 1 } }   // in place if the buffer is unique, else CoW copies once
func bump(_ xs: consuming [Int]) -> [Int] { var ys = xs; for i in ys.indices { ys[i] += 1 }; return ys }
```

P2 cannot be expressed for values: `var r1 = a; var r2 = a` makes two independent copies, so writing through `r1` never shows through `r2`. With a `class`, P2 is allowed and RC'd.

---

## 9. Generational references and other runtime-checked safety

These techniques keep C-like freedom of aliasing and catch misuse when it happens, at a small cost per check.

### 9.1 Vale: generational references

In Vale, every object has one **owner** (which frees it, as in Rust), but any number of non-owning references may point to it, including mutable ones. A **generational reference** is a pointer plus the "generation" the object had when the reference was made. In the 2021 design each allocation slot stores a current generation, changed on every free; the shipped default backend uses `malloc`/`free`, increments the generation on free, gives each new allocation the next value of a global counter, and uses 32-bit generations by default ([Vale memory §3](./languages/vale/memory.md#what-the-shipped-compiler-actually-does)). Dereferencing compares the two; a mismatch means the object was freed, and the program halts instead of reading garbage ([Vale blog](https://verdagon.dev/blog/generational-references)).

```c
// Vale's mechanism, in C (real, from the generational references post)
struct Allocation { bool currentlyInUse; uint64_t currentGeneration; char allocationBytes[]; };
struct GenerationalReference { void* alloc; uint64_t rememberedGeneration; };

uint64_t currentGeneration = *(uint64_t*)((char*)genRef.alloc - 8);
assert(genRef.rememberedGeneration == currentGeneration);   // the post: Vale raises a segfault instead, "because it's faster"
```

The post's comment about segfaults describes `--fast_crash`; by default the shipped compiler prints "Tried dereferencing dangling reference! Exiting!" and exits with status 14. The post's benchmark (a terrain generator, comparing Vale against itself): unsafe 43.82 s, naive RC 54.90 s (+25.29%), generational references 48.57 s (+10.84%). Single benchmark, self-reported, from 2021, with every object on the heap and an allocator that never released memory, so it measures Vale modes against each other, not Vale's overhead ([Vale memory §16](./languages/vale/memory.md#16-performance-evidence)). **Region borrowing** elides checks: inside a `pure` function the compiler knows no pre-existing data changes, so arguments need no checks; "pre-checking" turns 200 checks in a loop into one.

The **linear-aliasing model** is Vale's name for the overall design: single ownership, linear style where you want to remove checks, and generational references wherever you want aliasing ([vale.dev](https://vale.dev/linear-aliasing-model)). Structs get an automatic `drop` by default (affine, with RAII); linearity is opt-in per struct ([Vale memory §6](./languages/vale/memory.md#6-linearity-affinity-uniqueness-in-the-types)).

**Status (2026-12-20):** Vale is no longer developed; its last release was 0.2 (2022). Its author announced **Valen** in September 2026, a systems language with direct Rust interop that "uses group borrowing (purely compile-time memory safety) instead of generational references + region borrowing"; "Generational references are temporarily disabled, hopefully coming back soon" ([post](https://verdagon.dev/blog/golden-spike-reviving-vale-valen)). **Group borrowing** is a design by Nick Smith, proposed for Mojo, that allows several mutable references into the same group of objects and invalidates references into a child group when its parent is modified; it is not stable in any released language as far as I could verify, but it is implemented, unreleased, in the Valen prototype (except for closures), which plans to add generational references and RC back on top ([Vale memory §20](./languages/vale/memory.md#20-the-successor-valens-group-borrowing)).

In depth: [Vale memory](./languages/vale/memory.md), [Vale's successor](./languages/vale/successor.md).

### 9.2 Slot maps and generational indices

The same idea, as a library. Store objects in an array; hand out **keys** = (index, version). Removing an element bumps the slot's version, so a stale key no longer matches. This is how game engines and Entity-Component-System (ECS) frameworks build graphs in Rust without `Rc`.

```rust
// Rust, slotmap crate (real, from the crate docs)
let mut sm = SlotMap::new();
let foo = sm.insert("foo");  // Key generated on insert.
let bar = sm.insert("bar");
sm.remove(bar);
let reuse = sm.insert("reuse");  // Space from bar reused.
assert_eq!(sm.contains_key(bar), false);  // After deletion a key stays invalid.
```

A stale key returns `None` instead of trapping. Cost: an index lookup plus a version compare per access, and all objects of one kind live in one array. This is the standard answer to "MVS / ownership cannot do graphs" ([§8.5](#85-what-mvs-cannot-express), [§6.9](#69-what-a-borrow-checker-costs)).

### 9.3 Runtime borrow flags (`RefCell`)

`RefCell<T>` stores a counter: positive = number of active shared borrows, −1 = one mutable borrow. `borrow()` and `borrow_mut()` check and update it, and panic on conflict (§6.6). The borrow rules are the compiler's, enforced at run time.

### 9.4 Hardware: CHERI and memory tagging

**CHERI** replaces pointers with 128-bit hardware **capabilities** carrying bounds and permissions, checked on every access; out-of-bounds access traps, and temporal safety (use-after-free) needs a revocation sweep from the OS. Arm's Morello is a prototype board. **Memory tagging (MTE)** gives every 16-byte granule and every pointer a small tag (4 bits); a mismatch traps. It catches use-after-free and overflows *probabilistically* (a 1-in-16 chance of a matching stale tag). A December 2026 study of databases measured CHERI overheads of 27–36% on reads and up to 150% on inserts, and up to 66% more memory for pointer-heavy data ([arXiv 2610.11525](https://arxiv.org/abs/2610.11525)). These protect unsafe code (C, FFI, a runtime written in C); they are not a language memory model.

### 9.5 Fil-C

Fil-C is a memory-safe implementation of C and C++ that "relies on a combination of concurrent garbage collection and invisible capabilities"; "All memory safety errors are caught as Fil-C panics", and there is no `unsafe` escape ([fil-c.org](https://fil-c.org/)). It shows the other direction: retrofit safety onto existing C by adding a GC and checks, rather than changing the language.

---

## 10. Modes on a GC: OxCaml

OxCaml is Jane Street's branch of OCaml. It keeps OCaml's tracing GC and adds **modes**: properties of a *use* of a value rather than of its type, checked at compile time with no run-time tags. A mode annotation is written `@ mode`. Each axis has a "legacy" default equal to ordinary OCaml, so unannotated code is unchanged ([intro](https://oxcaml.org/documentation/modes/intro/)).

| Axis | Past or future | Modes (default first) | Gives |
| --- | --- | --- | --- |
| Locality | future | `global`, `local` | Stack allocation: a `local` value cannot escape its region |
| Uniqueness | past | `aliased`, `unique` | "Only one reference exists": safe to free or (eventually) overwrite |
| Linearity | future | `many`, `once` | A `once` value (e.g. a closure) may be used at most once |
| Contention | past | `uncontended`, `shared`, `corrupted`, `contended` | Whether another thread may be reading/writing it |
| Portability | future | `nonportable`, `shareable`, `corruptible`, `portable` | Whether it may be sent to another thread |

Plus newer axes (yielding, forkable, visibility, statefulness), a `staticity` axis (`static`/`dynamic`, Alpha) and the kind-only `externality` axis ([OxCaml modes](./languages/oxcaml/modes.md#the-axes)). "Past" axes record what has happened to a value; "future" axes restrict what may happen ([§5.2](#52-uniqueness-types-vs-linear-types-clean)).

Locality is the memory-relevant one today: `stack_` forces a stack allocation, and the compiler rejects escapes.

```ocaml
(* OxCaml (real, from the stack allocation docs) *)
let foo () =
  let thing = stack_ { foo; bar } in
  thing
  ^^^^^
Error: This value escapes its region
```

Without `stack_`, the compiler stack-allocates when it can and silently falls back to the heap otherwise. Uniqueness and linearity interlock: a closure that consumes a unique value must be `once`.

```ocaml
(* OxCaml (real, from the uniqueness docs) *)
val free : t @ unique -> unit
let delay_free : t @ unique -> (unit -> unit) @ once = fun t -> fun () -> free t
```

Two findings: the uniqueness docs state that **in-place overwriting of unique values "hasn't been implemented yet"** (as of 2026-12-19 it type-checks under `-extension overwriting`, Alpha, and fails in code generation; [OxCaml memory §5](./languages/oxcaml/memory.md#in-place-update-of-immutable-values-designed-not-implemented-oxcaml--alpha)), so uniqueness in OxCaml currently serves APIs (safe `free`, safe resource handles), not FBIP-style reuse. And data-race freedom comes from portability + contention: a spawned function (the Tarides post's `Multicore.spawn`; the OxCaml docs show `Parallel.fork_join2`, and `Multicore.spawn` was not found there, so this name is **unverified**) must be `portable`, and a `contended` value cannot be read or written without synchronisation ([Tarides, July 2026](https://tarides.com/blog/2026-07-15-exploring-static-data-race-freedom-in-oxcaml/), [OxCaml memory §11](./languages/oxcaml/memory.md#11-concurrency)). Ship is built on OxCaml-style modes ([Ship page](./languages/ship/type-system.md#modes)).

In depth: [OxCaml memory](./languages/oxcaml/memory.md), [OxCaml modes and kinds](./languages/oxcaml/modes.md), [OxCaml effects](./languages/oxcaml/effects.md).

**OCaml 5 effects.** OCaml 5's effect handlers capture continuations that must be resumed "exactly once": a second resume raises `Continuation_already_resumed`; a continuation never resumed leaks its fiber's memory and any resources it holds, and "OCaml does not support multi-shot continuations" ([manual](https://ocaml.org/manual/5.3/effects.html)). On a GC, one-shot is still a choice: it avoids copying stacks and protects linear resources.

**Scala capture checking**, in one paragraph: Scala 3 has an experimental extension where a type carries the set of capabilities its values may capture (`A^{fs}` = an `A` that may hold the capability `fs`), so the compiler can stop a file handle or an exception capability from escaping its scope inside a closure. It is reachability tracking on a GC, the same goal as OxCaml's `local`. See the [Scala 3 page](./languages/scala3/memory.md).

---

## 11. Interaction nets

An **interaction net** is a graph of nodes connected by wires, computed by rewriting pairs of connected nodes. Every wire connects exactly two ports, so every value has exactly one consumer: every use is explicit by construction. Because erasers may drop a value, the model is affine (at most once), not strictly linear. Copying is an explicit duplicator node (δ) that clones a structure node by node; discarding is an explicit eraser node (ε) that frees it node by node. Memory is freed by the rewrite that consumes it, so no GC and no counts are needed.

```
 γ●━●ε  ⟹  ε on each aux       (erasing a node frees it and propagates)
 γ●━●δ  ⟹  δ δ over γ γ        (copying is lazy, one node at a time)
```

The costs (per-core overhead, the duplicate-a-duplicator hazard, awkward multi-shot) and the evidence for and against are in [perspectives/runtime.md §3](./perspectives/runtime.md#3-interaction-nets-in-depth) and the [Vine](./languages/vine/memory.md) and [Bend 2](./languages/bend2/memory.md) pages.

---

## 12. Second-order consequences

A memory model decides more than memory. These tables compare what each technique implies for the features a language actually needs. Cells marked *(assessment)* are this page's reasoning, not a cited claim.

### 12.1 Closures

A closure is a function plus the variables it captured. Three questions: what does it capture (copy, move, borrow, count), may it be called twice, and may it escape the scope that created it?

| Technique | Captures by | Call twice? | Escape? | Source / example |
| --- | --- | --- | --- | --- |
| Tracing GC | Reference (GC'd environment) | Yes | Yes | JS, OCaml |
| RC (Koka, Lean, Swift) | Counted reference: capturing dups | Yes; each call dups captures it uses | Yes | Swift `[weak self]` to break closure cycles |
| FP² `fip` | Only top-level functions allowed as arguments in the calculus; Koka accepts borrowed function parameters (`^f`) | — | — | FP² §1.3; [Koka memory §6](./languages/koka/memory.md#what-fip-checks-concretely) |
| Linear / affine values | Capturing a linear value makes the closure linear | Only if no linear captures | Yes | Linear Haskell; Bend 2: "closures ... Never [shared]" |
| Rust | Borrow (`Fn`/`FnMut`) or move (`move`, `FnOnce`) | `FnOnce` once; `Fn` many; `FnMut` many, exclusively | Only `move` closures without borrows (`'static`) | Rust reference |
| OxCaml | Closure capturing a `unique` value is `once`; capturing a `local` value is `local` | `many` only | Not if `local` | §10 |
| MVS (Swift) | `let`s and capture-list entries are copied; `var`s are captured by reference (a shared, counted heap box once the closure escapes) | Yes | Yes; mutations through the box are visible both ways; exclusivity checked at run time for captured `var`s | §8.1, [Swift memory §7](./languages/swift/memory.md#7-closures) |
| MVS (Hylo) | Implicit captures are `let`/`inout` projections, not copies; owning captures are `sink` entries in an explicit list | Yes; a closure that mutates its state is `inout` | Not past the captured binding, unless all captures are `sink`; exclusivity of captures checked at compile time | [Hylo memory §7](./languages/hylo/memory.md#7-closures) |
| C# `ref struct` | Cannot be captured at all | — | — | [C# page](./languages/csharp/runtime.md) |
| Regions | Closure is allocated in a region; cannot outlive it | Yes | Not past its region | Cyclone, OxCaml `local` |
| Nets | Copying a closure copies its δ nodes | Hazardous (labels) | Yes | runtime.md §3.4 |

### 12.2 Algebraic effects and continuations

An effect handler receives the **continuation** ("the rest of the computation") and may resume it zero times, once (**one-shot**), or more than once (**multi-shot**: backtracking search, probabilistic programs, nondeterminism). Multi-shot means everything the continuation captured is used once per resumption, which collides with any "use once" discipline.

| Technique | One-shot | Multi-shot | Linear resources in a continuation | Source |
| --- | --- | --- | --- | --- |
| Tracing GC (OCaml 5) | Yes; fibers on the GC heap | Not supported, by choice: cost of copying stacks and danger to linear resources | Never resuming leaks the fiber and its resources | [OCaml manual](https://ocaml.org/manual/5.3/effects.html) |
| RC (Koka) | Yes | Yes: resumption is a counted value (in the C runtime a composed chain of frame closures, dup'd frame by frame only when shared); resuming twice dups what it holds; since 2026, calling a resumption after its clause returned without resuming is a fatal error | Not tracked | [Koka memory §10](./languages/koka/memory.md#10-effects-continuations-and-async) |
| RC + stacks (Effekt, LLVM backend) | Constant-time capture and resume | Checks the continuation's count before resuming and copies the stack only when shared; re-entrant resumption aborts at run time | Not tracked | "Multiple Resumptions and Local Mutable State, Directly" (ICFP 2025); [Effekt memory §10](./languages/effekt/memory.md#10-effects-continuations-and-async) |
| Linear types | Sound | Unsound unless the type system tracks **control-flow linearity** (whether an operation's continuation may run more than once) | "Soundly Handling Linearity" (POPL 2024) fixed a soundness bug in Links where a multi-shot handler duplicated a linear channel; the fix is opt-in (`--track-control-flow-linearity`, off by default), and the paper's annotation-free variant is not implemented ([Links memory §10](./languages/links/memory.md#10-effects-continuations-and-async)) | [arXiv 2307.09383](https://arxiv.org/abs/2307.09383) |
| Affine types + effects | — | — | "Affect: An Affine Type and Effect System" (POPL 2025) | [ACM](https://dl.acm.org/doi/10.1145/3704841) |
| Rust | No handlers; async/generators are one-shot state machines | Would require `Clone` of all captured state *(assessment)* | — | — |
| Wasm stack switching | Continuations are "single-shot or linear"; second resume traps | No | — | [explainer](https://github.com/WebAssembly/stack-switching/blob/main/proposals/stack-switching/Explainer.md); phase 3 per a secondary source (unverified) |
| Unison | Affine handlers run without capturing a continuation, in both the interpreter and the JIT | Multi-shot exits to the interpreter | — | [runtime.md §12.6](./perspectives/runtime.md#126-multi-shot-continuations-vs-native-speed) |
| Nets | Natural (a continuation is a wire) | Copies δs: dup hazard | Every use explicit (affine: erasers may drop) | runtime.md §3.3 |

The pattern: one-shot is cheap everywhere and compatible with every model; multi-shot needs either a GC/RC to share captured values, or a type system that knows which continuations may be resumed twice ([open question 11](./design.md#open-question-11-continuations)).

### 12.3 Async, fibers and cancellation

| Technique | Suspended task holds | Cancellation | Notes |
| --- | --- | --- | --- |
| Tracing GC (JS, Go, Java virtual threads) | A GC'd stack or promise chain | Cooperative (abort signal, interruption); resources need `finally` | Effect's fibers are this |
| RC (Swift) | RC'd task with its captures | Cooperative `Task.cancel()` | `Sendable` checking for captures |
| Rust | Self-referential future (needs `Pin`) | Drop the future; no async drop | §6.8 |
| Linear types | A linear resource across a suspension must be consumed on every path, including cancellation | Cancellation must run a handler that consumes it *(assessment)* | Same issue as dropping a continuation (§12.2) |
| Regions | A task must not outlive the region it borrows | Structured concurrency (scoped tasks) fits *(assessment)* | Rust scoped threads; Swift `withTaskGroup` |

### 12.4 Cyclic data and graphs

| Technique | Doubly linked list / parent pointers / graph |
| --- | --- |
| Tracing GC | Just works |
| RC | Leaks unless weak back-edges or a cycle collector |
| Immutable + eager (Koka, Lean) | Cannot be built from immutable data; needs mutable refs (then leaks) or indices |
| Linear / affine | Cannot be built directly (a node would be reachable twice); indices or an RC/GC island |
| Rust ownership | `Rc` + `Weak` + `RefCell`, indices (slot map), arenas with `&'a` links, or `unsafe` |
| Regions / arenas | Easy within one region: free everything at once |
| MVS | Indices into an array |
| Generational refs (Vale) | Owner tree + non-owning refs for back-edges: natural |
| Nets | Circular wires possible; a cycle with no active pair is a deadlock visible only as unfreed memory |

### 12.5 Persistent immutable data and structural sharing

A **persistent** data structure keeps old versions valid after an "update" by sharing unchanged parts between versions (a map with 1M entries and an updated copy share all but ~log n nodes). This is the default style in functional languages and in effect's `HashMap`.

| Technique | Structural sharing |
| --- | --- |
| Tracing GC | Free |
| RC | Works: immutable data cannot form cycles; each shared node is counted; FBIP copies only the shared spine and mutates the rest |
| Linear / unique | Sharing is the opposite of uniqueness: needs an unrestricted (RC/GC) layer for shared versions |
| Rust | `Rc`/`Arc`-based crates (`im`, `rpds`); `Arc::make_mut` is CoW |
| MVS | CoW at each node (Swift collections) |
| Regions | Versions must share a region, or be copied when one dies |
| Nets | Sharing is a lazy δ; copying happens node by node on demand |

### 12.6 Concurrency and data-race freedom

| Technique | Data-race freedom | Mechanism |
| --- | --- | --- |
| Tracing GC (Java, Go, JS) | No (JS avoids it by having no shared memory between workers except `SharedArrayBuffer`) | Memory-safe races; locks by convention |
| RC | No by itself; atomic counts needed | Koka/Lean mark thread-shared objects; Swift 6 adds `Sendable` + actors |
| Uniqueness / linear | A unique value can move between threads safely | Clean, OxCaml `unique` |
| Rust | Yes | `Send`/`Sync` + aliasing XOR mutation |
| Pony | Yes | Reference capabilities (`iso`, `val`) between actors |
| OxCaml | Yes (opt-in) | Portability + contention modes |
| MVS | Yes for values | No shared references; classes need `Sendable`/locks |
| Share-nothing isolation (Erlang, Elixir) | Yes, on all language values | A tracing GC per process plus copy-on-send; no type discipline ([Elixir memory §11](./languages/elixir/memory.md#11-concurrency)) |

### 12.7 FFI

| Technique | Calling C | C calling back / holding pointers |
| --- | --- | --- |
| Tracing GC | Objects may move: pin them or copy; C must not keep GC pointers without registering roots | Handles / global roots |
| RC | Pass and the callee may `retain`; C must follow the count protocol | Manual `retain`/`release` (Swift `Unmanaged`) |
| Ownership (Rust) | Raw pointers in `unsafe`; `Box::into_raw` / `from_raw` transfer ownership across | `unsafe`; lifetimes are not checked across the boundary |
| Linear / ATS | Give C functions linear types (ATS views) to make C APIs safe | ATS calls C directly, no boxing |
| Regions / arenas | Arena pointers are plain C pointers | Must not outlive the arena |

### 12.8 Compiling to JavaScript or WasmGC

The host provides a tracing GC. Every other technique must decide what it becomes there.

| Technique | On JS / WasmGC | Precedent |
| --- | --- | --- |
| Tracing GC | Native fit | Kotlin/Wasm, Dart, OCaml (`wasm_of_ocaml`) target WasmGC |
| RC with reuse | Drop the counts and use the host GC: semantics preserved, **in-place reuse lost** (every update allocates). Or keep a count field on JS objects to keep reuse: costs a field and a write per copy, and any reference held by JS code must count as "shared forever" *(assessment)* | Koka: Perceus lives in `src/Backend/C/` only (Parc, ParcReuse), so its JS backend relies on the JS GC (confirmed from the call graph: the Parc passes are reached only from `codeGenC`; [Koka memory §15](./languages/koka/memory.md#15-other-targets)) |
| Uniqueness / linear types | Degrades best: uniqueness is static, so a unique array can be **mutated in place** in plain JS with no counts; linearity is erased *(assessment)* | Linear Haskell and Idris 2 already run on GC'd back ends with linearity erased |
| Rust ownership | Compiles to Wasm **linear memory** with its own allocator; JS values are held through handles; the host GC never traces Rust objects, but by default `wasm-bindgen` registers exported Rust objects with a `FinalizationRegistry`, so a JS wrapper's death frees the Rust object (cycles through both heaps leak) | Rust→Wasm (`wasm-bindgen`) ([Rust memory §15](./languages/rust/memory.md#15-other-targets)) |
| MVS + CoW | CoW needs a uniqueness test: keep RC'd buffers in linear memory (Swift on Wasm) or emulate counts on JS objects | Swift's Wasm SDK uses linear memory (its stdlib is built on wasi-libc's `malloc`); no WasmGC backend is documented ([Swift memory §15](./languages/swift/memory.md#15-other-targets)) |
| GC language not using WasmGC | Ships its own GC inside linear memory, with a shadow stack because Wasm stacks cannot be scanned | Go `GOOS=js GOARCH=wasm` |
| Regions / arenas | An arena is a typed array or `ArrayBuffer`; or simply let the host GC collect | — |
| Effects | One-shot: JS generators, CPS, or Wasm stack switching (when shipped); multi-shot needs CPS or copying | Effekt's JS backend uses CPS (trampolined) and restores mutable state under multi-shot resumption with snapshottable arenas ([Effekt memory §15](./languages/effekt/memory.md#15-other-targets)); Koka's current JS backend uses the same evidence-passing monadic translation as its C backend (selective CPS was its 2017 v1 backend; [Koka memory §15](./languages/koka/memory.md#15-other-targets)) |

The asymmetry worth noticing: **static** guarantees (uniqueness, linearity, ownership) survive translation to a GC'd host for free, because they only remove possibilities. **Dynamic** optimisations that depend on counts (FBIP reuse, CoW) either cost extra on JS or are lost ([runtime.md §12.7](./perspectives/runtime.md#127-rc-on-js)).

### 12.9 Closure serialization

Shipping a closure to another machine (a Lambda, a Worker) means sending its code identity plus its captured values ([design.md §8.2](./design.md#82-closure-serialization), [runtime.md §9](./perspectives/runtime.md#9-serialization-of-values-and-closures)).

| Technique | What serialization needs | What breaks |
| --- | --- | --- |
| Tracing GC | Walk the capture graph; preserve or lose sharing; identity (`===`) does not survive | Hidden captures (`this`, a whole enclosing scope) drag in large graphs; Spark's "closure cleaner" exists for this |
| RC | Same walk; counts are rebuilt on the receiver | Weak refs and mutable `ref` cells have no meaning remotely |
| Linear / affine | Sending a linear capture is a **move**: the local copy must be destroyed so the resource exists once | A capability duplicated into two shipped closures is a type error, which is what "`cap` never captured" wants *(assessment)* |
| Rust ownership | A `move` closure owning `Serialize` captures could be shipped; borrowed captures cannot (they point into the sender's stack). Rust has no built-in closure serialization | — |
| Regions | Captures pointing into a region are only valid while it lives: copy out first | — |
| Static pointers | Code by name + serializable environment; in GHC the key is valid only between processes launched from the same program binary, and since GHC 10.0 the free variables of `static e` must be top-level ([Haskell metaprogramming §8](./languages/haskell/metaprogramming.md#8-closures-that-cross-machines-staticpointers)) | GHC `StaticPointers` (Cloud Haskell); Unison by content hash |

### 12.10 Formal verification

**Separation logic** (Reynolds, O'Hearn, ~2001) is a logic for programs with pointers. Its key connective, the **separating conjunction** `P * Q`, means "P holds for one part of the heap and Q for a disjoint part". Its **frame rule** says a function that only touches the part described by P cannot affect the rest, so proofs stay local. Ownership types give this disjointness for free.

| Tool / result | What it uses | Effect on proofs |
| --- | --- | --- |
| **RustBelt** (Jung et al., POPL 2018) | Iris separation logic in Coq | Proves sound **λRust**, a core calculus modelling a fragment of Rust's type system, including unsafe libraries (`Rc`, `RefCell`, `Arc`, `Mutex`), under a sequentially consistent memory model; *RustBelt Meets Relaxed Memory* (POPL 2020) moved to relaxed memory and found a real data race in `Arc::get_mut`, since fixed ([Rocq memory §11](./languages/rocq/memory.md#11-concurrency)) |
| **Prusti** (ETH) | Rust's ownership encoded into the Viper verifier | User writes pre/postconditions; aliasing facts come from types |
| **Creusot** (Inria) | **Prophecies** for `&mut`: `*x` is the current value, `^x` the value when the borrow ends | A mutable borrow becomes a pair of values: pure, SMT-friendly |
| **RustHornBelt** (PLDI 2022) | Proves the prophecy encoding sound | — |
| **Verus** (CMU/MSR) | Rust + SMT; linear "tracked" ghost permissions for unsafe pointers | Fast SMT proofs of systems code |
| **Aeneas** (ICFP 2022) | Translates safe Rust to a pure functional program (Lean, Coq, F*, HOL4); a `&mut` call becomes a forward function plus a **backward function** returning the updated value | Proofs about Rust become proofs about pure Lean functions |

```rust
// Creusot style (sketch; exact syntax differs between versions)
#[ensures(^x == *x + 1)]          // the final value of the borrow is the initial value plus one
fn incr(x: &mut u32) { *x += 1 }
```

Why ownership helps a prover: if `&mut` guarantees nothing else can see the value during the call, the prover can model the call as "take a value, return a new value", with no heap and no aliasing case analysis. A GC language with unrestricted sharing forces every proof about mutation to reason about every possible alias. Pure functional code (Lean, Koka without `ref`) gets the same benefit by having no mutation at all; FBIP then recovers in-place execution without changing the proof. The tools above are research or Rust-specific; SPARK has used ownership for exactly this purpose in an industrial tool since SPARK Pro 20.1 (2020), explicitly to avoid a heap model ([SPARK memory §19](./languages/spark/memory.md#19-takeaways-as-options)).

### 12.11 Dependent types and linearity

| Question | Answer from the sources |
| --- | --- |
| Can a linear variable appear in a type? | Yes in QTT: types are checked at quantity 0, so mentioning it there is not a use (§5.4) |
| How are proofs and indices erased? | QTT: quantity `0`. Lean: anything in `Prop`. ATS: everything left of `\|`, plus static arguments in `{…}`, `prval` bindings, `prfun` calls and view changes ([ATS memory §14](./languages/ats/memory.md#14-proofs-and-erasure)). Agda: `@0`, irrelevance (`.`), `Prop` (`--prop`), and automatic forcing/erasable-type analysis ([Agda memory §14](./languages/agda/memory.md#14-proofs-and-erasure)) |
| Can you match on an erased value? | Only when another argument determines it (Idris 2 `SBool` example) |
| Does linearity remove the GC? | Not through linear types in any shipping language with full dependent types: Idris 2's default backend runs on Chez's GC (its RefC backend reference-counts, with linearity erased); "using linearity for memory management" is an open question in its docs. ATS2, whose indices come from a separate decidable static language, runs linear code with no GC at all ([ATS memory §16](./languages/ats/memory.md#16-performance-evidence)). F*'s Pulse tier removes the GC for low-level code, but with separation-logic ownership proved per program, not linear types ([F* memory](./languages/fstar/memory.md#3-who-frees-and-when)) |
| Proof of memory safety as a value? | ATS views: a linear proof term `a @ l` is ownership of `l`, erased at run time |
| One discipline or several? | Granule: grades from any semiring (counts, security levels); Bend 2: `-` / affine / `+` per binder |

---

## 13. Decision map

The questions a designer has to answer, as open options with the cost of each from the sources above.

**Q1. Static or runtime?** Who proves a value is safe to free or mutate: the compiler (linear/affine/unique types, ownership, regions, MVS) or the run time (GC, RC, generational checks, `RefCell`)? Static costs annotations and rejected programs; runtime costs CPU, memory, and invisible performance cliffs (one stray reference copies a whole map). Mixed designs exist: Rust (static by default, `Rc<RefCell>` as runtime escape), Koka (runtime RC, optional static `fip` checks), OxCaml (GC, optional static modes).

**Q2. The default for an ordinary value: copy, move, or share?**

```
copy   (MVS: Swift, Hylo)       let b = a   // independent value; CoW makes it cheap
move   (Rust, Mojo, Austral)    let b = a   // a is gone
share  (GC, RC: JS, Koka, Lean) let b = a   // two names, one object
```

Copy forbids stored references; move forbids using `a` again; share needs GC or RC underneath.

**Q3. Who annotates?** Nobody (GC, Perceus with borrow inference, Lobster), the library author (Linear Haskell arrows, `fip`), or everyone (Rust lifetimes, Austral regions, Idris quantities on every binder that is not default). Inference across module boundaries is the hard part: Koka's borrow inference "does not work cross-module".

**Q4. What happens to closures?** Allowed to capture anything and be called many times (GC/RC), or restricted (affine closures in Bend 2, `once` in OxCaml, `FnOnce` in Rust, no closure arguments in `fip`)? Every GC-free model restricts closures somewhere (§12.1).

**Q5. What happens to continuations?** One-shot only (cheap everywhere, compatible with linear resources), or multi-shot (needs RC/GC to share captures, or control-flow linearity in the types) (§12.2)?

**Q6. What happens on JS?** Static disciplines erase cleanly; count-based reuse is lost or emulated; a GC language maps natively (§12.8).

**Q7. What happens to proofs?** Erasure (quantity 0 or `Prop`) is needed regardless; ownership makes proofs about mutation local (§12.10).

### 13.1 Summary table

Judgements in this table are this page's assessment, summarising the sections cited.

| Technique | Native without a GC? | Annotation burden | Handles cycles? | Multi-shot continuations? | Maps to JS? |
| --- | --- | --- | --- | --- | --- |
| Tracing GC (§3) | No: needs a collector, stack maps, barriers | None | Yes | Yes | Natively |
| Naive / Swift ARC (§4.1–4.3) | Yes | Low (`weak`) | No: weak refs or cycle collector | Yes (dup captures) | Yes, counts redundant |
| Perceus / FBIP (§4.4–4.5) | Yes | None; optional `^`, `fip` | Immutable data cannot cycle; mutable refs leak | Yes (Koka) | Semantics yes, in-place reuse lost (Koka JS) |
| Compile-time RC (Lobster) (§4.6) | Yes | Low | Reported at exit | — | — |
| Uniqueness types (§5.2) | Yes, for the unique part | Medium | Shared part needs RC/GC | Breaks uniqueness of captures | Very well: static, mutate in place |
| Linear types / QTT (§5.3–5.4) | Yes, for the linear part | Medium–high | Cannot build cycles linearly | Unsound unless control-flow linearity is tracked | Very well: erased |
| Ownership + borrows (§6) | Yes | High (lifetimes, restructuring) | No: `Rc`+`Weak`, indices, arenas | No handlers; would need `Clone` | Via Wasm linear memory |
| Regions / arenas (§7) | Yes | Low (arenas, unchecked) to high (Cyclone) | Yes, inside a region | Continuation cannot outlive its region | Arena = buffer, or host GC |
| Mutable value semantics (§8) | Yes (RC only for CoW buffers in Swift; none in Hylo or P) | Low–medium (`inout`, `sink`) | No stored refs: indices | Values copy; `inout` across resumption unclear | Needs count emulation for CoW |
| Generational refs (§9.1) | Yes | Low | Yes (non-owning back-edges) | Unknown | Checks redundant on a GC |
| Modes on a GC (§10) | No (GC underneath) | Opt-in | Yes | One-shot (OCaml 5) | Modes erase; `wasm_of_ocaml` exists |
| Interaction nets (§11) | Yes | Low (dup/erase implicit) | Wires can cycle; vicious circles deadlock | Hazardous (δ copies) | No backend; an interpreter would be slow |

---

## Glossary

| Term | One line | Section |
| --- | --- | --- |
| Affine | A value may be used at most once (dropping allowed) | [§5](#5-substructural-types) |
| Arena | Region managed by hand: bump-allocate, free everything at once | [§7.3](#73-arenas-manual-regions) |
| ARC / ORC | Automatic RC (Swift, Nim); ORC adds a cycle collector (Nim) | [§4.6](#46-other-optimised-rc-designs) |
| Atomic RC | Counts updated with atomic instructions so threads can share | [§4.2](#42-atomic-vs-non-atomic-counts) |
| Biased RC | Owner thread uses plain count ops, others atomic | [§4.2](#42-atomic-vs-non-atomic-counts) |
| Boxing | Putting a value on the heap behind a pointer | [§2.3](#23-boxing) |
| Borrow | Temporary reference that does not take ownership | [§6.2](#62-shared-and-mutable-borrows) |
| Borrow inference | Compiler decides which parameters need no count | [§4.4](#44-perceus-precise-optimised-rc-koka) |
| Bump allocation | Allocate by advancing a pointer | [§3.2](#32-copying-collection-and-bump-allocation) |
| CHERI / MTE | Hardware capabilities / pointer tags that trap on misuse | [§9.4](#94-hardware-cheri-and-memory-tagging) |
| Conservative GC | Treats anything that looks like a pointer as one; needs no stack maps | [§3.5](#35-what-a-gc-needs-from-the-compiler) |
| Control-flow linearity | Whether a continuation may run more than once | [§12.2](#122-algebraic-effects-and-continuations) |
| Copy-on-write (CoW) | Share until the first mutation, then copy if shared | [§8.1](#81-swift-copy-on-write-inout-exclusivity) |
| Drop / dup | Decrement / increment a reference count (Perceus) | [§4.4](#44-perceus-precise-optimised-rc-koka) |
| Drop specialisation | Inline a drop after a match to avoid touching child counts | [§4.4](#44-perceus-precise-optimised-rc-koka) |
| Erasure (quantity 0) | Value exists for the type checker only | [§5.4](#54-idris-2-quantitative-type-theory) |
| Escape analysis | Decide whether an object outlives its creating function | [§2.4](#24-escape-analysis) |
| Exclusivity (law of) | No access may overlap a modifying access (Swift) | [§8.1](#81-swift-copy-on-write-inout-exclusivity) |
| FBIP | Functional but in-place: pure code that reuses unique memory | [§4.4](#44-perceus-precise-optimised-rc-koka) |
| `fip` / FP² | Checked guarantee of no allocation, constant stack | [§4.5](#45-fp2-guaranteed-fully-in-place-functions) |
| Generational GC | Collect young objects often, old ones rarely | [§3.3](#33-generational-collection-and-write-barriers) |
| Generational reference | Pointer + remembered generation, checked on dereference | [§9.1](#91-vale-generational-references) |
| Graded modality | Box `a [r]` with a usage grade from an algebra | [§5.5](#55-granule-graded-modalities) |
| Group borrowing | Several mutable refs into a group; invalidated when the parent changes | [§9.1](#91-vale-generational-references) |
| Leak | Unreachable (or unneeded) memory never freed | [§1](#1-the-problem) |
| Lifetime | Compiler's name for the span in which a borrow is valid | [§6.3](#63-lifetimes-and-elision) |
| Linear | A value must be used exactly once | [§5](#5-substructural-types) |
| Mark-sweep | Mark reachable objects, free the rest | [§3.1](#31-mark-sweep) |
| Mode | Property of a use of a value, checked statically (OxCaml) | [§10](#10-modes-on-a-gc-oxcaml) |
| Mutable value semantics | Values only, mutation allowed, no stored references | [§8](#8-mutable-value-semantics) |
| NLL / Polonius | Rust's current / next borrow checker | [§6.4](#64-nll-and-polonius) |
| One-shot / multi-shot | A continuation resumed at most once / possibly many times | [§12.2](#122-algebraic-effects-and-continuations) |
| Ownership | Exactly one owner frees each value | [§6](#6-ownership-and-borrowing-rust) |
| Pause | Time the program is stopped for the GC | [§3.4](#34-concurrent-collection-read-barriers-pauses) |
| Perceus | Precise RC with reuse (Koka) | [§4.4](#44-perceus-precise-optimised-rc-koka) |
| `Pin` | Promise that a value will not move again (Rust) | [§6.8](#68-why-async-and-borrows-are-hard) |
| Projection | Scoped access to part of a value instead of a reference (Hylo) | [§8.3](#83-hylo-four-parameter-conventions-and-projections) |
| Prophecy | The final value of a `&mut` borrow, as a logical variable | [§12.10](#1210-formal-verification) |
| QTT | Quantitative type theory: quantities 0 / 1 / ω on binders | [§5.4](#54-idris-2-quantitative-type-theory) |
| Read / write barrier | Code emitted on pointer loads / stores for the GC | [§3.3](#33-generational-collection-and-write-barriers) |
| Reference capability | What aliases a reference permits (Pony `iso`, `val`, …) | [§7.5](#75-reference-capabilities-pony-and-verona) |
| Reference counting (RC) | Count pointers per object; free at zero | [§4](#4-reference-counting) |
| Region | Memory freed all at once; pointers may not outlive it | [§7](#7-regions) |
| Reuse token | Address of a freed cell kept to build the next one in place | [§4.5](#45-fp2-guaranteed-fully-in-place-functions) |
| Safepoint | Point where a thread may stop for the GC | [§3.5](#35-what-a-gc-needs-from-the-compiler) |
| `Send` / `Sync` | Rust markers: may move to / be shared across threads | [§6.7](#67-send-and-sync-data-race-freedom) |
| Separation logic | Logic where `P * Q` describes disjoint heap parts | [§12.10](#1210-formal-verification) |
| Slot map | Array + versioned keys; stale keys return nothing | [§9.2](#92-slot-maps-and-generational-indices) |
| Stack map | Table of which stack slots hold pointers, for a precise GC | [§3.5](#35-what-a-gc-needs-from-the-compiler) |
| Structural sharing | Versions of a persistent structure share unchanged parts | [§12.5](#125-persistent-immutable-data-and-structural-sharing) |
| Substructural | Type system dropping weakening, contraction or exchange | [§5](#5-substructural-types) |
| Uniqueness | No other reference to this value exists now | [§5.2](#52-uniqueness-types-vs-linear-types-clean) |
| View (ATS) | Linear proof that a location holds a value | [§5.6](#56-ats-linear-proofs-of-ownership) |
| Weak reference | Pointer that does not keep its target alive | [§4.3](#43-cycles-and-weak-references) |

---

## Sources

Read on or before 2026-12-20. Each line says what the source was used for.

**Tracing GC**
- Go 1.26 release notes, https://go.dev/doc/go1.26 — Green Tea GC default, 10–40% claim.
- JEP 474, https://openjdk.org/jeps/474 — generational ZGC default (JDK 23); JEP 490 removal of non-generational mode via secondary summaries.
- dev.java ZGC overview, https://dev.java/learn/jvm/tool/garbage-collection/zgc-overview/ — sub-millisecond pause claim, heap range.
- Sivaramakrishnan et al., "Retrofitting Parallelism onto OCaml", ICFP 2020 — OCaml 5 heap design (from memory of the paper; not re-read).

**Reference counting**
- Reinking, Xie, de Moura, Leijen, "Perceus: Garbage Free Reference Counting with Reuse", PLDI 2021, https://www.microsoft.com/en-us/research/wp-content/uploads/2021/06/perceus-pldi21.pdf — dup/drop, thread-shared negative counts, Ungar 50% figure, cycles.
- Koka book, https://koka-lang.github.io/koka/doc/book.html — §2.4 Perceus, §2.5 reuse `map` + C, §3.5 FBIP red-black tree.
- Koka compiler source, https://github.com/koka-lang/koka/blob/master/src/Compile/Options.hs and `src/Backend/C/Parc*.hs` — borrow inference off by default; Perceus only in the C backend.
- Lorenzen, Leijen, Swierstra, "FP²: Fully in-Place Functional Programming", ICFP 2023 (MSR-TR-2023-19), https://www.microsoft.com/en-us/research/uploads/prod/2023/05/fbip.pdf — `fip`/`fbip`/`fip(n)`, reuse tokens, uniqueness vs RC embedding, closure restriction.
- Choi, Shull, Torrellas, "Biased Reference Counting", PACT 2018, https://iacoma.cs.uiuc.edu/iacoma-papers/pact18.pdf — 32% and 22.5% figures.
- Nim memory management, https://nim-lang.org/docs/mm.html — ARC/ORC/atomicArc, defaults.
- Lobster memory management, https://aardappel.github.io/lobster/memory_management.html — compile-time RC, 95% claim.
- Roc langref, https://www.roc-lang.org/docs/main/langref/expressions/ ; R. Feldman, https://rtfeldman.com/rust-to-zig — opportunistic mutation, Zig rewrite status.

**Substructural types**
- Clean language report ch. 9, https://clean.cs.ru.nl/download/html_report/CleanRep.2.2_11.htm — `*File`, `fwritec`.
- Marshall, Vollmer, Orchard, "Linearity and Uniqueness: An Entente Cordiale", ESOP 2022, https://link.springer.com/content/pdf/10.1007/978-3-030-99336-8_13.pdf — past vs future distinction.
- GHC user guide, Linear types, https://ghc.gitlab.haskell.org/ghc/doc/users_guide/exts/linear_types.html — `%1 ->`, `%m ->`, limitations.
- Idris 2 docs, Multiplicities, https://idris2.readthedocs.io/en/latest/tutorial/multiplicities.html — quantities, erasure, door protocol, errors, open questions.
- Atkey, "Syntax and Semantics of Quantitative Type Theory", LICS 2018; McBride, "I Got Plenty o' Nuttin'", 2016 — QTT origins (cited, not re-read).
- Granule project, https://granule-project.github.io/granule.html — graded modalities examples.
- Introduction to Programming in ATS, Views and Viewtypes, https://ats-lang.sourceforge.net/DOCUMENT/INT2PROGINATS/HTML/c3321.html ; one-chunk book http://ats-lang.github.io/FROZEN000/DOCUMENT/INT2PROGINATS/HTML/INT2PROGINATS-BOOK-onechunk.html — `ptr_get0`, `swap0`, "after proof erasure".
- F. Borretti, "Introducing Austral", https://borretti.me/article/introducing-austral ; Austral borrowing tutorial, https://austral-lang.org/tutorial/borrowing — linearity rules, File API, borrow regions, 600-line checker.

**Ownership, regions, MVS**
- The Rust Programming Language, ch. 10.3 — `longest`.
- Rust blog, "Enabling the next iteration of the borrow checker on nightly", https://blog.rust-lang.org/2026/08/04/enabling-polonius-alpha-on-nightly/ — Polonius Alpha examples and timeline.
- Rust project goal, https://goals.rust-lang.org/2026/polonius.html ; https://github.com/rust-lang/goals/issues/118 — remaining work.
- Cyclone manual, https://cyclone.thelanguage.org/wiki/Region%20Common%20Uses/ and Introduction to Regions — region-annotated pointers.
- Tofte, Talpin, "Region-Based Memory Management", Information and Computation 1997; Hallenberg, Elsman, Tofte, "Combining Region Inference and Garbage Collection", PLDI 2002 — MLKit (cited, not re-read).
- Swift blog, "Swift 5 Exclusivity Enforcement", https://www.swift.org/blog/swift-5-exclusivity/ — `modifyTwice`, runtime trap, cost.
- SE-0390, https://github.com/swiftlang/swift-evolution/blob/main/proposals/0390-noncopyable-structs-and-enums.md — `~Copyable` `FileDescriptor`.
- Swift forums, "[Pitch #3] Compile-time lifetime dependency annotations", https://forums.swift.org/t/pitch-3-compile-time-lifetime-dependency-annotations/84968 ; swiftlang/swift issue #93413 — lifetime dependencies still experimental.
- Hylo language tour, https://docs.hylo-lang.org/language-tour/functions-and-methods and /subscripts — conventions, errors, projections; https://github.com/hylo-lang — repo status.
- Mojo manual, Ownership, https://mojolang.org/docs/manual/values/ownership — conventions (v1.3.0), `^`, ASAP destruction, origins.
- Pony tutorial, reference capabilities; Arvidsson et al., "Reference Capabilities for Flexible Memory Management", OOPSLA 2023 — Pony and Verona (cited from memory).

**Runtime-checked**
- E. Ovadia, "Generational References", https://verdagon.dev/blog/generational-references — mechanism, benchmark.
- "The Linear-Aliasing Model", https://vale.dev/linear-aliasing-model.
- E. Ovadia, "The Golden Spike, and Resurrecting the Vale(n) Programming Language", https://verdagon.dev/blog/golden-spike-reviving-vale-valen — Vale status, Valen, group borrowing.
- E. Ovadia, "Group Borrowing", https://verdagon.dev/blog/group-borrowing — Nick Smith's design (via search summary).
- slotmap crate docs, https://docs.rs/slotmap/latest/slotmap/ — example.
- "Should Your Database Systems Use Hardware-Assisted Memory Safety Extensions in Production?", arXiv 2610.11525 — CHERI/MTE overheads.
- Fil-C, https://fil-c.org/ — design summary.

**Modes, effects**
- OxCaml docs: modes intro https://oxcaml.org/documentation/modes/intro/, stack allocation https://oxcaml.org/documentation/stack-allocation/intro/, uniqueness https://oxcaml.org/documentation/uniqueness/intro/ — axes, `stack_` error, `once` closures, overwriting not implemented.
- Tarides, "Exploring static data-race freedom in OxCaml", https://tarides.com/blog/2026-07-15-exploring-static-data-race-freedom-in-oxcaml/ — portability + contention.
- OCaml manual 5.3, Effects, https://ocaml.org/manual/5.3/effects.html — one-shot, `Continuation_already_resumed`, leaks.
- Tang, Hillerström, Lindley, Morris, "Soundly Handling Linearity", POPL 2024, https://arxiv.org/abs/2307.09383 — control-flow linearity.
- "Affect: An Affine Type and Effect System", POPL 2025, https://dl.acm.org/doi/10.1145/3704841 — cited by title.
- "Multiple Resumptions and Local Mutable State, Directly", 2025, https://dx.doi.org/10.1145/3747529  — Effekt LLVM multi-shot by count check (via search summaries). An earlier version also cited "Virtualizing Continuations" (PLDI 2026) here; that paper is about Lexa, not Effekt ([Effekt memory](./languages/effekt/memory.md#corrections-applied-to-other-pages)).
- WebAssembly stack switching explainer, https://github.com/WebAssembly/stack-switching/blob/main/proposals/stack-switching/Explainer.md — single-shot continuations.

**Verification**
- Jung, Jourdan, Krebbers, Dreyer, "RustBelt", POPL 2018; Matsushita et al., "RustHornBelt", PLDI 2022; Ho, Protzenko, "Aeneas", ICFP 2022; Astrauskas et al., "Prusti", OOPSLA 2019; Denis, Jourdan, Marché, "Creusot", 2022; Lattuada et al., "Verus", OOPSLA 2023 — cited from memory, not re-read for this page.
