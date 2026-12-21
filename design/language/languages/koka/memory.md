# Koka: memory model

Koka frees memory by **Perceus**, a compiler-inserted, *precise* reference counting scheme: every heap object carries a count, the compiler emits `dup` (increment) and `drop` (decrement) so that each reference is released right after its last use, and when a match consumes a constructor whose count shows it is unique, the cell is reused in place for a new constructor of the same size. There is no tracing garbage collector, no cycle collector and no runtime system beyond a small C library; programs compile to C and link with any C code. Pure data cannot form cycles; mutable `ref` cells can, and then leak. Optional annotations (`^` borrowed parameters, `fip`/`fbip` functions) let the programmer ask for, and the compiler check, "no allocation" guarantees that hold whenever the arguments are unique at run time. Back to [overview](overview.md); the C pipeline is on [runtime](runtime.md#compilation-pipeline).

Version read: repository `master` at `d370c01` (2026-12-19, 3.3.0-dev), latest release v3.2.9. Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not compiled.

| | |
| --- | --- |
| Mechanism | Precise RC (Perceus) + drop specialisation + reuse analysis (reuse tokens) + reuse specialisation + TRMC |
| Decided when | Where counts change and which cells may be reused: compile time. Whether a cell is unique: run time, one comparison per match |
| Tracing GC? | None. No cycle collector |
| Counts | 32-bit in an 8-byte header; 0 = unique; non-atomic for thread-local objects; negative = thread-shared, atomic; overflow becomes "sticky" (never freed) |
| Programmer annotations | None required. Optional `^x` borrowed parameter; `fip`, `fip(n)`, `fbip`, `fbip(n)`, `tail` function modifiers; `value`/`reference` type modifiers |
| Allocator | mimalloc (v3.5.3 as of v3.2.9); `--fstdalloc` switches to libc malloc |
| What goes wrong at run time | Silent copies when a value is shared; leaks through `ref` cycles; stack overflow on deep non-tail recursion; out-of-memory abort; sticky counts never freed; fatal error on a finalized resumption |

---

## 1. The model in one example

`map` over a list, from the book. Read the comments top to bottom. **(sketch, comments on real code from the book "Reuse Analysis")**

```koka
fun map( xs : list<a>, f : a -> e b ) : e list<b>   // xs and f arrive owned: the callee holds one reference to each
  match xs
    Cons(x,xx) -> Cons( f(x), map(xx,f) )           // if xs's count says "unique": its cell is reused for the new Cons,
                                                    //   x is moved into f, xx into the recursive call, no count changes
                                                    // otherwise: dup x and xx, decrement xs, allocate a fresh Cons
    Nil        -> Nil                               // drop f (its last use); Nil is a tagged constant, not an allocation

fun main()
  val xs = list(1,1000000)    // a million Cons cells, each count 0 ("unique")
  val ys = xs.map(inc)        // xs is dead after this call: ownership moves into map, which rewrites the cells in place
  println(ys.sum)             // sum consumes ys and frees each cell after reading it
```

If `main` used `xs` again after `map`, the compiler would emit `dup(xs)` before the call; the first cell would then be shared, and `map` would copy the whole spine. The types do not change. The FP² sample states this exact pitfall. **(real, `samples/learn/fip.kk`)**

```koka
pub fun example-bad()
  val xs = list(1,5)
  val ys = rev(xs)        // `xs` gets copied as it used later on for its `length`
  val n  = xs.length      // if we would swap the `ys` and `n` definitions we would avoid a copy of `xs`
  (ys,n).println
```

## 2. Where values live

### Boxed words and the header

A **boxed** value is one machine word that is either a pointer to a heap block or a tagged immediate; the C header is one 64-bit word. **(real, `kklib/include/kklib.h`)**

```c
// Every heap block starts with a 64-bit header with a reference count, tag, and scan fields count.
typedef struct kk_header_s {
  uint8_t   scan_fsize;       // number of fields that should be scanned when releasing
  uint8_t   _field_idx;       // private: used for context paths, during stack-less freeing, and for lazy constructors
  uint16_t  tag;              // constructor tag
  _Atomic(kk_refcount_t) refcount; // reference count
} kk_header_t;

#define KK_HEADER(scan_fsize,fidx,tag)    { scan_fsize, fidx, tag, KK_ATOMIC_VAR_INIT(0) }      // start with unique refcount
#define KK_HEADER_STATIC(scan_fsize,tag)  { scan_fsize, 0, tag, KK_ATOMIC_VAR_INIT(INT32_MIN) } // start with a stuck refcount
```

Pointer fields come first so that freeing only scans `scan_fsize` fields; constructors with no fields (`Nil`, `True`, `Leaf`) are immediates and never allocate (FP² calls them **atoms**).

### Integers, floats, value types

`int` is arbitrary precision: a small integer is stored inline, a big one is a heap bignum; the book's ARM64 listing shows `add x21, x0, #4 ; otherwise add 1 (as a small int 4*n)` and a single test for "bigint or overflow". `float64` is boxed in place except for magnitudes outside 2^-511..2^512 (book "Boxing"). Fixed-width `int8`..`int64`, `float32`, `char` are `value type`s.

A **value type** is a non-recursive data type passed by copying its fields (in registers or on the stack) instead of by pointer. **(real, book "Value Types")**

> "By default, any non-recursive inductive data type of a size up to 3 machine words (= 24 bytes on a 64-bit platform) is treated as a value type. For example, tuples and 3-tuples are passed and returned by value."

```koka
value struct argb{ alpha: int; color-red: int; color-green: int; color-blue: int }   // forced value type
pub value type maybe<a>                                                              // stdlib: Nothing | Just
reference type pad                                                                   // forced heap type
```

### Boxing in polymorphic positions

A value type stored in a polymorphic container is boxed: `[(1,True)]` becomes `[Box((1,True))]` with a heap allocation. Value types up to 63 bits "are boxed in-place and do not require heap allocation (like `:int32`)". The book's workaround is manual specialisation. **(real, book "Boxing")**

```koka
type mylist
  MyCons{ head1: int; head2: bool; mytail: mylist }   // one allocation per element, no boxed tuple
  MyNil
```

The release notes for v2.3.4 add that "`maybe`-like types are already value types, but now also no longer need heap allocation if not nested (and `[Just(1)]` uses the same heap space as `[1]`)".

### Vectors, strings, bytes

`vector<a>` is an immutable boxed array; `string` is UTF-8 with no constant-time indexing (use `sslice`); `bytes` is an immutable byte sequence with `bslice` views (v3.2.9 "Improved standard library `std/core/bytes`"). In-place vector update exists only through a local `var` holding the vector (`assign/@index` on a `local-var<s,vector<a>>`) or `ref` `modify`. There are no stack-allocated aggregates, regions or arenas, and no layout control beyond `value`/`reference`. README task list: "Improve performance of array/mutable reference programming. Koka has great performance for algebraic datatypes but lags when using more imperative array algorithms."

## 3. Who frees, and when

### Precise insertion of `dup` and `drop`

Perceus is formalised as a syntax-directed translation over a **linear resource calculus** λ1: each variable is either *owned* (the function holds one reference and must consume it exactly once) or *borrowed* (someone else holds it). The rules "delay a dup operation to come as late as possible … and we generate a drop operation as soon as possible, right after a binding or at the start of a branch" (Perceus §3.4). Ownership passes into callees by default, which is what makes the release precise. **(real, Perceus TR §2.2)**

```koka
fun foo() {
  val xs = list(1,1000000) // create large list
  val ys = map(xs, inc)
  print(ys)
}
// scope-based RC (C++ shared_ptr, Rust Rc, Nim, typically Swift) would end with drop(xs); drop(ys)
// Perceus: no drops in foo at all; map frees xs as it goes, print frees ys
```

The paper's Figure 1 shows each stage on `map`. **(real, Perceus TR Fig. 1)**

```koka
// (b) dup/drop insertion
Cons(x,xx) { dup(x); dup(xx); drop(xs)
             Cons( dup(f)(x), map(xx, f)) }
Nil        { drop(xs); drop(f); Nil }

// (d) drop specialisation + push down dup + fusion
Cons(x,xx) { if (is-unique(xs)) then free(xs)
             else dup(x); dup(xx); decref(xs)
             Cons( dup(f)(x), map(xx, f)) }

// (g) reuse token, specialised and fused
Cons(x,xx) { val ru = if (is-unique(xs)) then &xs
                      else dup(x); dup(xx); decref(xs); NULL
             Cons@ru( dup(f)(x), map(xx, f)) }
```

A **reuse token** (`ru`) is either the address of a dead cell of the right size or `NULL`; `Con@ru(...)` initialises the cell at `ru` if present and allocates otherwise. **Drop specialisation** inlines `drop` at a known constructor so the unique path frees the cell without touching its children's counts. **Reuse specialisation** skips writing fields that did not change (the red-black tree's `ru->left := y`).

