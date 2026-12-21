# ATS: memory model

ATS lets the programmer manage memory by hand, the way C does, and makes the type checker verify it. The device is the **view**: a linear proof such as `int @ l` ("an `int` is stored at address `l`") that must be presented to read, write or free that memory, and that disappears from the compiled code. Linear data types, stack variables, arrays, closures, locks and files are all built from views. Non-linear values (ordinary ML datatypes, boxed tuples, references, ordinary closures) need a garbage collector or leak; ATS2 ships none but links the Boehm collector on request. Back to [overview](overview.md); the compilation pipeline is on [runtime](runtime.md#pipeline).

Version read: ATS2 (ATS/Postiats) repository at 2026-12-20, book *Introduction to Programming in ATS*, and ATS3 (Xanadu) sources at 2026-12-15 where noted. Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and never compiled.

| | |
| --- | --- |
| Mechanism | Linear types and linear proofs of ownership (views), checked statically and erased; manual `malloc`/`free` underneath. Optional conservative GC (Boehm) for non-linear values |
| Decided when | Compile time: who owns each linear value and each memory location, when it is freed. Run time: nothing for linear code; GC scans for non-linear code if linked |
| Tracing GC? | Not built in. `-DATS_MEMALLOC_GCBDW` links Boehm–Demers–Weiser; without it, non-linear heap values are never freed |
| Reference counting? | No. Library-level `refcnt`/`shared` types exist, written with unsafe casts |
| Programmer annotations | Sorts (`t@ype` vs `vt@ype`), consume/preserve markers on every linear argument (`!T`, `!T >> U`, `&T`), proof arguments left of `\|`, `~`/`@` patterns, `fold@`/`free@`, view-change proof functions |
| What can go wrong at run time | Leaks of non-linear values without GC; anything behind `$UNSAFE` casts, `praxi`, or C code; stack overflow (non-tail recursion, large `var` arrays, `alloca`); OOM aborts; exceptions skipping frames that hold linear values (unverified) |

---

## 1. The model in one example

Doubling every element of a linear list in place. Read the comments top to bottom. **(real, book ch. 15, comments added)**

```ats
fun
list_vt_2x{n:nat}
  (xs: !list_vt (int, n) >> _): void =      // ! : borrowed for the call; >> _ : same type afterwards
(
  case+ xs of
  | @list_vt_cons                            // @ : unfold this heap node in place:
      (x, xs1) => let                        //     x, xs1 become variables (addresses of the two fields),
                                             //     the checker holds proofs int @ L1 and list_vt(int, n-1) @ L2
      val () = x := 2 * x                    // write through the field: needs int @ L1, gives it back
      val () = list_vt_2x (xs1)              // borrow the tail
      prval () = fold@ (xs)                  // proof step, erased: re-fold node + both field proofs into list_vt(int, n)
    in
      // nothing
    end
  | list_vt_nil () => ()
)
```

```ats
implement main0 () = {                                 // (sketch)
  val xs = $list_vt{int}(1, 2, 3)        // heap: three nodes from ATS_MALLOC, owned by xs
  val () = list_vt_2x (xs)               // no allocation; xs still owned here
  val () = println! ("xs = ", xs)
  val () = list_vt_free (xs)             // every node freed; omit this line and typechecking fails:
}                                        // "the linear dynamic variable [xs] needs to be consumed ..."
```

Who frees: the programmer, at a point the checker accepts. When: at the `list_vt_free` call (each `~list_vt_cons` pattern frees one node). No count, no GC, no runtime check. The generated C is the loop a C programmer would write, plus a recursion that C compilers turn into a loop only if it is a tail call (this one is not; the book's `list_vt_append` shows the tail-recursive pattern).

## 2. Where values live

| Place | How a value gets there | Freed by |
| --- | --- | --- |
| C locals / registers | Unboxed `t@ype` values (`int`, `double`, flat tuples `@(…)`, flat records `@{…}`, flat arrays `@[T][N]`) bound with `val` | Scope end |
| Stack variable | `var x: T = …`; its address is `addr@(x)`, its proof `view@(x)` | Scope end, and the checker demands the proof back (§5) |
| Stack array, stack closure | `var A = @[double][3](1.0)`, `var f = lam@ …`, `alloca` | Scope end |
| Heap, linear | `datavtype` constructors, `ptr_alloc`, `array_ptr_alloc`, `malloc_gc`, `cloptr` closures, `strptr`, `exn` values | Explicit: `~` patterns, `free@`, `*_free` functions |
| Heap, non-linear | `datatype` constructors, boxed tuples `'(…)`, records `'{…}`, `ref`, `cloref` closures, `$delay` thunks, `arrayref` | Boehm GC if linked, otherwise never |
| Static data | `var` at top level; the book's statically allocated list | Never |

**Boxed vs unboxed is in the sort.** A `type` is one machine word (a pointer); a `t@ype` has any size known per instance. Polymorphic functions take boxed types only; templates take any size (`fun{a:t@ype}`), which is how generic code stays unboxed ([type-system](type-system.md#sorts)).

**Layout is C's.** A flat record is a C struct; a datatype node is `{ int contag; T0 atslab__0; T1 atslab__1; }` behind a pointer, and nullary constructors are null pointers ([runtime](runtime.md#ffi-ats-and-c-share-data-representation)). Size is visible: `sizeof(a)` is a static term, so `array_v` can say element `i` is at `l + i*sizeof(a)`. The book: "it is essential for a programmer to acquire a solid understanding of low-level data representation."

Statically allocated list nodes, for embedded code with no allocator. **(real, book ch. 8, abridged)**

```ats
var nodes = @[list_node_][N]()     // static allocation of N unboxed nodes
val () = loop (addr@nodes, 0)      // link them up with unsafe C-style code
val xs_static = $UN.castvwtp0{list(int,N)}((view@nodes|addr@nodes))
```

## 3. Who frees, and when

### Linear values: the programmer, checked

Allocation returns memory **plus** a capability to free it. **(real, book ch. 16)**

```ats
fun malloc_gc {n:nat}(n: size_t n) : [l:agz] (b0ytes n @ l, mfree_gc_v (l) | ptr l)
fun mfree_gc {l:addr}{n:nat} (pfat: b0ytes(n) @ l, pfgc: mfree_gc_v (l) | p: ptr l): void
fun{a:vt0p} ptr_alloc () :<> [l:agz] (a? @ l, mfree_gc_v (l) | ptr l)
fun ptr_free {a:t@ype}{l:addr} (pfgc: mfree_gc_v (l), pfat: a @ l | p: ptr l):<> void
```

`agz` = non-null address; `b0ytes(n)` = `n` uninitialized bytes; `a?` = an uninitialized `a`. `mfree_gc_v(l)` is "a form of capability that allows allocated memory at location L to be freed", and "the first form of view we have encountered that is not built on top of any at-views". To call `ptr_free` you need both the capability and a proof that the cell holds an `a`, so you cannot free twice, free stack memory, or free something you did not allocate.

For `datavtype`s the compiler inserts the `free`: `~C(…)` in a pattern frees the matched node "immediately after xs matches the pattern"; `free@` frees a node left unfolded by `@C(…)` (book ch. 15).

### Non-linear values: GC or nothing

The book is direct about it. On closures passed to `ifold2`: "this closure-function is of no further use after the call returns and the memory it occupies can only be properly reclaimed through garbage collection (GC). Therefore, calling functions like sqrmodsum can readily result in memory leaks in a setting where GC is not available." On references: "Every call to sumup creates two references in heap and leaves them there when it returns."

### What runs at run time

| Operation | Cost |
| --- | --- |
| Reading/writing through a pointer with a view | One C load/store; proofs erased |
| `fold@`, `prval`, view changes, `array_v_split` | Nothing (proof code is erased) |
| Linear allocation / free | `ATS_MALLOC` / `ATS_MFREE` (libc, Boehm, or user allocator; [runtime](runtime.md#memory-runtime)) |
| `~` pattern | Pattern match + `ATS_MFREE` of the node (nothing for null constructors) |
| Non-linear allocation | `ATS_MALLOC`; reclaimed by Boehm's conservative mark-sweep if linked |
| Array indexing with an index proof (`arrayref_get_at`) | No bounds check: "these two function templates do not incur any run-time array-bounds checking" |

## 4. Static vs runtime: what is checked when

| Property | When | By what |
| --- | --- | --- |
| No use after free, no double free (linear code) | Compile time | Linear views: the proof is consumed by `free` and no longer available |
| No leak of linear values | Compile time | A linear variable "needs to be consumed" at scope end |
| No dangling stack pointer | Compile time | `view@(x)` must be present at the end of `x`'s scope |
| Pointer arithmetic stays in bounds | Compile time | Address arithmetic in `array_v`/`slseg_v` indices, Fourier–Motzkin solver |
| Array index in bounds | Compile time (indexed arrays) or run time (`arrszref`, raises `ArraySubscriptExn`) | Index constraints / runtime check |
| Initialization before read | Compile time | `T?` vs `T` in views and `&T? >> T` arguments |
| Null checks | Compile time | `agz` sort; `option_v(v, l > null)` from allocators that can fail |
| Non-linear memory reclaimed | Run time (Boehm) or not at all | |
| Data races | Not at all for non-linear shared data; linear locks make "forgot to unlock" a type error | §11 |
| Safety of `$UNSAFE` casts, `praxi`, C code | Not at all | Trusted |
| Stack overflow | Not at all | Tail calls recommended; `alloca` discouraged |

## 5. Aliasing, sharing and mutation

### Views make aliasing explicit

A pointer `p: ptr(l)` is freely copyable; the proof `a @ l` is not. Reading or writing consumes the proof and returns it. **(real, book ch. 13)**

```ats
fun{a:t@ype} ptr_get0 {l:addr} (pf: a @ l | p: ptr l): (a @ l | a)
fun{a:t@ype} ptr_set0 {l:addr} (pf: a? @ l | p: ptr l, x: a): (a @ l | void)
fun{a:t@ype} ptr_get1 {l:addr} (pf: !a @ l >> a @ l | p: ptr l): a     // same, without threading
```

Two copies of a pointer can both exist; only one proof exists, so only one place can use the memory at a time. That is aliasing control without a borrow checker: aliases of the address are harmless, aliases of the permission are impossible. The surface syntax hides the threading: `!p` finds a proof for `p`'s address "among all the currently available proofs". **(real, book ch. 13)**

```ats
fn{a:t@ype} swap1{l1,l2:addr} (pf1: !a@l1, pf2: !a@l2 | p1: ptr (l1), p2: ptr (l2)) : void = let
  val tmp = !p1 in !p1 := !p2; !p2 := tmp
end
```

### Borrowing is "take out, put back"

There are no lifetimes. A borrow is either a `!` argument (the callee must return the value or proof with the stated type) or an explicit **view change**: a proof function that splits a view into a part and a linear function to restore the whole. **(real, `prelude/basics_sta.sats`; book ch. 14)**

```ats
viewdef vtakeout (v1: view, v2: view) = (v2, v2 -<lin,prf> v1)

prfun array_v_takeout {a:t@ype}{l:addr}{n,i:nat | i < n}
  (pfarr: array_v (a, l, n)) : (a @ l+i*sizeof(a), a @ l+i*sizeof(a) -<lin,prf> array_v (a, l, n))

implement{a} arrget{l}{n,i} (pf | p, i) = x where {
  prval (pf1, fpf2) = array_v_takeout{a}{l}{n,i} (pf)
  val x = ptr_get1<a> (pf1 | ptr_add<a> (p, i))
  prval () = pf := fpf2 (pf1) // putting the cell and the rest together
}
```

`-<lin,prf>` is a linear proof function: "Once a linear function is applied, it is consumed and the resource in it, if not reclaimed, moves into the result it returns."

### Arrays split by index arithmetic

An array view is a list of at-views; splitting at `i` gives two arrays, so two loops can own disjoint halves. **(real, book ch. 14)**

```ats
dataview array_v (a:t@ype+, addr(*beg*), int(*size*)) =
  | {l:addr} array_v_nil (a, l, 0)
  | {l:addr}{n:nat} array_v_cons (a, l, n+1) of (a @ l, array_v (a, l+sizeof(a), n))

prfun array_v_split {a:t@ype}{l:addr}{n,i:nat | i <= n}
  (pfarr: array_v (a, l, n)) : (array_v (a, l, i), array_v (a, l+i*sizeof(a), n-i))
```

### In-place update of linear data

`@C(x, y)` unfolds a node so its fields are assignable variables; `fold@` re-folds it, possibly at a different type (a list of length `m` becomes `m+n` in `append`). Partially built nodes are first-class: `list_cons{a}{0}(x, _)` allocates a node with an uninitialized tail, which enables tail-recursive (destination-passing) `append` and `map` on *non-linear* lists too (book ch. 15, `append2`).

### Mutation of non-linear data

`ref(T)` cells and `arrayref` arrays are shared and mutable with no ownership tracking, like ML. In the theory, a reference is a pointer with a **persistent** (boxed, duplicable) view `!(T @ l)`: "persistent stateful views are intuitionistic and proofs of such views can be duplicated … it is incorrect to assume that a persistent view □V implies the ephemeral view V" (Xi and Zhu, *To Memory Safety through Proofs*).

## 6. Linearity, affinity, uniqueness in the types

**Linear**, by sort, enforced. A linear value is one that must be used exactly once; ATS rejects both dropping and duplicating it. (Affine = at most once; unique = only one reference exists. See [concepts §6](../../concepts.md#6-affine-and-linear-values).)

| Sort | Linear? | Examples |
| --- | --- | --- |
| `type`, `t@ype` | no | `int`, `list(a, n)`, `string`, `ref(a)` |
| `vtype`/`viewtype`, `vt@ype`/`viewt@ype` | yes | `list_vt(a, n)`, `strptr(l)`, `exn`, `cloptr`, `FILEptr(l, m)` |
| `prop` | no | `MUL(m, n, p)` |
| `view` | yes | `a @ l`, `mfree_gc_v(l)`, `locked_v` |

"For each viewtype VT, we may assume the existence of a view V and a type T such that VT is equivalent to (V | T) … the linearity of a viewtype comes entirely from the view part residing within it" (book ch. 13). Non-linear types are a subsort of linear ones (`t@ype` values can be used where `vt@ype` is expected), so one template `{a:vt0p}` serves both, and functions like `list_vt_free` require non-linear elements (`list_vt(a?, n)` in the tutorial version) while `g_free<x0>` frees linear elements in ATS3.

Annotations are explicit and per argument: no inference of borrow vs move.

| Syntax | Meaning |
| --- | --- |
| `x: T` (T linear) | Consumed |
| `x: !T` | Preserved (borrowed for the call) |
| `x: !T >> U` | Preserved, type changes to `U` |
| `x: &T >> U` | Call by reference: a left-value (variable) whose content changes type |
| `#[b:bool]` in the result | Lets `>>` mention a value only known after the call |
| `~T` (ATS3) | Consumed, the ATS3 spelling |

Polymorphism over linearity exists through the sort hierarchy (`vt@ype` accepts both). There is no uniqueness type and no affine mode; ATS3's pattern modifiers (`!`, `~`, `@`) are uniform across constructs and its linearity checker (`xsyncpy`, functioning since 2026-02-22) runs on a copy of the typed AST after the ML-style pass.

## 7. Closures

ATS distinguishes four kinds of function in the type, by where the environment lives and who frees it.

| Kind | Arrow | Environment | Freed by | Copyable / callable twice |
| --- | --- | --- | --- | --- |
| Envless | `->` | none (C function pointer) | n/a | yes / yes |
| GC'd closure | `-<cloref1>` | heap | GC or leaked | yes / yes |
| Linear closure | `-<cloptr1>`, `-<lincloptr1>` | heap | `cloptr_free`, or the compiler after its last call | no / yes when passed as `!f` |
| Flat (stack) closure | `-<clo1>` on a `&` argument, built with `lam@`/`fix@` | caller's stack frame | stack pop | no (it is a left-value) / yes |

A function literal that only captures toplevel names or that is applied directly is compiled without a closure ("what happens during compilation is that the first implementation of sum and loop gets translated, more or less, into the second implementation, and there is no actual creation of closures at run-time"). A linear closure, created, used for every element, and freed. **(real, book ch. 13)**

```ats
fun{a:t@ype}{b:vt@ype} list_map_cloptr{n:int}
  (xs: list (a, n), f: !(a) -<cloptr1> b) : list_vt (b, n) = ...

val f = lam (x: int): int =<cloptr1> x * len
val ys = list_map_cloptr<int><int> ($UNSAFE.list_vt2t(xs), f)
val () = cloptr_free($UNSAFE.castvwtp0{cloptr(void)}(f))    // "this is a safe cast" per the book
```

Stack closures with no heap at all, as used on an 8-bit Arduino. **(real, tutorial `CHAP_STKCLO`)**

```ats
fun ifold_{n:nat} (n: int(n), fopr: &(res, natLt(n)) -<clo1> res, ini: res) : res = ...
fun dotprod_ {n:nat} (n: int(n), A: arrayref(res, n), B: arrayref(res, n)) : res = let
  var fopr = lam@(res: res, i: natLt(n)): res => res + A[i]*B[i]   // unboxed closure in this frame
in
  ifold_(n, fopr, 0.0)                                              // passed by reference
end
```

Templates usually replace closures altogether: "In ATS2, linear closure-functions become much less important as programming with higher-order functions in a setting without GC can be more conveniently achieved through the use of templates" ([metaprogramming](metaprogramming.md#templates-as-functors-and-as-closure-free-higher-order-functions)). Currying allocates a closure per partial application; for `fun acker3 (m:int) = lam (n:int): int = acker (m, n)`, "the compiler of ATS (ATS/Postiats) inserts code that automatically frees the linear closure-function generated from evaluating acker3(3) after the evaluation of acker3(3)(4) finishes" (tutorial `CHAP_CLOPTR`).

Closures cannot be sent across processes (no serialization, [runtime](runtime.md#serialization-of-values-and-closures)). Sending to another thread requires a linear closure (`athread_create_cloptr` takes `-<lincloptr1>`).

## 8. Cyclic and shared data

### Cycles need dataviews, not dataviewtypes

A `datavtype` is a tree of owned nodes: it cannot express a back pointer. The book on root-insertion into a tree: doing it tail-recursively needs "binary search trees with parental pointers … which can be done with dataviews but not with dataviewtypes". Dataviews describe arbitrary shapes as linear proofs over addresses, e.g. list segments ending anywhere, including back at the start. **(real, book ch. 14)**

```ats
dataview slseg_v (a:t@ype+, addr(*beg*), addr(*end*), int(*length*)) =
  | {l:addr} slseg_v_nil (a, l, l, 0) of ()
  | {l_fst:agz}{l_nxt,l_end:addr}{n:nat}
    slseg_v_cons (a, l_fst, l_end, n+1) of ((a, ptr l_nxt) @ l_fst, slseg_v (a, l_nxt, l_end, n))
```

The PADL 2005 paper builds a circular buffer as two list segments, `slseg(a, m, first, last)` and `slseg(top, n-m, last, first)`, and reports doubly-linked lists and "doubly-linked binary trees" (AVL and splay trees) handled with dataviews in the ATS1 library. A cyclic structure owned through views is freed by walking it with the proofs, like any other.

### What the library actually does

The ATS2 doubly-linked list is an abstract linear type with trusted axioms, implemented with casts ([verification](verification.md#what-gets-proved-in-practice)). Its interface still guarantees the outer protocol: you can only free an empty-to-the-right list (`dllist_free {r:int} (xs: dllist (INV(a), 0, r))`).

### Shared immutable data

Non-linear values are shared freely (pointer copies) and need GC to reclaim. Linear values cannot be shared. Between those, the library offers counted sharing: `refcnt(a)` (`refcnt_incref (!refcnt(a)): refcnt(a)`, `refcnt_decref_opt (rfc: refcnt(a)): Option_vt(a)` returning the payload to the last owner), whose implementation notes "This implementation does not support locked counting", and the book's lock-protected `shared(a)` (§11). Both are ordinary library code with unsafe casts, not compiler features. There is no cycle collection.

## 9. Resources that are not memory

Files, locks, timers and sockets are linear abstract types or carry linear views, so "close it exactly once" is a type obligation. There are no destructors: resources are consumed by calling the function that releases them. **(real, `libats/libc/SATS/stdio.sats`)**

```ats
fun fopen{m:fm} (path: NSH(string), fmode(m)) :<!wrt> FILEptr0(m) = "mac#%"     // may be null
fun fclose1 {l:addr}{m:fm} (filp: !FILEptr(l, m) >> ptr(l)) :<!wrt>
  [i:int | i <= 0] (option_v (FILE_v (l, m), i < 0) | int i) = "mac#%"
```

`FILEptr(l, m)` is linear, indexed by its address and mode; `fclose1` turns it into a plain pointer and, if close fails (`i < 0`), hands back the `FILE_v` view so the caller still owns an open file. A non-linear `FILEref` also exists for code that does not want the discipline (`fileref_close`), with no leak checking.

Linear abstract "objects" are the general pattern. **(real, book ch. 16)**

```ats
absvtype timer_vtype
vtypedef timer = timer_vtype
fun timer_new (): timer
fun timer_free (x: timer): void
fun timer_start (x: !timer): void
```

On error paths: values returned in `Option_vt`/`option_v` force the caller to consume whichever branch occurred. Exceptions jump with `longjmp`, so nothing in skipped frames runs; whether the checker rejects a `$raise` while linear values are live was not established (unverified). Program abort (`assertloc`, failed `val-` match, OOM) releases nothing.

## 10. Effects, continuations and async

No continuations, no effect handlers, no fibers, no async ([effects](effects.md)). Laziness has a linear form: `$ldelay(e1, e2)` builds a linear thunk where `e2` frees everything `e1` captured if the thunk is freed unforced (`lazy_vt_free`, prefix `~`), so infinite streams run without GC. **(real, tutorial `CHAP_STREAM_VT`)**

```ats
fun from(n: int): stream_vt(int) = $ldelay(stream_vt_cons(n, from(n+1)))
```

`$delay` (non-linear, memoized) requires GC; "it is not allowed to apply $delay to a linear value" (error string in `src/pats_trans3_dynexp_up.dats`). Exceptions are linear heap values, freed by `~` in the handler, implemented with `setjmp`/`longjmp` and `alloca`'d frames.

## 11. Concurrency

Threads are pthreads. A thread's body is a linear closure, so linear data moves into the thread with it. **(real, `libats/SATS/athread.sats`)**

```ats
fun{} athread_create_cloptr_exn (fwork: ((*void*)) -<lincloptr1> void): lint(*tid*)
```

| Sharing pattern | Safety |
| --- | --- |
| Linear data moved into a thread | Checked: the creator no longer has it |
| Linear data behind a lock (`shared(a)`) | Checked at the interface: `shared_lock` returns `(locked_v \| a)`, `shared_unlock` consumes both; implementation uses unsafe casts and a spin lock |
| Non-linear heap data (`ref`, `arrayref`, `datatype`) captured by two threads | Not checked: data races possible; reclaimed only by a GC (Boehm must be built thread-aware, not verified for ATS's integration) |
| Linear channels (`channel(a)`), session-typed channels | Checked protocol; queue invariants partly trusted ("programmer-centric") |
| `refcnt(a)` | Not thread-safe: "does not support locked counting" |

There is no data-race-freedom theorem for full ATS2; the session-types paper proves global progress (no deadlock) for its linearly typed multi-threaded λ-calculus, which can be "readily embedded into ATS".

## 12. Escape hatches

| Hatch | What it does | Source |
| --- | --- | --- |
| `$UNSAFE.cast{to}(x)`, `castvwtp0` (consumes), `castvwtp1` (borrows) | Retype any value, linear or not | `prelude/SATS/CODEGEN/unsafe.atxt` |
| `castview0`, `castview1`, `cast2void` | Conjure or discard any view | same |
| `$UN.ptr0_get<T>(p)`, `ptr0_set<T>(p, x)` | Read/write a raw `ptr` without a view ("inherently unsafe") | book ch. 8 |
| `praxi`, `extern prfun` | Assume any proof | everywhere |
| `%{ … %}`, `ext#`, `mac#`, `$extfcall` | Arbitrary C | book ch. 8 |
| `alloca`, `array_ptr_alloca_tsz` | Stack allocation, typed so the memory cannot escape: returns `(bytes(n) @ l, bytes(n) @ l -> void@dummy \| ptr(l))` | book ch. 16 |
| `ATS_MEMALLOC_USER` | Custom allocator for every `ATS_MALLOC` | `ccomp/runtime/pats_ccomp_memalloc.h` |

Writing in "unsafe C-style" is presented as normal practice: "I myself do unsafe C-style programming in ATS frequently, and I see it as a necessary skill for anyone who not just only wants to be able to write code in ATS but also wants to do it highly productively" (book ch. 8). A real `strcmp` in that style. **(real, book ch. 8, abridged)**

```ats
staload UN = "prelude/SATS/unsafe.sats"
implement strcmp (str1, str2) = let
  fun loop (p1: ptr, p2: ptr): int = let
    val c1 = $UN.ptr0_get<uchar> (p1)
    val c2 = $UN.ptr0_get<uchar> (p2)
  in
    case+ 0 of
    | _ when c1 > c2 =>  1
    | _ when c1 < c2 => ~1
    | _ => if $UN.cast{int}(c1) = 0 then 0 else loop (ptr0_succ<uchar> (p1), ptr0_succ<uchar> (p2))
  end
in loop (string2ptr(str1), string2ptr(str2)) end
```

## 13. What can still go wrong

| Failure | Possible? | Notes |
| --- | --- | --- |
| Use after free, double free | Not in linear code without casts | Possible through `$UNSAFE`, `praxi`, C code, or non-linear references to memory also held linearly (`castvwtp1` "treating a linear string as a nonlinear one temporarily") |
| Leaks | Yes for non-linear values without GC; ruled out for linear values the checker sees | Book: closures, curried functions, `ref` cells and boxed tuples leak without GC |
| Leaks via exceptions | Possible (unverified whether rejected) | `longjmp` skips frames |
| Out-of-bounds access | Not with indexed arrays and views | `arrszref` checks at run time instead |
| Null dereference | Not through views (`agz`) | Possible with `$UN.ptr0_get` |
| Stack overflow | Yes | Non-tail recursion on long lists; `var` arrays ("allocating large arrays in the call frame … can greatly increase the likelihood of stack-overflow"); `alloca` ("can readily lead to a crash for which the cause is often very difficult to determine") |
| Out of memory | `_exn` allocators raise/abort; `ptr_alloc_opt` returns `option_v(a? @ l, l > null)` | Caller chooses |
| GC pauses | Only if Boehm is linked | Conservative, non-moving |
| Fragmentation | Left to the allocator | No compaction |
| Integer overflow in sizes | Possible | Index arithmetic is unbounded; machine `size_t` is not ([type-system](type-system.md#soundness-and-known-holes)) |

## 14. Proofs and erasure

The type system is the memory prover. Views are linear propositions in a fragment of linear logic, and the PADL 2005 paper notes the correspondence: the rule that lets a function's view be extended with untouched views "essentially corresponds to the frame rule" of separation logic. The formal treatment (*To Memory Safety through Proofs*) defines when a store "meets" a view (`T@L` is met by the state mapping `L` to a value of type `T`; `V1 ⊗ V2` by disjoint union of states) and proves the type system sound with respect to it.

Erasure: everything left of `|`, every `prval`, `prfun`, `fold@`, view change and static argument is removed before C generation. The ICFP 2005 theorem (evaluation of the erasure matches evaluation of the original) relies on proofs being total, so proof functions need termination metrics and positivity. A proof about memory therefore costs nothing at run time and does not exist in the binary.

Proof obligations can be weakened by trusted axioms with no record of which ones a function depends on ([verification](verification.md#the-trusted-base-and-its-holes)).

## 15. Other targets

ATS2's atscc2js/php/py3/erl/scm backends use their own small libraries without views or pointers; memory is the host GC and the linear discipline is unused beyond what the libraries' `list_vt`/`stream_vt` types require (freeing on those targets was not verified in the runtime source). ATS3 compiles only to GC'd languages today (JS, Python, Scheme, Perl, Ruby); its C backend (`xats2xc`, from February 2026) is where "closure formation" and data layout are being worked out ([runtime](runtime.md#ats3-dynamic-language-targets-first)).

## 16. Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| Arduino Uno (2 KB SRAM): seven examples in ATS within 50 bytes of C (1,173–1,571 vs 1,135–1,635 bytes), no GC, no malloc, closures on the stack | Okabe and Xi, ML Workshop 2015, Table 1 | Measured, small programs |
| Merge/insertion/quick sort on linear lists allocate nothing; merge sort "can readily rival its counterpart in C in terms of both time-efficiency and memory-efficiency" | Book ch. 15 | Code shown, no numbers |
| Linear streams: "One can readily use a tool like valgrind to verify that the implementation given above leaks no memory" | Tutorial `CHAP_STREAM_VT` | Suggested, not reported |
| "ATS can be as efficient as C/C++ both time-wise and memory-wise"; linear types give "surprisingly small (memory) footprint" | ATS home page | Vendor claim |
| Benchmarks Game placings near C (about 2008–2012), partly with embedded C | Secondary ([runtime](runtime.md#performance-evidence)) | Low |

No measurement comparing ATS's linear style with GC'd ATS, or with Rust, was found.

## 17. What it costs the programmer

**Two programming styles.** Each data structure and higher-order function exists twice: `list0`/`list` (GC) and `list_vt` (linear); `cloref` and `cloptr`; `$delay` and `$ldelay`; `ref` and `var`. Converting needs casts (`list_vt2t`, `$UNSAFE.castvwtp0{cloptr(void)}(f)` "a safe cast"). Practitioners describe ATS as "effectively two languages" (gkbrk.com blog).

**Proof plumbing.** The book on `swap0`: "Compared to a corresponding implementation in C, the verbosity of this one in ATS is evident … the need for threading linear proofs through calls to functions that make use of resources can often result in a lot of administrative code to be written." And on the `slist_v` examples: "it is evident that the code in ATS is a lot more verbose than its counterpart in C. However, the former is also a lot more robust."

**A recommended workflow that writes the program twice.** "When handling a complex data structure, I myself often try to first use a datatype to model the data structure and implement some functionalities of the data structure based the datatype. I then change the datatype into a corresponding dataviewtype and modify the implementation accordingly" (book ch. 15).

**Errors.** Linearity errors name the variable; constraint errors print internal terms. Format strings from the compiler (`src/pats_trans3_env_dvar.dats`, `pats_trans3_dynexp_up.dats`) and a real output from 2026 (bats-lang/bridge PR #252):

```
error(3): the linear dynamic variable [xs] needs to be consumed but it is preserved with the type [...] instead.
error(3): the linear dynamic variable [xs] is no longer available.
error(3): a value matching this pattern may not be freed: it contains a linear component of the following type: [S2Ecst(platform_fact)].
error(3): unsolved constraint: C3NSTRprop(C3TKmain(); S2Eapp(S2Ecst(le); ...)))
```

**Awkward or impossible patterns.**

| Pattern | Status |
| --- | --- |
| Parent pointers, doubly linked structures | Dataviews with address arithmetic, or an abstract type implemented with casts |
| Sharing a structure between two owners | Library refcount/lock types, or non-linear + GC |
| Storing closures in data without GC | Linear closures, freed explicitly |
| Higher-order code without allocation | Templates, or stack closures passed by reference |
| Generic code over linear and non-linear elements | `vt@ype` templates plus `g_free`-style element hooks |
| Writing a library data structure fully proved | Possible in principle; the library mostly does not |

## 18. Rosetta: six small tasks

### 1. In-place map

The linear list version is §1's `list_vt_2x` (real): fields unfolded with `@`, written, re-folded; no allocation. For an array, the view says where every element is; the loop walks it by splitting off the head. **(sketch, after the book's `array_ptr_tabulate`)**

```ats
fun double_all {l:addr}{n:nat} .<n>.
  (pf: !array_v (int, l, n) | p: ptr l, n: int n): void =
  if n > 0 then let
    prval array_v_cons (pf1, pf2) = pf      // int @ l  and  array_v (int, l+sizeof(int), n-1)
    val () = !p := 2 * !p                   // write through the head
    val () = double_all (pf2 | ptr_succ<int> (p), n-1)
    prval () = pf := array_v_cons (pf1, pf2)
  in
    // nothing
  end else ()
```

Memory: none allocated, none freed; the caller keeps the array's view and its `mfree_gc_v` capability. The tail call becomes a C loop.

### 2. Call a closure twice

Three ways, by who frees the environment. **(real, book ch. 3: `twice` with GC'd closures)**

```ats
typedef I (a:t@ype) = a -<cloref1> a
fn{a:t0p} twice (f: I(a)):<cloref> I(a) = lam (x) => f (f (x))
```

**(sketch)** Linear closure borrowed with `!`, so it can be called any number of times and freed once:

```ats
fun apply_twice (f: !(int) -<cloptr1> int, x: int): int = f (f (x))

fun test (xs: list0 (int)): int = let
  val f = lam (y: int): int =<cloptr1> y + list0_length (xs)   // captures a GC'd list (heap value)
  val r = apply_twice (f, 1)
  val () = cloptr_free ($UNSAFE.castvwtp0{cloptr(void)}(f))      // the closure's own block freed here
in r end
```

**(sketch)** No closure: a template whose "function argument" is implemented locally (`implement apply_twice$f<> (x) = …`), compiled to direct calls. Memory: `cloref` needs GC; `cloptr` is one heap block freed explicitly (its captured `list0` still needs GC); the template allocates nothing. Whether a linear closure may capture a *linear* value (for example a `list_vt`) and free it when the closure is freed was not established from the sources (unverified).

### 3. Tree with parent pointers (or a doubly linked list)

Using the library's doubly linked list, whose interface is linear and indexed by the cursor position. **(sketch over the real `libats/SATS/dllist.sats` interface)**

```ats
staload "libats/SATS/dllist.sats"
val xs = dllist_make_list<int> ($list{int}(1, 2, 3))   // dllist (int, 0, 3): cursor at the front
val x0 = dllist_get_elt<int> (xs)                      // needs Dllist1: at least one element at/after cursor
val () = dllist_free<int> (xs)                          // only allowed with the cursor at the front (f = 0)
```

Memory: three heap nodes with next and prev pointers, freed by `dllist_free`; the safety argument is the interface (indices `f`, `r` and `praxi` lemmas), the implementation uses casts on raw `g2node`s. A fully proved alternative uses a dataview over addresses like `slseg_v` with a back-pointer field; the PADL 2005 paper reports doubly-linked binary trees done that way in ATS1, but no source code was read for this page. Rejection case: a `datavtype` node with a parent field cannot be written, because a child would need to own its parent.

### 4. Open a file, use it, guarantee it is closed

**(sketch over the real `stdio.sats` signatures)**

```ats
fun first_char (path: string): int = let
  val fp = fopen (path, file_mode_r)          // FILEptr0(r): linear, may be null
in
  if FILEptr_is_null (fp) then let
    prval () = FILEptr_free_null (fp)         // a null FILEptr must still be consumed (a praxi)
  in ~1 end
  else let
    val c = fgetc1 (pfmode | fp)              // borrows fp; pfmode: fmlte(m, r()), "mode allows reading"
    val () = fclose_exn (fp)                  // consumes fp; raises if close fails
  in c end
end
```

If the `fclose_exn` line is deleted, typechecking fails with "the linear dynamic variable [fp] needs to be consumed but it is preserved with the type [...] instead" (format from `src/pats_trans3_env_dvar.dats`). If a failure in the middle step is an exception, nothing closes the file: `longjmp` skips this frame, and whether the checker forbids raising here was not established (unverified). If the middle step returns an error value instead, the linear `fp` must be closed on that path too, which the checker enforces. `FILEptr_is_null`, `FILEptr_free_null` (`praxi … {l:alez} (p0: FILEptr(l, m)):<prf> void`) and `fgetc1 {m:fm} (pf: fmlte(m, r()) | inp: !FILEptr1(m))` are real `stdio.sats` declarations; how `pfmode` is obtained for mode `r` was not looked up, so the snippet stays a sketch.

### 5. Share a large immutable value between two concurrent tasks

**(sketch)** With Boehm GC linked, a non-linear array is a pointer both threads may read:

```ats
val table = arrayref_make_elt<int> (i2sz(10000000), 0)     // GC'd, non-linear: freely shared
val _ = athread_create_cloptr_exn (llam () => println! (table[0]))
val _ = athread_create_cloptr_exn (llam () => println! (table[1]))
```

No copy; reclaimed by the GC; no race checking (the type allows writes too). Without GC, the linear way is a counted, lock-protected handle from the book's `shared(a)`: each thread gets its own `shared_ref` copy (moved into its linear closure), reads under `shared_lock`/`shared_unlock`, and calls `shared_unref`; the last caller receives the payload back in `Some_vt` and frees it. That serializes reads behind one spin lock. An option the sources did not show: splitting an array view across threads for disjoint *writes* (possible in principle with `array_v_split`). `llam` as the linear-closure literal for threads is from the session-types paper's code; exact thread-closure syntax is unverified.

### 6. Use after free / use after move

**(sketch)** Rejected at compile time:

```ats
val xs = $list_vt{int}(1, 2, 3)
val () = list_vt_free (xs)          // consumes xs
val n = list_vt_length (xs)         // error(3): the linear dynamic variable [xs] is no longer available.
```

The message format is from `src/pats_trans3_dynexp_up.dats`; the line/offset prefix is omitted. The same applies to pointers: after `ptr_free (pfgc, pfat | p)` the variable `p` still exists (pointers are plain values), but no proof `a @ l` remains, so `!p` fails to find a proof for `p`'s address and the program is rejected. With `$UN.ptr0_get` the read compiles and is undefined behaviour in C. For non-linear values there is no "move": giving a `list0` away leaves it usable, and GC (or a leak) handles the rest.

## 19. Takeaways as options

| Option | What it gives | What it costs |
| --- | --- | --- |
| Ownership as a linear proof (`T @ L`), erased | Memory safety for raw pointers, pointer arithmetic and manual `free` at zero runtime cost; C data layout | Proof threading on every signature; programmers fall back to casts for complex structures |
| Allocation returns a free-capability (`mfree_gc_v`) | Cannot free stack/static memory or free twice; allocators are pluggable | One more proof per allocation |
| Linear datatypes with freeing (`~`) and in-place (`@`, `fold@`) patterns | Functional-looking code that reuses nodes and frees them, tail-recursive destination passing | `fold@` bookkeeping; no back pointers |
| Views over addresses for arbitrary shapes (segments, cycles) | Doubly linked and cyclic structures provably safe | Hard enough that the library implements them with casts |
| `!T >> U` type changes on borrowed arguments | Typestate (initialized/uninitialized, open/closed, length changes) | Hard to read; no inference |
| Four closure kinds in the type | Precise control of who frees an environment; stack closures for embedded targets | Higher-order APIs come in several versions |
| Templates instead of closures | Zero-allocation higher-order code | Compile-time only; instance-resolution errors |
| Non-linear values as an opt-in GC'd world | Familiar ML programming when performance does not matter | Two styles in one language; leaks without GC; no race checking for shared mutable data |
| Error results that return the resource proof (`fclose1`) | Ownership after failure is explicit | Every error path handles proofs |
| Linear lazy thunks with a free-expression (`$ldelay`) | GC-free infinite streams | A second expression per suspension |

## Corrections applied to other pages

<a id="corrections-to-other-pages"></a>Applied on 2026-12-20, except those aimed at `perspectives/`, which are handled in the perspective documents.

- [memory-concepts.md §12.11](../../memory-concepts.md#1211-dependent-types-and-linearity) answers "Does linearity remove the GC?" with "Not in any shipping dependently typed language". ATS2 is a shipping (2013, last release 2020) language with DML-style dependent types where linear code runs with no GC at all (the Arduino programs use neither GC nor malloc). The statement holds if "dependently typed" means full Martin-Löf-style dependent types; ATS's indices come from a separate decidable language, so the qualification should be stated. [perspectives/memory.md](../../perspectives/memory.md) repeats the same answer ("not in any shipping one").
- [memory-concepts.md §5.6](../../memory-concepts.md#56-ats-linear-proofs-of-ownership) is accurate as far as it goes; it omits that in practice ATS's own library implements complex linear structures (doubly linked lists, shared/refcounted handles) with unsafe casts behind abstract interfaces, and that non-linear values require a GC that ATS2 does not ship (Boehm is optional). "Raw pointers can be made safe with zero run-time cost" is true for code that carries the proofs.
- [memory-concepts.md §12.11](../../memory-concepts.md#1211-dependent-types-and-linearity) row "How are proofs and indices erased? ATS: everything left of `|`": also static arguments in `{…}`, `prval` bindings, `prfun` calls and `fold@`/view changes are erased, not only the tuple components left of `|`.

## Sources

- *Introduction to Programming in ATS*, chapters 2, 3, 6, 8, 13–17: http://ats-lang.github.io/FROZEN000/DOCUMENT/INT2PROGINATS/HTML/INT2PROGINATS-BOOK-onechunk.html (views, viewtypes, stack variables, closures, dataviews, dataviewtypes, allocation, locks, channels, templates).
- *A Tutorial on Programming Features in ATS*, `CHAP_CLOPTR`, `CHAP_STKCLO`, `CHAP_EXCEPTION`, `CHAP_LIST_VT`, `CHAP_STREAM_VT` (ATS2 repository `doc/BOOK/ATS2TUTORIAL`).
- ATS2 sources: `prelude/basics_sta.sats` (`vtakeout`, `cloptr`, `exn`, `ref`), `prelude/basics_dyn.sats`, `prelude/basics_pre.sats` (`agz`), `prelude/SATS/CODEGEN/unsafe.atxt`, `libats/SATS/{dllist,athread,refcount}.sats`, `libats/DATS/{dllist,refcount}.dats`, `libats/libc/SATS/stdio.sats`, `ccomp/runtime/pats_ccomp_memalloc*.h`, `pats_ccomp_exception.h`, `src/pats_trans3_env_dvar.dats`, `src/pats_trans3_dynexp_up.dats`.
- ATS3 sources: `prelude/DATS/VT/list000_vt.dats` (`~`/`!` parameters, `g_free`), `srcgen2/README.md` (pattern modifiers), `srcgen2/xsyncpy/README.md` (linearity checker), `srcgen2/xats2xc/README.00`.
- Zhu and Xi, *Safe Programming with Pointers through Stateful Views*, PADL 2005 (read in full): https://www.cs.bu.edu/~hwxi/atslangweb/MYDATA/SPPSV-padl05.pdf
- Xi and Zhu, *To Memory Safety through Proofs*, arXiv:1810.12190 (introduction, §4 references and products, §5): https://arxiv.org/abs/1810.12190
- Chen and Xi, *Combining Programming with Theorem Proving*, ICFP 2005 (erasure theorem): https://www.cs.bu.edu/~hwxi/atslangweb/MYDATA/CPwTP-icfp05.pdf
- Okabe and Xi, *Arduino programing of ML-style in ATS*, ML Workshop 2015 (read in full): http://www.metasepi.org/doc/metasepi-icfp2015-arduino-ats.pdf
- Xi, Ren, Wu, Blair, *Session Types in a Linearly Typed Multi-Threaded Lambda-Calculus*, arXiv:1603.03727 (progress/deadlock freedom, `llam` in examples).
- Real error output: https://github.com/bats-lang/bridge/pull/252 (2026-10-26).
- Practitioner view: https://www.gkbrk.com/high-performance-ml-like-languages ("two languages").
- Not read: Shi and Xi, *A Linear Type System for Multicore Programming in ATS* (SCP 2013); Boehm GC thread configuration used by ATS.