### Real compiler output

The test suite checks the final Core after Perceus (`--showfcore`). This is the compiler's output for a function that matches two lists and returns a singleton; it shows `@is-unique`, `@free`, `@dec-ref` and a reuse token `@ru-x1` consumed by `@con-fields-assign`. **(real, `test/parc/parc18.kk` and expected output `parc18.kk.out`, abridged)**

```koka
fun test(xs:list<a>, ys:list<a>): list<a> {
  match(xs) {
    Cons(z) -> match(ys) {
                 Cons(z /* z0 */) -> /* dup z0; drop xs; drop ys */ [z /* z0 */]
                 Nil -> /* drop ys */ xs
               }
    Nil -> /* drop xs */ ys
  }
}
```

```koka
 (std/core/types/Cons((z@xxx: 56), (@pat@xxx: list<0>)) : list<a> )
 -> val _ : ()
    = (match ((std/core/types/@is-unique(ys))) {
       (std/core/types/True() : bool ) -> ... std/core/types/@drop(@pat@xxx); ... std/core/types/@free(ys);
       _ -> ... std/core/types/@dup(z@xxx); ... std/core/types/@dec-ref(ys); ... });
    val @ru-x1 : @reuse = std/core/types/@no-reuse();
    val _ : ()
    = (match ((std/core/types/@is-unique(xs))) {
       (std/core/types/True() : bool )
       -> ... std/core/types/@drop(z); ... std/core/types/@drop(@pat@xxx); ...
          std/core/types/@assign-reuse(@ru-x1, (std/core/types/@reuse(xs)));
       _ -> ... std/core/types/@dec-ref(xs); ... });
    (match ((std/core/types/@reuse-is-valid(@ru-x1))) {
       (std/core/types/True() : bool ) -> std/core/types/@con-fields-assign(@ru-x1, z@xxx, std/core/types/Nil);
       _ -> std/core/types/Cons(z@xxx, std/core/types/Nil);
     });
```

### Generated C and assembly

I did not run the compiler (forbidden by the brief), so the C below is the authors' simplified rendering, not raw output. It is `map` after reuse *and* tail recursion modulo cons (TRMC, which turns the recursive call under `Cons` into a loop that writes the next cell's address into the previous cell). **(real, book "Reuse Analysis", simplified by the authors)**

```c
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

The book also shows real ARM64 output for a fold specialised to a counting function; the uniqueness test is one load and one branch. **(real, book "Specialization", abridged)**

```asm
    ldr  w8, [x23, #4]        ;   w8 = reference count (0 is unique)
    cbnz w8, LBB15_11         ; if t is not unique, goto cold path to dup the members
    tbz  w0, #0, LBB15_13     ; if k is allocated (bit 0 is 0), goto cold path to free it
    mov  x0, x23              ; call free(t)
    bl   _mi_free
```

### What runs at run time

The fast paths are one comparison each. **(real, `kklib/include/kklib.h`)**

```c
static inline kk_block_t* kk_block_dup(kk_block_t* b) {
  const kk_refcount_t rc = kk_block_refcount(b);
  if kk_unlikely(kk_refcount_is_thread_shared(rc)) {  // (signed)rc < 0
    return kk_block_check_dup(b, rc);                 // thread-shared or sticky (overflow) ?
  }
  else { kk_block_refcount_set(b, kk_refcount_inc(rc)); return b; }
}

static inline void kk_block_drop(kk_block_t* b, kk_context_t* ctx) {
  const kk_refcount_t rc = kk_block_refcount(b);
  if (kk_refcount_is_unique_or_thread_shared(rc)) {  // (signed)rc <= 0
    kk_block_check_drop(b, rc, ctx);    // thread-shared, sticky (overflowed), or can be freed?
  }
  else { kk_block_refcount_set(b, rc-1); }
}
```

The count encoding, from the comment in `kklib/src/refcount.c`: `0` unique; `1..INT32_MAX` extra references in one thread ("a reference count of 10 means there are 11 reference"); `-1` thread-shared and now unique; `INT32_MIN+0x20000001 .. -2` thread-shared, atomic, growing downward; the band near `INT32_MIN` is **sticky** (objects there are never freed; overflow of a single-thread count lands there).

Freeing a long chain does not recurse on the C stack: "The stack-less algorithm without delay list was initially created by Anton Lorenzen. It maintains a parent stack in the first field of visited objects" (`refcount.c`). Freeing is still proportional to the structure freed, so dropping a huge tree is a pause, but not a stack overflow.

### Borrowing

A **borrowed** parameter (`^x`) is not counted on entry or exit: the caller keeps ownership, and the callee may read it but not consume or return it. **(real, `samples/learn/contexts.kk`)**

```koka
fun map-std( xs : list<a>, ^f : a -> e b ) : e list<b>
  match xs
    Cons(x,xx) -> Cons( f(x), xx.map-std(f) )
    Nil        -> Nil
// "we use `^` on the `f` parameter to borrow it, which means it is considered live for the
//  entire duration of the function and does not need to be reference counted or drop'd."
```

Borrowing breaks the garbage-free guarantee (the caller keeps the object alive until it returns). Lorenzen and Leijen: "borrow annotations are strictly a performance hint, and do not change semantics or whether a program is well-typed (in contrast to the notion of borrowing in a language like Rust for example)", and "Koka currently has no automatic borrow inference and generally only uses borrowing for built-in primitives" (frame-limited reuse TR §2). The compiler has a hidden flag, off by default, described as "enable reuse inference (does not work cross-module!)" (`src/Compile/Options.hs`, `--fbinference`). Borrow annotations are not part of types: "Borrow information is not part of a type, so only top-level functions can take borrowed arguments" (FP² §5).

### Reuse is not garbage-free; it is frame-limited

Holding a dead cell until a later allocation reuses it means "no reuse analysis can preserve the garbage-free property!" (frame-limited reuse TR §2). The current algorithm (*drop-guided reuse*, after Perceus) turns a `drop` into a `drop-reuse` only when a same-size allocation follows, and is proved **frame-limited**: extra memory is bounded by a constant times the depth of the evaluation context (Theorem 5). Lean's older algorithm "is not frame limited and can lead to an arbitrary increase in memory usage" (same TR).

### TRMC and constructor contexts

TRMC is always on for constructor contexts (since v2.0.3). Since v2.6 users can write the same thing explicitly with **first-class constructor contexts**: a value of type `cctx<a,b>` is a partially built structure with one hole. **(real, `samples/learn/contexts.kk`)**

```koka
fip fun map-td( xs : list<a>, ^f : a -> e b, acc : ctx<list<b>> ) : e list<b>
  match xs
    Cons(x,xx) -> xx.map-td( f, acc ++ ctx Cons(f(x), hole) )  // plug `Cons(f(x),hole)` into the hole in `acc`
    Nil        -> acc ++. Nil                                  // plug the hole with `Nil`, return the full list
```

In C a context is a root pointer plus the address of the hole; appending is constant time *if the context is unique*. If it is shared, the runtime copies the path from the root to the hole, found through `_field_idx` in each header (a **context path**). **(real, `lib/std/core/inline/types-cctx.h`, abridged)**

```c
static inline kk_box_t kk_cctx_apply( kk_std_core_types__cctx acc, kk_box_t child, kk_context_t* ctx ) {
  ...
  else if kk_likely(kk_block_is_unique(kk_ptr_unbox(acc.res,ctx))) {   /* write child into the hole */ }
  else {
    return kk_cctx_copy_apply(acc.res,kk_field_addr_ptr(acc.holeptr,ctx),child,ctx);  // copy the context path to the hole and compose with the child
  }
}
```

## 4. Static vs runtime: what is checked when

| Property | Compile time | Run time | Not at all |
| --- | --- | --- | --- |
| No use-after-free, no double free | Yes (by construction: λ1 soundness, Perceus TR Theorem 3) | | |
| Garbage-free (no unreachable cell retained) in cycle-free code without reuse/borrowing | Proven for the algorithm (Perceus TR Theorem 4) | | Weakened by reuse (frame-limited instead) and by `^` |
| Whether a cell is reused in place | Which match/constructor pairs *may* reuse | Whether the count is 0 | |
| `fip`: no allocation, no deallocation, constant stack if arguments unique | Checked; violations are **warnings** | | Uniqueness of the arguments |
| `fbip`: no allocation if arguments unique | Checked (warnings) | | |
| `tail fun` is TRMC | Checked (warning) | | |
| Atomic vs non-atomic count update | | Sign of the count | |
| Thread-shared marking | | Done when a task starts, a promise resolves, an lvar is written, or a value is stored into a thread-shared `ref` | |
| Data races on `ref` | | Thread-shared `ref` reads/writes use CAS (`kk_ref_get_thread_shared`) | Higher-level races |
| Cycles | Only `ref`/`var`-holding data can cycle (inductive types cannot) | | Never collected |
| Stack overflow | | OS guard page; `--stack` sets size | |
| Use of a finalized resumption | | Fatal error | |

The `fip` checker runs during type checking (`src/Compile/TypeCheck.hs` calls `checkFBIP`) and reports through `warningMsgs`, so a function marked `fip` that allocates still compiles. The PLDI 2024 paper says the same: "when a function is erroneously marked as fip, the Koka compiler gives a warning statically." **(real, messages in `src/Core/CheckFBIP.hs`)**

```
the matched constructor ... is not reused
not all branches can reuse the space provided by ...
the variable x is used multiple times (causing sharing and preventing reuse)
the variable x is unused (causing deallocation)
non-tail call to a (mutually) recursive function: ...
calling a non-fip function: ...
allocating a lambda expression
algebraic effects other than <pure> may cause allocation.
types suffixed with _noreuse are not reused: ...
function allocates ... but was declared as allocating ...
```

## 5. Aliasing, sharing and mutation

Data is immutable, so aliasing is invisible to the semantics; sharing only changes performance. A function written once serves both unique and shared inputs: it updates in place on the unique part and copies exactly the shared spine. **(real, book "Tree Rebalancing")**

> "Essentially this means that for a unique tree, the purely functional algorithm above adapts at runtime to an in-place mutating re-balancing algorithm (without any further allocation). Moreover, if we use the tree persistently, and the tree is shared or has shared parts, the algorithm adapts to copying exactly the shared spine of the tree (and no more), while still rebalancing in place for any unshared parts."

Record update syntax is a copy constructor call; with a unique record it reuses the cell. **(real, book "Copying")**

```koka
fun birthday( p : person ) : person
  p( age = p.age + 1 )        // sugar for p.copy( age = p.age + 1 )
```

Observable mutation exists only through `var` (second-class, cannot escape its scope) and `ref<h,a>` (first-class, heap effect `st<h>`). A `ref` read dups the stored value and a write drops the old one; `ref/modify` passes ownership of the contents to a function so a vector inside a `ref` can be updated in place. **(real, stdlib `types.kk`)**

```koka
// This is especially useful when the reference contains a vector, because getting the vector into a
// local variable and then setting it back into the reference later would mean that we hold on to a
// copy (and we can't update the vector in place then!).
pub inline extern modify<h,a,b,e>( ref : ref<h,a>, f : forall<s> local-var<s,a> -> <local<s>|e> b, ?hdiv : hdiv<h,a,e>) : <read<h>,write<h>|e> b
```

## 6. Linearity, affinity, uniqueness in the types

None in the types. Uniqueness is a run-time property of a count, not a type. Linearity appears in two places that are *not* type-level:

- **`fip`/`fbip` checks** are syntactic, per function: FP² specifies them as rules over owned (linear) and borrowed environments, "a syntactic property and we do not use a linear type system" (FP² §2.2).
- **Linear effects** (`linear effect`) are effects whose operations resume exactly once; they constrain control flow, not values ([effects](effects.md#operation-kinds-and-what-each-costs)).

FP² describes both ways of embedding fully in-place code and says which Koka chose: "a static approach based on uniqueness typing, or a dynamic approach based on precise reference counting. We have a full implementation based on the dynamic approach in the Koka language". Its argument against static uniqueness: "it leads to code duplication, where a single function can have multiple different implementations: one version taking a unique argument; and one taking a shared argument" (FP² §1.4.1). The Perceus paper names the combination as future work: "if our system is extended with unique types, then reuse analysis could statically eliminate corresponding uniqueness checks."

### What `fip` checks, concretely

**(real, `samples/learn/fip.kk`)**

```koka
// We can use the `fip` keyword to ensure that,
// _if the (non-borrowed) parameters are unique at runtime_,
// the function does not allocate or deallocate memory, and uses constant stack space.
fip fun rev-acc( xs : list<a>, acc : list<a> ) : list<a>
  match xs
    Cons(x,xx) -> rev-acc(xx, Cons(x,acc))
    Nil        -> acc

// `fbip`: does not allocate, but may deallocate and use arbitrary stack space.
fbip fun filter-odd( xs : list<int> ) : list<int>
  match xs
    Cons(x,xx) -> if is-odd(x) then Cons(x,xx.filter-odd) else xx.filter-odd
    Nil        -> Nil

// `fip(n)`: may allocate at most n constructors
fip(1) fun insert( t : tree<int>, k : int ) : tree<int>
  match t
    Bin(l,x,r) -> if (x==k) then Bin(l,k,r)
                  elif (x < k) then Bin(l,x,insert(r,k))
                  else Bin(insert(l,k),x,r)
    Tip        -> Bin(Tip,k,Tip)
```

Formally (FP² §2): owned variables must be used exactly once; a destructive match on an owned variable yields a **reuse credit** ◇k for a cell of size k; a constructor of arity k ≥ 1 needs a credit ◇k; constructors with no fields are free; recursive calls in a mutually recursive group must be tail calls (the stack bound is |Σ|², Theorem 4); tuples are unboxed and may not be stored in constructors. Theorem 2: a FIP program's store size never changes.

Polymorphism over comparison functions defeats the checker today; the sample works around it with `order2`, a value type that returns the compared elements so they can be used linearly. **(real, `samples/learn/fip.kk`)**

```koka
// Unfortunately, we cannot quite check a recursive polymorphic fip version of `insert` yet
// since we cannot (yet) express second-rank borrow information where the compare
// function does not only need to be borrowed, but borrow its arguments as well
// (e.g. we need `^?cmp : (^a,^a) -> order`).
fip(1) fun insert-order( t : tree<a>, k : a, ^?order2 : (a,a) -> order2<a> ) : tree<a>
```

Constructor sizes must match for reuse; `pad` and `_noreuse` exist for that. FP²'s finger trees pad every constructor to three fields with a `Pad` atom.

## 7. Closures

A closure is a heap block holding its free variables, counted like any other object. Creating one consumes (or dups) its captures; calling one dups the captured environment and then drops the closure, so the body owns its captures (FP² heap rule `apph`: "it starts by dupping its environment z, and then dropping the closure itself"). In the C runtime this is a `kk_drop_match`: if the closure is unique at the call, its fields are moved and the block freed without touching their counts; if it is shared, each captured field is dup'd (see `cont_apply` in `lib/std/core/inline/hnd.c`). A closure may be called any number of times, stored, and passed anywhere.

Two consequences:

- **No reuse of closure cells.** "Koka's memory re-use based on reference counts is limited to first-order data constructors: it cannot re-use memory locations associated with closures or traditional thunks" (First-order Laziness §4). The test `parc-closure-reuse.kk` pins this: "A closure parameter is not a reuse donor: its size depends on what it captures".
- **A captured value is shared while the closure is alive.** Capturing a unique list in a closure and calling the closure twice dups the list on each call, so neither call can update it in place.

Inside `fip` code, closures are restricted. The FP² calculus allows only top-level functions as arguments ("effectively making it second-order"), because "we consider an application f(e) as a borrowed use of f, and, as a consequence, f cannot modify any captured free variables in-place". The implementation is looser: a `fip` function may take a borrowed function parameter (`^f : a -> e b` in `tmap`), and the check is "intrinsically fully in-place -- modulo the borrowed function parameters" (`samples/learn/fip.kk`); allocating a lambda inside a `fip` function is reported.

Specialisation removes many closures entirely: the compiler "first _specializes_ the `fold` definition to the passed function, then simplifies the resulting monomorphic code, and finally applies Perceus" (book "Specialization").

Closures are not serialisable; there is no mechanism for sending one to another process.

## 8. Cyclic and shared data

**Shared immutable data** is the normal case: persistent structures share subtrees, each counted once per parent. The `rbtree-ck` benchmark keeps every fifth tree alive to force sharing and Koka still leads (Perceus §4).

**Cycles cannot be built from inductive data** (eager evaluation means a new value only points at older ones). The Perceus paper: "(co)inductive data types and eager evaluation prevent cycles outside of explicit mutable references, and it is statically known where cycles can possibly be introduced in the code". With `ref` cells they can form, and then leak: "we leave the responsibility to the programmer to break cycles by explicitly clearing a reference cell that may be part of a cycle" (Perceus §2.7.4). There is no weak reference and no cycle collector; the paper floats incremental collection of `ref`-reachable data as future work, and nothing in the 2026 source implements it.

**Parent pointers and doubly linked lists** are therefore written with zippers instead: the path back to the root is reversed into a data structure that is reused in place as you walk. FP² on red-black insertion: "Such parent-pointers would not work well in our setting, because they create many small cycles between parent and children, which can never be in-place reused again. Instead, we use pointer-reversal along the insertion path." Graphs use indices into vectors or maps.

**Lazy constructors** (v3.1.3, "First-order Laziness", ICFP 2025) are memoised by overwriting the matched cell with its value; "memoization of lazy constructors does not require reference count at all. In fact, memoization is only useful if the memory cell is shared" (§4).

## 9. Resources that are not memory

There are no destructors and no finalizers attached to objects; reference counts reclaim memory only. File handles and sockets are closed by `finally` (or `on-exit`) around a scope. **(real, book "Initially and Finally")**

```koka
fun with-file( path : string, action : () -> <fread,exn,filesys|e> a ) : <exn,filesys|e> a
  val h = fopen(path)
  with finally
    hclose(h)
  with fun fread()
    hreadline(h)
  action()
```

`finally` runs on normal return and when an operation unwinds without resuming (an exception, a `final ctl`, async cancellation via `discontinue`). It does *not* protect against forgetting to use `with-file`; nothing is linear or must-consume. A program that ends while a handle is open relies on the OS. Panics in the C runtime (`kk_fatal_error`) abort the process. For multi-shot handlers see the next section.

## 10. Effects, continuations and async

A general `ctl` operation builds its continuation while unwinding: each frame that returns with the `yielding` flag set appends a heap closure for "the rest of this frame" (`kk_yield_extend`), and the handler's prompt composes them into one resumption function (`new_kcompose`). There is no stack copying. The resumption is an ordinary counted closure, so "resume once" and "resume many times" differ only in its count. **(real, `lib/std/core/inline/hnd.c`, abridged)**

```c
static kk_box_t kcompose( kk_function_t fself, kk_box_t x, kk_context_t* ctx) {
  ...
  if kk_likely(kk_datatype_ptr_is_unique(fself, ctx)) {
    // Special handling for unique continuation function to avoid dup/drop overhead for the continuation and captured variables.
    for(kk_intx_t i = 0; i < count; i++) { kk_function_t f = conts[i]; x = /* call f */; ... }
    kk_free((void*)self, ctx);
  } else {
    for(kk_intx_t i = 0; i < count; i++) {
      kk_function_t f = kk_function_dup(conts[i],ctx);   // shared: each frame closure is dup'd before the call
      x = /* call f */; ...
    }
    kk_function_drop(fself,ctx);
  }
  return x;
}
```

### Multi-shot resumptions and in-place reuse

Combining the rules above (this paragraph is my reading of the runtime, not a statement from the papers): when a resumption is shared (it will be called again), calling it dups every frame closure and, through the closure-call rule, every value those frames captured. Those values then have a count above zero, so any match on them in the resumed code takes the copying path: reuse is silently disabled, but the program stays correct, because each strand sees its own logical copy. When the resumption is unique (its last call, or a one-shot handler), its frames and captures are moved, counts stay at zero, and in-place reuse works again. In `resume(False) ++ resume(True)` the first call copies and the second can reuse.

The papers state the static side. The Evidently paper says RC transformations "cannot be applied to traditional effect handler semantics since any effect operation may not resume (or resume more than once), making it impossible to track the reference counts directly" which is why Koka first makes all control flow explicit (Perceus §2.7.1: "In Koka, we guarantee that all control-flow is compiled to explicit control-flow, so our reference count analysis does not have to take non-linear control-flow into account"). None of the FIP papers discusses `fip` code under multi-shot handlers; FP²'s guarantee is conditional on uniqueness at run time, which a multi-shot resumption breaks. The `fip` checker warns when a `fip` function has effects other than `div`/`exn`: "algebraic effects other than <pure> may cause allocation."

### Multi-shot and TRMC

TRMC mutates a partially built structure. If a continuation captured inside the loop is resumed twice, both strands would write into the same hole. Leijen and Lorenzen: "A long standing issue in a TRMc transformation is that it is unsound in the presence of non-local control operations … whenever a continuation or handler resumption can be invoked more than once" (TRMC §6). Koka's C backend uses the **hybrid** approach: the context is checked for uniqueness and copied along its context path when shared ([§3](#trmc-and-constructor-contexts)). "the Koka compiler uses static type information when possible to avoid this check if a function is guaranteed to be used only with a linear effect type." The JS backend instead checks at run time whether any handler in scope may resume more than once (`@evv-is-affine` in `hnd.kk`).

### Multi-shot and linear resources

Nothing tracks them. A `finally` inside a multiply-resumed computation runs once per strand that finishes (test `test/finally/resume-escape.kk`), so a file is closed twice; `initially` lets a resource wrapper re-acquire on each extra resumption. The book: "There is active research into using the type system to statically prevent this from happening."

### Local variables under resumption

A `var` is a heap cell (`local-new` = `kk_ref_alloc`) whose value is saved and restored when a captured continuation is resumed (`prompt-local-var` in `hnd.kk`), so each strand sees the value it had at capture.

### Async

`std/async` strands are parked as stored resumptions (`raw ctl do-await` keeps `rcontext.resume` in the event loop's outstanding list). A cancelled strand is resumed with `Cancel` and unwinds through `discontinue`, running its `finally` clauses, so its captured values are dropped normally. A resumption that is never resumed and never finalized leaks whatever it captured; `raw ctl` makes that the programmer's responsibility.

## 11. Concurrency

Objects start thread-local with plain counts. Sharing with another thread marks the object and everything reachable from it as **thread-shared**, after which its counts are updated atomically. Perceus §2.7.2: "All objects start out as unshared, and are only marked through explicit operations. In particular, when starting a new thread, the argument passed to the thread is marked as thread-shared. The only other operation that can cause thread sharing is setting a thread-shared mutable reference". In 2026 the marking sites are `kk_task_schedule` (the task closure), promise results, lvars, and `kk_ref_swap_thread_shared_borrow` ("once stored, `value` is reachable from other threads, so it must be marked thread-shared before the swap publishes it"). Marking recurses first and switches to a stackless walk for deep structures (`refcount.c`).

A thread-shared object is never reused in place by another thread: its count is negative, so `is-unique` is false (except `-1`, "thread-shared reference count that is unique now", which frees). Reads and writes of a thread-shared `ref` use compare-and-swap to avoid the read/dup vs write/drop race described in Perceus §2.7.3. There is no `Send`/`Sync`-style type check; tasks take total functions only (`task( work : () -> a )`), so a task cannot perform effects, and lvars are "currently unsafe in the pure effect" (`std/os/task.kk`). On JS, tasks run sequentially. Lazy constructors shared between threads are claimed with a CAS and other threads busy-wait (First-order Laziness §8).

Measured cost of always-atomic counts: "We observed a slowdown from 5% (rbtree) up to 59% (nqueens) across our benchmarks" (Perceus §4).

## 12. Escape hatches

**FFI.** `extern` declarations bind C, JavaScript (and, vestigially, C#) code per backend; C functions receive Koka values with the ownership conventions of `kklib.h` (owned by default, `_borrow` suffix for borrowed, e.g. `kk_ref_set_borrow`). **(real, stdlib `types.kk`)**

```koka
pub inline extern ref( value : a) : alloc<h> ref<h,a>
  c  "kk_ref_alloc"
  cs inline "new Ref<##1,##2>(#1)"
  js inline "{ value: #1 }"
```

Libraries are linked by `extern import` with `vcpkg`/`conan` support. Raw C structures can be wrapped in `kk_cptr_raw_box` with a free function (used for `yield-capture` in `hnd.c`).

**Unsafe primitives** (`std/core/unsafe`, `std/core/undiv`): `unsafe-total` ("can cause a segfault at runtime" when used to dismiss a user effect), `pretend-no-div`, `pretend-decreasing`, `unsafe-ptr-eq` (address equality, "pretends to be `:total`"), `@unsafe-vector`.

**Allocator control.** `--fstdalloc` (libc malloc, for ASan/valgrind), `--fasan`, `--fallocstats`, `--heap` (reserved heap for Wasm), `--stack`. No arenas, no custom allocators per type.

## 13. What can still go wrong

| Failure | Possible? | Why |
| --- | --- | --- |
| Use-after-free, double free | No in safe code | Compiler-inserted counts, proven sound for λ1 / λfip; FFI and `unsafe-*` can break it |
| Leak through cycles | Yes | `ref` cycles are never collected |
| Leak through sticky counts | Yes, rare | Counts that overflow 2³¹ (or a thread-shared object near `INT32_MIN`) become sticky and "keep them alive for the rest of the program" (Perceus §2.7.2) |
| Leak through an unfinalized `raw ctl` resumption | Yes | Programmer's responsibility |
| Retention longer than needed | Bounded | Reuse holds a dead cell until the next same-size allocation (frame-limited); `^` holds until the callee returns |
| Silent O(n) copy | Yes | One extra reference makes FBIP code copy the spine; `fip` only checks the function, not callers |
| Stack overflow | Yes | Non-tail recursion that TRMC cannot fix; First-order Laziness reports "the stack overflowed in both Koka 3.1.3 and OCaml 4.14.2" on a 2M-element queue |
| Pauses | Short, local | Freeing a large structure takes time proportional to it; no global pause |
| Fragmentation | Allocator-dependent | mimalloc; no compaction |
| Out of memory | Abort | No recovery |
| Data races | Memory-safe | Atomic counts and CAS on shared `ref`; no type-level race freedom |
| Resuming a finalized resumption | Fatal error | `kk_fatal_resume_final` |

## 14. Proofs and erasure

There is no prover in the language, so the type system knows nothing about memory beyond the heap effects `st<h>` and `run`. The memory guarantees are proved about the *compilation scheme*, on paper: Perceus TR Theorems 1–4 (λ1 heap semantics sound; no garbage; syntax-directed translation sound; precise and garbage-free), frame-limited reuse Theorems 1–5, FP² Theorems 1–6 (store semantics sound; FIP reduces in place; FBIP only deallocates; constant stack; TRMReC sound; λfip heap semantics sound). FP²: "Our proof (in Appendix E) is novel and may be well suited to possible mechanized formalization"; none of these is mechanised. The one mechanised result is in *The Functional Essence of Imperative Binary Search Trees* (PLDI 2024), which proves published imperative BST algorithms equivalent to Koka's functional ones in Coq/Iris ([verification](verification.md#5-mechanised-proofs-in-the-papers)). Purity is what makes the RC scheme's in-place updates invisible to equational reasoning: FBIP code is reasoned about as pure code.

## 15. Other targets

| Target | Memory | Perceus | Notes |
| --- | --- | --- | --- |
| C (`--target=c`, `c32`, `c64c` with compressed 4-byte fields) | RC + mimalloc | Yes | Default; `kklib` also supports 128-bit CHERI pointers |
| Wasm (`wasm`, `wasm32`, `wasm64`, `wasmjs`, `wasmweb`) | Same RC, compiled from the C output by Emscripten | Yes | Linear memory; `--heap` reserves heap size |
| JavaScript (`js`, `jsnode`, `jsweb`) | Host GC | No | `parcCore`/`parcReuseCore` run only inside `codeGenC` (`src/Backend/C/FromCore.hs`); JS gets the same optimised Core without dup/drop |
| C# (`cs`) | Host GC | No | `Backend/CSharp` is still wired into `CodeGen.hs`, but the stdlib has C# implementations for few externs and none for the handler runtime; appears unmaintained (not run) |

On JS, programs keep their semantics but lose in-place reuse: every `Cons@ru` allocates. Constructor contexts mutate the hole in place on JS too (`_cctx_extend` writes `acc.holeptr.obj[field] = res`), which is why TRMC on JS consults `@evv-is-affine` before using the in-place version. `fip` annotations are still checked on JS but guarantee nothing there.

## 16. Performance evidence

| Claim | Source | How far to trust |
| --- | --- | --- |
| rbtree (42M insertions): pure Koka "within 10% of the C++ performance" (`std::map`); Java "almost 10× the memory of Koka (1.7GiB vs. 170MiB)"; disabling reuse/drop specialisation makes Koka "more than 2× slower" | Perceus TR §4, Koka 2.0.3, AMD 3600XT | Authors' own allocation-heavy benchmarks; they warn against cross-language reading |
| Drop-guided reuse: rbtree "about 19% faster than … std::map"; binarytrees C++ still "quite a bit faster (0.66×)"; with FBIP rewrite "within 25%" of C++ | Frame-limited reuse TR §6, Koka 2.3.3, AMD 5950X | Same caveat |
| Command line: `kk-rbtree` 0.626 s vs `cpp-rbtree` 0.667 s | Book "Running the compiler" (AMD 5950X, v2.3.1) | Single run quoted in docs |
| Atomic-only counts: 5% to 59% slower | Perceus TR §4 | Matches Ungar et al. on Swift |
| fip BST algorithms "always outperform C for move-to-root, splay, and zip-trees"; red-black "about 25% slower" (top-down) than C | PLDI 2024 §6, Koka 2.4.2 vs Clang 14 | C baseline uses libc malloc; vs "equalized C" (mimalloc + header word) Koka is up to 15% slower |
| TRMC `map` "always faster than the alternatives for any size list"; hybrid TRMC "about 25% at worst" slower under multi-shot | TRMC POPL 2023 §7 | Micro-benchmarks |
| Lazy constructors: 43% average overhead vs strict, against 150% for thunks | First-order Laziness §9 (Koka 3.1.3, M1) | Okasaki queues/heaps only |
| "our goal is to be within 2x of the performance of C/C++" | Book "Why Perceus" | A goal, not a measurement |

The README benchmark figure (Nov 2020, Koka 2.0.3) is the same data as Perceus Figure 9.

## 17. What it costs the programmer

Nothing has to be annotated, so the cost is invisible performance. The things a programmer learns:

- **Order matters.** Using a value after passing it to an FBIP function forces a copy (`example-bad` above). The fix is to reorder reads before the consuming call.
- **Constructor sizes matter.** Reuse pairs a matched constructor with an allocated one of the same size; FIP code pads constructors (`pad`, `Pad`) and introduces types like `Top` in splay trees to have a cell to reuse.
- **Mutual recursion is `div` and not `fip`-checkable as tail calls** in some cases; the `tmap` sample notes "due to the mutualy recursive group, the compiler always infers divergence".
- **Arrays are second-class.** Imperative array algorithms are slower than ADT code (README).
- **Warnings, not errors.** A `fip` violation is a warning, so CI must treat warnings as errors to rely on it.

Real checker output was not available as a test expectation; the messages are in [§4](#4-static-vs-runtime-what-is-checked-when). Example of a real type error about state that does involve memory: generalising an allocating value. **(real, `test/type/wrong/val1.kk.out`)**

```
test/type/wrong/val1@kk(2, 7): type error: effects do not match
 context : r
 term : r
 inferred effect: <alloc<global>|_e>
 expected effect: total
 because : Polymorphic values cannot have an effect
```

## 18. Rosetta: six small tasks

### 1. In-place map

**(real, `samples/learn/contexts.kk`; `map` in the stdlib is the same TRMC shape)**

```koka
tail fun map-tail( xs : list<a>, ^f : a -> e b ) : e list<b>
  match xs
    Cons(x,xx) -> Cons( f(x), xx.map-tail(f) )
    Nil        -> Nil

fun double-all( xs : list<int> ) : list<int>   // (sketch)
  xs.map-tail(fn(x) x * 2)
```

Memory: if `xs` is unique at run time, every `Cons` is reused and the recursion is a loop (TRMC), so no allocation and constant stack. If `xs` is shared, a new spine is allocated and `xs` is untouched. `tail` makes the compiler warn if TRMC does not apply. For a vector, use a `var` holding the vector and index assignment (sketch: `var v := vector(n,0); for(0,n - 1) fn(i) v[i] := v[i] * 2`), which updates in place when the vector is unique.

### 2. Call a closure twice

**(real, book "With Statements" for `twice`; capture is a sketch)**

```koka
fun twice(f)
  f()
  f()

fun apply-twice( f : a -> e a, x : a ) : e a    // (sketch)
  f(f(x))

fun demo()                                     // (sketch)
  val big = list(1,100000)
  val add-len = fn(n : int) n + big.length     // closure captures big (count +1)
  apply-twice(add-len, 0)                      // each call dups big's reference, then drops it
```

Memory: accepted. The closure is a heap block holding a counted reference to `big`. The first call happens while the closure is still needed for the second, so it dups `big`; the second call is the closure's last use, so the closure is freed and `big` moved into the body; `big` is freed when that body finishes with it. Nothing is copied.

### 3. Tree with parent pointers

Immutable data cannot point at its parent, so the program uses either a zipper (idiomatic) or `ref` cells (leaks unless cleared). **(real, FP² §1.1)**

```koka
type stree
  Node(left : stree, value : int, right : stree)
  Leaf

type szipper                       // the path back to the root, reversed: replaces parent pointers
  Root
  NodeL( up : szipper, value : int, right : stree )
  NodeR( left : stree, value : int, up : szipper )

fip fun left(t : stree, ctx : szipper) : (stree,szipper)
  match! t
    Node(l,x,r) -> (l, NodeL(ctx,x,r))   // the Node cell is reused for NodeL
    Leaf        -> (Leaf, ctx)
```

With references (sketch, not compiled): `struct node(value : int, parent : ref<global,maybe<node>>, children : ref<global,list<node>>)`. Setting a child's `parent` to its parent creates a cycle of counts that is never freed; the program must set the `ref`s to `Nothing`/`[]` before dropping the tree. Freeing the zipper version is automatic and stackless.

### 4. Open a file, use it, guarantee it is closed

**(real, book "Initially and Finally")**

```koka
fun with-file( path : string, action : () -> <fread,exn,filesys|e> a ) : <exn,filesys|e> a
  val h = fopen(path)
  with finally
    hclose(h)
  with fun fread()
    hreadline(h)
  action()
```

Memory: `hclose` runs on normal return and on any unwinding (`throw`, `final ctl`, async `discontinue`). If `action` calls a multi-shot operation, the file is closed once per completed strand. If the program never calls `with-file`'s `finally` path (e.g. stores `h` in a global and forgets it), nothing closes it. The book types use `filesys`; the 2026 stdlib's effect is named `fsys`.

### 5. Share a large immutable value between two concurrent tasks

**(sketch, using `std/os/task`; not compiled)**

```koka
import std/os/task

fun sum-twice( xs : list<int> ) : list<int>
  parallel([ fn() xs.sum, fn() xs.foldl(0, fn(a,x) a + x * 2) ])
```

Memory: no copy. Each task closure captures `xs`; starting the task marks the closure and everything reachable from it (the whole list) as thread-shared, a one-time walk. From then on every `dup`/`drop` on those cells is atomic, and the cells are never reused in place. On the JS backend the tasks run sequentially. The task bodies must be total.

### 6. Use after free / use after move

**(sketch, not compiled)**

```koka
fun main()
  val xs = list(1,1000000)
  val ys = xs.map(inc)      // "moves" xs into map ... unless xs is used again
  println(xs.length)        // accepted: the compiler inserts dup(xs) before the map call
  println(ys.length)
```

Accepted, and correct. There is no notion of a moved-from variable: because `xs` is used later, Perceus emits `dup(xs)` before `map`, the list is shared during `map`, and `map` takes its copying path. The cost is a full copy of the spine, with no diagnostic. Use after free cannot be written in safe Koka.

## 19. Takeaways as options

| Option | Cost |
| --- | --- |
| Precise RC inserted by the compiler, ownership passed into callees by default (garbage-free modulo reuse and borrowing) | Needs explicit control flow everywhere: Koka gets it from effect typing plus the monadic translation of handlers |
| Reuse tokens with drop-guided reuse (frame-limited, after Perceus) | Performance depends on an invisible count; one extra reference copies a whole spine |
| `fip`/`fbip`/`fip(n)` as checked, per-function annotations whose guarantee is conditional on run-time uniqueness | Warnings only; no guarantee at call sites; awkward with polymorphic comparisons and mutual recursion |
| Uniqueness types *on top of* RC, to remove the `is-unique` test where proved | Koka does not do this; FP² and Perceus name it as the combination; costs a type-level discipline |
| 0-means-unique count encoding with negative counts for thread-shared objects (one test per dup/drop) | 32-bit counts with a sticky range; never-freed objects possible |
| Thread-shared marking on publication instead of `Send`/`Sync` types | A one-time walk per publication; no static race freedom |
| Constructor contexts as a first-class, purely functional "pointer to a hole", copied along a context path when shared | Needs a per-object field index (Koka reuses an 8-bit header field) |
| Continuations as RC'd closure chains built by yield bubbling | Multi-shot is safe and cheap to share, but disables reuse for captured data while shared; general `ctl` allocates per operation |
| No cycle collector, cycles only through `ref` | Requires a language where inductive data cannot cycle; parent pointers become zippers or indices |
| Same Core for a GC target (JS) with RC passes skipped | Semantics preserved, in-place reuse lost on that target |

## Corrections applied to other pages

Applied on 2026-12-20, except those aimed at `perspectives/`, which are handled in the perspective documents.

These concern [memory-concepts.md](../../memory-concepts.md) (not edited):

1. **§4.2, the Perceus `drop` code** (`if (b->header.rc <= 1) drop_check(b)`) is accurate for the 2020 paper but not for the current runtime: since then the count is 0 for a unique object (`KK_HEADER` initialises to 0; "The reference count is 0 for a unique reference (for a faster free test in drop)", `kklib.h`), so the test is `rc <= 0` and thread-shared counts grow downward from −1. The paper's sentence "The drop_check function checks if the reference count is 1 to release it" describes the 2020 encoding, not the 2026 one.
2. **§4.5**, "only top-level functions may be passed to a `fip` function": true of the FP² calculus, not of the implementation, where `fip` functions take borrowed function parameters (`^f`) and the check is "modulo the borrowed function parameters" (`samples/learn/fip.kk`). Also, the primer says a `fip` function "is proven to execute with no allocation"; in the compiler a failing check is a warning, so the program still compiles.
3. **§12.8**, "Koka, Effekt JS backends use CPS-style translation": Koka's current JS backend uses the same evidence-passing monadic translation as the C backend (`enableMon` is on for every target and `codeGenJS` receives the same optimised Core). Selective CPS was the v1 JavaScript backend described in POPL 2017.
4. **§12.8**, Perceus "lives in `src/Backend/C/` only … (inferred from source layout)": confirmed from the call graph, not only the layout: `parcCore`, `parcReuseCore` and `parcReuseSpecialize` are called only from `genModule` in `src/Backend/C/FromCore.hs`, which only `codeGenC` reaches.
5. **§12.2**, "RC (Koka) … resuming twice dups what it holds": accurate; add that in the C runtime a resumption is a composed chain of frame closures (`kcompose`), dup'd frame by frame only when shared, and that calling a resumption after its clause returned without resuming is a fatal error since the 2026 `protect` mechanism.

## Sources

All read 2026-12-20.

- Koka repository `master` at `d370c014eb875fa8c6aaf269a6eedf6fbb21b6d2` (2026-12-19), shallow clone: <https://github.com/koka-lang/koka>
  - `kklib/include/kklib.h` (header, dup/drop/drop-reuse), `kklib/src/refcount.c` (count encoding, sticky range, stackless free, marking), `kklib/include/kklib/ref.h` and `kklib/src/ref.c` (thread-shared refs), `kklib/src/thread.c` (marking sites)
  - `lib/std/core/inline/hnd.c` (continuation composition, finalized resumptions), `types-cctx.h`/`.c`/`.js` (constructor contexts), `lib/std/core/types.kk`, `hnd.kk`, `unsafe.kk`, `undiv.kk`, `vector.kk`, `lib/std/os/task.kk`
  - `src/Compile/Options.hs` (flags and defaults), `src/Compile/CodeGen.hs`, `src/Backend/C/FromCore.hs`, `Parc.hs`, `ParcReuse.hs`, `src/Core/CheckFBIP.hs`, `src/Compile/TypeCheck.hs`
  - `test/parc/*` with expected `--showfcore` output; `test/type/wrong/val1.kk.out`; `test/finally/*`
  - Book sources `doc/spec/why.kk.md`, `tour.kk.md`, `getstarted.kk.md`; samples `samples/learn/fip.kk`, `contexts.kk`, `lazycons.kk`; `readme.md` (task list, benchmarks); `support/vscode/koka.language-koka/whatsnew.md`
- Reinking, Xie, de Moura, Leijen, *Perceus: Garbage Free Reference Counting with Reuse*, MSR-TR-2020-42 v4 (PLDI 2021): <https://www.microsoft.com/en-us/research/wp-content/uploads/2020/11/perceus-tr-v4.pdf> (read in full; proof appendix read for statements)
- Lorenzen, Leijen, Swierstra, *FP²: Fully in-Place Functional Programming*, MSR-TR-2023-19 (ICFP 2023): <https://www.microsoft.com/en-us/research/uploads/prod/2023/05/fbip.pdf> (body read in full; appendices for statements)
- Lorenzen, Leijen, *Reference Counting with Frame Limited Reuse*, MSR-TR-2021-30 v2 (ICFP 2022): <https://www.microsoft.com/en-us/research/wp-content/uploads/2021/11/flreuse-tr.pdf>
- Leijen, Lorenzen, *Tail Recursion Modulo Context: An Equational Approach*, POPL 2023: <https://www.microsoft.com/en-us/research/wp-content/uploads/2023/07/trmc-popl23.pdf>
- Lorenzen, Leijen, Swierstra, Lindley, *The Functional Essence of Imperative Binary Search Trees*, PLDI 2024: <https://www.microsoft.com/en-us/research/uploads/prodnew/2024/05/fiptree-full.pdf>
- Lorenzen, Leijen, Swierstra, Lindley, *First-order Laziness*, ICFP 2025: <https://antonlorenzen.de/papers/lazycons.pdf>
- Xie, Leijen, *Generalized Evidence Passing for Effect Handlers*, ICFP 2021: <https://www.microsoft.com/en-us/research/wp-content/uploads/2021/08/genev-icfp21.pdf>

The frame-limited reuse, TRMC, BST and laziness papers were read in full by a research assistant from text extractions, returning verbatim quotes with page numbers; Perceus, FP² and Generalized Evidence Passing were read directly.
