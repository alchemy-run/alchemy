# F*: memory model

F* has no single memory model. It has **three tiers**, and a program picks one by the code it writes and the backend it extracts with. (1) **ML-style F\*** (pure functions, closures, recursive datatypes, optional ML references) extracts to OCaml and uses OCaml's garbage collector. Since late 2026 it can also go to C through **Cherry**, a Lean-style reference-counting backend that now builds the F* compiler itself. (2) **Low\*** is a C subset embedded in F*. Memory is a logical "hyper-stack" of regions: stack frames are pushed and popped explicitly, heap buffers are `malloc`ed and `free`d by hand, and the verifier proves every access live, in bounds and disjoint where needed. Low* produced HACL* and EverParse, but it moved out of F*'s standard library in 2026 and HACL* is frozen on an older F*. (3) **Pulse** is a concurrent separation logic. A function's pre- and postconditions say which memory it owns (`pts_to r #p v`, with fractional permissions); the checker infers frames; locals are scoped; heap boxes are freed by hand. It extracts to C, Rust (via KaRaMeL) or OCaml. In Low* and Pulse, memory safety is a proof obligation discharged at compile time, and nothing is checked at run time. Back to [overview](overview.md); the extraction pipelines are on [runtime](runtime.md).

Version read: F* master at tag `v2026.12.20`, its `doc/ref/cherry.md`, `doc/ref/custard.md`, `doc/ref/pulse_exceptions.md`, the Pulse library and book chapters, the Low* libraries in FStarLang/LowStar and the KaRaMeL manual, plus the ICFP 2017 Low*, PulseCore, Steel, SteelCore and Everest papers. Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not compiled.

| | ML-style F* (OCaml / Cherry) | Low* (historical, deployed) | Pulse (current) |
| --- | --- | --- | --- |
| Mechanism | OCaml tracing GC; or Cherry: compiler-inserted reference counting with in-place reuse | Manual: stack frames via `push_frame`/`pop_frame`, heap via `malloc`/`free`; safety proved over a region model | Manual: scoped locals, `Box`/`Vec` freed by hand; ownership as separation-logic resources with fractional permissions |
| Decided when | Run time (GC); Cherry: counts inserted at compile time, uniqueness tested at run time | Compile time (proof obligations to SMT) | Compile time (frame inference + SMT) |
| GC? / RC? | GC (OCaml) / RC (Cherry) | Neither | Neither (Cherry adds counts only for counted values stored in Pulse containers) |
| Programmer annotations | None; optional `[@@@cherry_owned]`, `[@@cherry_boxed]` | `Stack`/`ST`/`StackInline` effects, `live`, `disjoint`/`loc_disjoint`, `modifies`, `freeable` in every spec | `requires`/`ensures` with `pts_to`, `**`, `exists*`, permissions; `fold`/`unfold`, `share`/`gather` |
| Ruled out statically | Nothing about memory (but no unsafe pointers exist) | Use after free, double free, out of bounds, freeing a stack or interior pointer, frame misuse | Use after free, double free, out of bounds, writing through a shared (read-only) permission, data races, stack refs escaping |
| What goes wrong at run time | GC pauses (OCaml); cycles leak (Cherry); stack overflow | Leaks (allowed in `ST`); `malloc` failure (not modelled); stack overflow | Leaks (the logic is affine); allocation failure; stack overflow |

---

## 1. The model in one example

The same function in both low-level tiers: copy one byte buffer into a fresh one, then free the source. In **Low\***, the specification names the memory states before and after (`h0`, `h1`) and says what is live, disjoint and modified. **(real, `doc/book/code/MemCpy.fst` at F* commit `19c09a029f`, 2022; `MemCpy.Deps` defines `lbuffer`, `prefix_equal` and the `.()` operators)**

```fstar
let rec memcpy
        (len:uint32)
        (cur:uint32{cur <= len})
        (src dest:lbuffer len uint8)
  : ST unit
       (requires fun h ->
         live h src  /\               // both buffers are allocated now
         live h dest /\
         disjoint src dest /\         // they do not overlap
         prefix_equal h src dest cur)
       (ensures fun h0 _ h1 ->
         modifies dest h0 h1 /\       // nothing but dest changed
         prefix_equal h1 src dest len)
  = if cur < len
    then begin
      dest.(cur) <- src.(cur);        // index and update each require live + in bounds
      memcpy len (cur + 1ul) src dest
    end

let malloc_copy_free (len:uint32 { 0ul < len })
                     (src:lbuffer len uint8)
  : ST (lbuffer len uint8)
       (requires fun h -> live h src /\ freeable src)     // src came from malloc, whole buffer
       (ensures fun h0 dest h1 ->
         live h1 dest /\
         (forall (j:uint32). j < len ==> get h0 src j == get h1 dest j))
  = let dest = malloc 0uy len in      // heap allocation in an "eternal" region
    memcpy len 0ul src dest;
    free src;                         // after this, src is not live: any later use fails to verify
    dest
```

In **Pulse**, the specification names the memory each function *owns*: `src |-> Frac f 's` is read-only (fractional) access to `src` holding sequence `'s`, and `exists* s. dest |-> s` is full ownership of `dest` with unknown contents. Untouched memory needs no mention, because it is the frame. **(real, `doc/book/code/MemCpy.fst`, F* master)**

```pulse
fn memcpy_vec
    (len:SZ.t)
    (src dest:V.vec U8.t)
    (#f:perm)
preserves
  src |-> Frac f 's                 // read permission, returned unchanged
requires
  pure (V.length src == SZ.v len /\ V.length src == V.length dest)
requires
  exists* s. dest |-> s              // full ownership of dest
ensures
  dest |-> 's
{
  V.to_array_pts_to dest;
  V.to_array_pts_to src ;
  Pulse.Lib.Array.memcpy len (V.vec_to_array src) (V.vec_to_array dest);
  V.to_vec_pts_to dest;
  V.to_vec_pts_to src;
}

fn malloc_copy_free (v:V.vec U8.t) (len:SZ.t)
requires v |-> 's
requires pure (V.length v == SZ.v len /\ V.is_full_vec v)
returns u:V.vec U8.t
ensures u |-> 's                     // caller now owns u; v's ownership was consumed by free
{
  let u = V.alloc 0uy len;
  memcpy_vec len v u;
  V.free v;
  u
}
```

There is no `disjoint` in the Pulse version: `src` and `dest` cannot alias, because full ownership of `dest` plus any permission on `src` would exceed 1.0 if they were the same buffer. Both versions extract to plain C. The specifications are erased, and there are no run-time checks. **(real, `doc/book/code/out/MemCpy.c`, generated by KaRaMeL from the Low* version)**

```c
void MemCpy_memcpy(uint32_t len, uint32_t cur, uint8_t *src, uint8_t *dest)
{
  if (cur < len)
  {
    dest[cur] = src[cur];
    MemCpy_memcpy(len, MemCpy_Deps_op_Plus(cur, (uint32_t)1U), src, dest);
  }
}

uint8_t *MemCpy_malloc_copy_free(uint32_t len, uint8_t *src)
{
  KRML_CHECK_SIZE(sizeof (uint8_t), len);
  uint8_t *dest = KRML_HOST_CALLOC(len, sizeof (uint8_t));
  MemCpy_memcpy(len, (uint32_t)0U, src, dest);
  KRML_HOST_FREE(src);
  return dest;
}
```

The book's comment on this output: "the code we get contains no additional runtime checks: the detailed requires and ensures clauses are all gone and what's left is just a plain C code" (`intro.rst`).

---

## 2. Where values live

### ML-style F* on OCaml

Values are OCaml values on OCaml's GC heap. Erased arguments survive as `()` ("we leave it to the downstream compiler, e.g., OCaml itself, to remove these needless units", part4_ghost.rst). `int` is a Zarith big integer, and machine integers are Stdint boxed custom blocks. The Cherry benchmark notes call this the dominant cost: "Much of the OCaml backend's time goes to F\*'s integers rather than to OCaml itself" (`doc/ref/cherry.md`). In OCaml output, Pulse's `let mut` "variables are allocated on the heap" (`pulse_extraction.rst`).

### ML-style F* on Cherry (C with reference counting)

Cherry keeps Custard's C layouts and adds counts only where needed. A **plain** type is one with nothing to count: "Bool is plain, so is UInt32.t". **(real, `doc/ref/cherry.md`)**

| Value | Representation |
| --- | --- |
| Records, tuples, `option`, `either` of plain fields | Unboxed C structs passed and returned by value ("using option or either in the return type does not require allocation") |
| Recursive inductives | Boxed heap cells with a count; constant constructors as scalars `(n << 1) \| 1` "like Lean"; `[@@cherry_boxed]` boxes a large record on request |
| `Prims.int` | Tagged small integers (63 bits), big integers in counted cells with 32-bit limbs |
| Strings | Counted cell with size, capacity and UTF-8 bytes; appended in place when unique |
| Closures | Counted cell with entry point, arity and environment; top-level functions used as values are static immortal closures |
| ML references | Cell with count, spinlock and value |
| `FStar.Dyn.dyn` | Fat pointer: a word plus an RTTI pointer (inc/dec/mark functions) |

### Low*

A **region** in Low* is a node in a tree of logical heaps. Stack frames are regions with a positive "color", and heap ("eternal") regions are everything else. "The region is purely for proof and separation purposes, and has no effect on the generated code" (KaRaMeL manual). **(real, FStarLang/LowStar `lib/FStar.Monotonic.HyperStack.fsti`)**

```fstar
let is_stack_region r = color r > 0
let is_heap_color c = c <= 0
type sid = r:rid{is_stack_region r} //stack region ids
```

A **buffer** is the model of a C pointer: a reference to a sequence plus an offset, with a length that exists only in proofs. **(real, `lib/LowStar.Monotonic.Buffer.fst`)**

```fstar
noeq type mbuffer (a:Type0) (rrel:srel a) (rel:srel a) :Type0 =
  | Null
  | Buffer:
    max_length:U32.t ->
    content:HST.mreference (Seq.lseq a (U32.v max_length)) (srel_to_lsrel (U32.v max_length) rrel) ->
    idx:U32.t ->
    length:Ghost.erased U32.t{U32.v idx + U32.v (Ghost.reveal length) <= U32.v max_length} ->
    mbuffer a rrel rel
```

KaRaMeL compiles `buffer t` to `t*`. `alloca` in a pushed frame becomes a C array local, `malloc` becomes `calloc`, and structs live inside buffers. Recursive datatypes by value are rejected: the manual shows `gcc` failing with "field ‘tl’ has incomplete type". There are no closures.

### Pulse

| Allocation | Where | Freed |
| --- | --- | --- |
| `let mut x = v` | C local (stack); desugars to `with_local` | At scope end, which requires full permission back |
| `[| v; n |]` | Stack array; "The size `n` must be compile-time constant" | At scope end |
| `Box.alloc v` | Heap cell | `Box.free`, with full permission |
| `V.alloc v n` (`Vec`) | Heap array | `V.free`, with ownership of every cell |
| `GR.alloc v` (ghost reference) | Nowhere at run time (erased) | `GR.free`, no run-time cost |
| `atomic_box t` | Heap `_Atomic(t)` (C) / `Atomic.t` (OCaml) | Explicitly |

`slprop` itself is erasable and lives in `Type u#4` (`pulse/lib/common/Pulse.Lib.Core.fsti`). Arrays carry no run-time length: `length` is `Ghost`, and the extracted C passes a pointer and a separate `size_t`. Layout is controlled by Custard: single-field records collapse to newtypes, and records whose other fields are proofs collapse to the remaining field (`doc/ref/custard.md` §5.2).

---

## 3. Who frees, and when

### Low*: frames and explicit `free`

`push_frame` adds a fresh empty region below the current stack frame (the **tip**). `pop_frame` deletes the tip region and everything allocated in it, which is the formal meaning of "stack arrays die at scope exit". **(real, `lib/FStar.HyperStack.ST.fsti`, `lib/FStar.Monotonic.HyperStack.fsti`)**

```fstar
val push_frame (_:unit) :Unsafe unit (requires (fun m -> True)) (ensures (fun (m0:mem) _ (m1:mem) -> fresh_frame m0 m1))
val pop_frame (_:unit)
  :Unsafe unit (requires (fun m -> poppable m))
               (ensures (fun (m0:mem) _ (m1:mem) -> poppable m0 /\ m1 == pop m0 /\ popped m0 m1))

let fresh_frame (m0:mem) (m1:mem) =
  not (get_hmap m0 `Map.contains` get_tip m1) /\
  parent (get_tip m1) == get_tip m0  /\
  get_hmap m1 == Map.upd (get_hmap m0) (get_tip m1) Heap.emp
```

Both are in the `Unsafe` effect: only a matched pair restores the invariant that the **`Stack`** effect demands. `Stack` code "preserves the `tip` of the memory … does not allocate any new region on the heap … does not allocate in any existing region", so "using the native C call stack is a valid implementation of our model" (KaRaMeL manual). The pair becomes the braces of the C function. **(real, KaRaMeL manual `Core.rst`)**

```fstar
let on_the_stack (): Stack UInt64.t (fun _ -> True) (fun _ _ _ -> True) =
  push_frame ();
  let b = B.alloca 0UL 64ul in
  b.(0ul) <- 32UL;
  let r = b.(0ul) in
  pop_frame ();
  r
```

```c
uint64_t on_the_stack()
{
  uint64_t b[64U] = { 0U };
  b[0U] = (uint64_t)32U;
  uint64_t r = b[0U];
  return r;
}
```

Heap buffers are freed by hand. `free` requires the buffer to be live and **freeable**: allocated by `malloc`, whole (offset 0, full length) and in a heap region. **(real, `lib/LowStar.Monotonic.Buffer.fst`)**

```fstar
let freeable (#a:Type0) (#rrel #rel:srel a) (b:mbuffer a rrel rel) =
  (not (g_is_null b)) /\
  HS.is_mm (Buffer?.content b) /\
  HS.is_heap_color (HS.color (frameOf b)) /\
  U32.v (Buffer?.max_length b) > 0 /\
  Buffer?.idx b == 0ul /\
  Ghost.reveal (Buffer?.length b) == Buffer?.max_length b
```

Nothing obliges a `malloc`ed buffer to be freed. The manual's own example allocates in `ST` and never frees, and it verifies.

### Pulse: scopes and explicit `free`

`let mut` desugars to `with_local`, whose body must hand back ownership of the cell. That postcondition is the whole of the scope-end check. **(real, `pulse/lib/pulse/lib/Pulse.Lib.Reference.fsti`)**

```pulse
inline_for_extraction
fn with_local u#a u#b
  (#a:Type u#a) {| small_type u#a |}
  (init:a)
  (#pre:slprop)
  (#ret_t:Type u#b)
  (#post:ret_t -> slprop)
  (body:(r:ref a) -> stt ret_t (pre ** pts_to r init)
                               (fun v -> post v ** (exists* (x:a). pts_to r x)))
  : stt ret_t pre (fun r -> post r) =
{
  let x = alloc init;
  let r = body x;
  free x;
  r
}
```

"At the point where the scope of a `let mut x` ends, the Pulse checker requires that the context contains `pts_to x #1.0R _v` for some value `_v`. This ensures that the code cannot squirrel away a permission to the soon-to-be out-of-scope reference" (`pulse_ch2.rst`). Heap boxes are freed with full ownership. **(real, `pulse/lib/pulse/lib/Pulse.Lib.Box.fsti`; `Pulse.Lib.Vec.fsti`)**

```pulse
fn alloc (#a:Type0) (x:a)
  returns  b : box a
  ensures  b |-> x

fn free (#a:Type0) (b:box a) (#v:erased a)
  requires b |-> v                   // full permission (the default is 1.0R)

fn free (#a:Type0) (v:vec a) (#s:Ghost.erased (Seq.seq (option a))) (#mask:nat -> prop)
  requires pts_to_mask v s mask
  requires pure (forall (i:nat). i < Seq.length s ==> mask i)   // ownership of every cell back
```

Nothing obliges a `free` either. Pulse's logic is affine ("For experts, Pulse's separation logic is *affine*", `pulse_ch1.rst`), and `drop_ : stt_ghost unit emp_inames p (fun _ -> emp)` is a proved operation in the model, not an axiom.

### Cherry: reference counting inserted by the compiler

**Reference counting** keeps a count of references in each heap cell and frees the cell when the count reaches zero. Cherry copies Lean's scheme: "rc > 0: the cell is single-threaded … rc < 0: the cell is multi-threaded; inc/dec are atomic operations. rc = 0: the cell is immortal (statics, literals); inc/dec do nothing" (`cherry.md`). A separate pass over the monomorphized IR inserts the operations. **(real, `doc/ref/cherry.md` "Inserting reference counting operations")**

```
1. Insert reset/reuse for heap cell reuse (requires liveness).
2. Insert inc/dec following the "Counting immutable beans" algorithm: inc when an owned variable
   is consumed but still live afterwards, dec after its last use if it was not consumed, and in
   match/if branches dec the variables that are dead at the start of the branch.
3. Clean up: cancel inc/dec pairs, push decs into branches, and specialize dec for constructors
   known from an enclosing match.
```

Parameters are **owned** (the callee consumes one reference) or **borrowed** (the caller keeps the value alive), inferred by a fixpoint "per monomorphized instance, over the strongly connected components of the call graph (Counting immutable beans, section 5)". **Reset/reuse** writes a new constructor into the cell of a matched value whose count is 1, "about 2.3x faster than allocating" on a list-mapping microbenchmark. Freeing a deep structure recurses at most 64 levels on the C stack and then uses a per-thread work list.

| Operation (Cherry) | Cost |
| --- | --- |
| inc/dec of a single-threaded cell | One branch on the sign plus a relaxed load/store; the common case is inlined |
| inc/dec of a shared cell | Atomic operation |
| Publishing to another thread | One-way recursive "mark" of everything newly reachable |
| `upd`/`push` on a unique string or immutable array | In place; otherwise a copy |
| Record update `{ x with f = v }` on a unique cell | In place |

---

## 4. Static vs runtime: what is checked when

| Property | ML-style F* (OCaml / Cherry) | Low* | Pulse |
| --- | --- | --- | --- |
| Use after free | Impossible (GC / RC) | Compile time: every access requires `live h b` | Compile time: access requires `pts_to`, which `free` consumed |
| Double free | Impossible | Compile time: `free` requires `live` | Compile time: `free` consumes full ownership |
| Out-of-bounds access | Arrays: `index` takes `i < length` as a refinement | Compile time: `U32.v i < length b` | Compile time: `SZ.v i < Seq.length s` |
| Freeing a stack or interior pointer | n/a | Compile time (`freeable`) | Compile time (`Box`/`Vec` only; full permission) |
| Stack reference escaping its frame | n/a | Compile time (`Stack` effect, region liveness) | Compile time (`with_local` postcondition) |
| Aliasing during mutation | Not tracked | Compile time: `disjoint` / `loc_disjoint` obligations | Compile time: permissions sum to at most 1.0 |
| Data races | Not tracked (single-threaded OCaml use); Cherry counts become atomic on publication | No concurrency | Compile time: write needs full permission; `is_send` for thread transfer |
| Leaks | GC: no; Cherry: cycles leak | Not checked in `ST`; `Stack` forbids heap allocation | Not checked (affine) |
| Allocation failure | Exception / abort | Not modelled ("`malloc` failures are something we're explicitly not modeling"), except `_partial` variants | Not modelled for `Box`/`Vec`; `Pulse.Lib.Closure.alloc` "aborts on `NULL`" |
| Stack overflow | Run time (Cherry prints a message) | Not modelled | Not modelled |

All "compile time" entries rest on the trusted computing base: F*'s checker, the SMT encoding, Z3, the extractor and the C compiler ([verification](verification.md#2-the-trusted-computing-base)).

---

## 5. Aliasing, sharing and mutation

### Low*: disjointness as a proof obligation

Low* lets any number of pointers alias. Specifications state which locations a function may change (`modifies`), and the SMT solver proves everything else unchanged. **`modifies s h1 h2`** means every location disjoint from `s` is preserved from `h1` to `h2`. **(real, `lib/LowStar.Monotonic.Buffer.fsti`)**

```fstar
val modifies (s: loc) (h1 h2: HS.mem) : GTot Type0

val modifies_buffer_elim (#a:Type0) (#rrel #rel:srel a)
  (b:mbuffer a rrel rel) (p:loc) (h h':HS.mem)
  :Lemma (requires (loc_disjoint (loc_buffer b) p /\ live h b /\ modifies p h h'))
         (ensures  (live h' b /\ (as_seq h b == as_seq h' b)))
         [SMTPatOr [
             [ SMTPat (modifies p h h'); SMTPat (as_seq h b) ] ;
             [ SMTPat (modifies p h h'); SMTPat (live h b) ];
             [ SMTPat (modifies p h h'); SMTPat (as_seq h' b) ] ;
             [ SMTPat (modifies p h h'); SMTPat (live h' b) ]
         ]]
```

Disjointness works at sub-buffer granularity. **(real, KaRaMeL manual `Libraries.rst`)**

```fstar
let example_modifies_caller (b0: B.buffer UInt32.t) : Stack unit
  (requires (fun h -> B.live h b0 /\ B.length b0 == 3))
  (ensures (fun h _ h' -> M.modifies (M.loc_buffer b0) h h' /\ B.live h' b0 /\ B.get h' b0 0 == B.get h b0 0))
= let b1 = B.sub b0 1ul 1ul in          // two views into one allocation ...
  let b2 = B.sub b0 2ul 1ul in          // ... that the library proves disjoint
  example_modifies_callee b1 b2;
  assert (forall h . B.get h b0 0 == B.get h (B.gsub b0 0ul 1ul) 0)
```

The cost is in the proofs: "proofs of programs that involved more than a few disjoint mutable memory locations, or program fragments that involved longer chains of mutations often could not be verified automatically in a reasonable amount of time", because "Low★'s logic lacked any structural notion of separation" (Everest perspectives §2.1.4).

### Pulse: aliases are free, permissions are not

A **fractional permission** `#p` with `0 < p ≤ 1.0` splits ownership of a cell: `1.0R` allows writing, any fraction allows reading, and two fragments recombine with `gather`, which also proves the two views agree. Two names for the same cell are fine. **(real, `pulse/share/pulse/examples/by-example/PulseTutorial.Ref.fst`)**

```pulse
fn share_ref u#a (#a: Type u#a) #p (r:ref a)
requires pts_to r #p 'v
ensures pts_to r #(p /. 2.0R) 'v
ensures pts_to r #(p /. 2.0R) 'v
{
    share r;
}

fn alias_ref u#a (#a: Type u#a) #p (r:ref a)
requires pts_to r #p 'v
returns s:ref a
ensures
    pts_to r #(p /. 2.0R) 'v **
    pts_to s #(p /. 2.0R) 'v **
    pure (r == s)
{
    share r;
    r
}
```

The book describes the guarantee: "As in languages like Rust, Pulse ensures that there can be at most one thread that holds read/write permission to a reference, although many threads can share read-only references." Unlike Rust's `Box<T>`, a Pulse box's `pts_to` also carries a fraction ("unlike Rust's `Box<T>` type, which is always treated linearly …").

### In-place update of immutable values (Cherry)

Pure F* code has no mutation. Cherry recovers it as Lean does: "if the string is uniquely owned and has enough capacity, it is modified in place", immutable arrays are updated "in place when `rc == 1`", and a record update on a unique cell "is changed in place" (`cherry.md`). As in Lean, a stray extra reference silently turns an in-place update into a copy, and the types do not show which happens ([Lean memory](../lean4/memory.md#5-aliasing-sharing-and-mutation)).

---

## 6. Linearity, affinity, uniqueness in the types

None in F*'s type system. F* had affine types until its 2015 redesign: "By 2015, we had found that this system was insufficiently expressive … and that the affine types added a lot of complexity to F★'s metatheory." The Everest retrospective now writes: "one might argue that F★ should have retained support for affine types, allowing it to more easily verify Rust-style code today" (§2.1.1 and footnote 10).

Pulse puts substructural reasoning in the logic instead of the types. A **resource** (an `slprop`) is consumed when a function's precondition uses it and produced by its postcondition. Values themselves (pointers, closures) are ordinary duplicable F* values.

| Aspect | Pulse |
| --- | --- |
| Discipline | Affine logic (resources may be dropped with `drop_`), but the checker demands **exact** accounting at every jump ("Unconsumed nonduplicable resources cause an error", `pulse_exceptions.md`) and at `let mut` scope end |
| Quantities | Fractional permissions on `pts_to`, `lock_alive`, `is_closure`, `pool_alive`; `share`/`gather` are ghost (free) |
| Duplicable resources | `pure p`, invariants (`dup_inv`) |
| Thread transfer | `is_send p`, a type class over execution locations |
| Inference | Frames inferred; existentials instantiated by matching; `fold`/`unfold` are "currently very manual" |
| Polymorphism | Functions abstract over `slprop`s (`#pre:slprop`); permissions are ordinary values |
| Erasure (quantity 0) | `GTot`, `erased`, `ghost fn`, ghost references, `slprop` itself |

Low* has no substructural discipline. Its `Stack` effect gives "no memory leak" only by forbidding heap allocation ("may allocate on the stack, but not on the heap (in particular, it has no memory leak)", ICFP 2017).

---

## 7. Closures

| Tier | Closures |
| --- | --- |
| OCaml | Ordinary OCaml closures, GC-managed |
| Cherry | "all function values are reference counted closures"; lambdas lifted to top-level functions; static immortal closures for top-level functions and constant partial applications; `apply_n` helpers for currying. A closure call "borrows the closure and takes the arguments owned" |
| Low* / KaRaMeL / direct C | None: "Local closures are not supported, as they do not have a natural compilation scheme to C"; generic code must be specialized away with `inline_for_extraction` or Custard's `[@@@monomorphize]`, and only function pointers remain |
| Pulse | Closures capture *values* (pointers), never permissions; the permissions travel in pre/postconditions |

A Pulse closure capturing a heap box looks like an object with an abstract invariant. **(real, `PulseTutorial.HigherOrder.fst`)**

```pulse
fn new_counter ()
returns c:ctr
ensures c.inv 0
{
    open Pulse.Lib.Box;
    let x = alloc 0;
    fn next (i:erased int)              // captures the pointer x ...
    requires pts_to x i                 // ... but ownership comes in through the precondition
    returns j:int
    ensures pts_to x (i + 1)
    ensures pure (j == reveal i)
    {
        let j = !x;
        x := j + 1;
        j
    };
    fn destroy (i:erased int)
    requires pts_to x i
    {
       free x
    };
    let c = { inv = pts_to x; next; destroy };
    rewrite (pts_to x 0) as (c.inv 0);
    c
}
```

Since PulseCore made `stt` "semantically total" (December 2026), only *divergent* computations can be stored in the heap: `stt_div … : Type0`, while `stt … : Type u#(max 4 a)`, "so `stt` is not in Type0" (`Pulse.Lib.Core.fsti`). For C, `Pulse.Lib.Closure` (October 2026) boxes a function with its environment as one manually freed pointer. **(real, `pulse/lib/pulse/lib/Pulse.Lib.Closure.fsti`)**

```fstar
(* First-class, manually managed closures. ...
   The closure is heap-allocated by [alloc] and released by [free]; there is
   no reference counting, so the permission [is_closure] is what keeps the
   closure alive and it is fractional so that it can be shared between
   threads. ... Under [--codegen C] (custard) a [closure t] is a [custard_closure *]: a
   pointer to a header holding a code pointer, followed by the captured
   environment. *)
val closure (t: Type u#a) : Type u#a
val is_closure (#t: Type u#a) ([@@@mkey] c: closure t) (#[T.exact (`1.0R)] p: perm) : slprop
fn alloc u#a (#t: Type u#a) (f: t) returns c: closure t ensures is_closure c
unobservable fn call u#a (#t: Type u#a) (c: closure t) (#p: perm) preserves is_closure c #p returns f: t
fn free u#a (#t: Type u#a) (c: closure t) requires is_closure c
```

Shipping a closure to another machine is not a feature of any tier.

---

## 8. Cyclic and shared data

| Tier | Cycles and back pointers |
| --- | --- |
| Pure F* | Immutable inductive values cannot be cyclic (strict positivity, eager construction) |
| ML references on OCaml | Allowed; the GC collects them |
| ML references on Cherry | Allowed; they leak: "There are no weak references. Reference cycles (e.g. through refs) leak; this is acceptable." Cherry never creates cycles itself ("local `let rec` closures do not capture themselves, they are lambda-lifted") |
| Low* | Possible with buffers of pointers, but expensive to prove: "a doubly-linked-list library took one team member more than six months to complete, requiring many layers of abstractions to tame reasoning about memory footprints" (Everest §2.1.4) |
| Pulse | Expressible: pointers alias freely and a representation predicate describes the shape. The Everest paper notes that doubly linked lists are "expressible safely in Pulse but not in Rust", which is why such code cannot be extracted to Rust |

Pulse describes recursive heap structures by a predicate indexed by a logical model, here a list. **(real, `PulseTutorial.LinkedList.fst`)**

```fstar
noeq
type node (t:Type0) = { head : t; tail : llist t; }
and node_ptr (t:Type0) = ref (node t)
and llist (t:Type0) = option (node_ptr t)

let rec is_list #t ([@@@mkey] x:llist t) (l:list t)
: Tot slprop (decreases l)
= match l with
  | [] -> pure (x == None)
  | head::tl ->
    exists* (p:node_ptr t) (tail:llist t).
      pure (x == Some p) **
      pts_to p { head; tail } **
      is_list tail tl
```

Borrowing a substructure is expressed with a **trade** `p @==> q` ("you can trade `p` for `q` just once"). It plays the role of a Rust reborrow: `tail` returns ownership of the rest of the list plus a promise to give back the whole list when that is returned. The tutorial list never frees its nodes. The library list (`Pulse.Lib.LinkedList`) uses `Box.alloc` in `cons` and `Box.free` in `pop`, and has no whole-list destructor, so abandoning a list leaks it.

**Shared immutable data.** On Cherry, globals are made persistent (count 0) after initialization, so reading them costs nothing. In Pulse, read-only sharing uses fractional permissions, and invariants share mutable state under atomic access (section 11).

---

## 9. Resources that are not memory

| Tier | Files, locks, sockets |
| --- | --- |
| ML-style F* | `FStar.IO.open_read_file : string -> ML fd_read`, `close_read_file`; nothing guarantees closing; exceptions in `Ex`/`ML` |
| Low* | No file API in the library; C functions bound as `assume val`s |
| Pulse | Every resource is an `slprop`. Lock ownership is `lock_alive l #p v` and `lock_acquired l`; spin locks need `SpinLock.free`; task handles are `joinable p post h`; later credits are resources too. The protocol libraries (TCP, buffered streams, 2026) use the same style |

Pulse checks cleanup statically. `defer` registers cleanup code that "is checked from its precondition to `emp`", and every exit must transfer exactly what the target expects. **(real, `doc/ref/pulse_exceptions.md`)**

```
This exact-transfer check applies to **all gotos**, including ordinary `return`, `break`, and
`continue`. Otherwise an early return inside a `try` could abandon resources
...
if the caller owns `cell |-> 0 ** other |-> 17` and a callee raises with `cell |-> 1`,
propagating to an outer contract mentioning only `cell |-> 1` is invalid. The `other`
resource is still owned.
```

A verified example frees two boxes on every exit path: normal completion, early `return` and `raise`. **(real, `pulse/share/pulse/examples/native_exceptions/Example.NativeExceptions.Stress.fst`)**

```pulse
fn nested (note:observer) (mode:nat)
  returns result:int
  ensures pure (mode < 2 /\ result == 7)
  raises (fun (e:int) -> pure (mode >= 2 /\ e == 9))
{
  let outer = B.alloc "outer";
  defer (B.pts_to outer "outer") { note 1ul; B.free outer };
  let inner = B.alloc "inner";
  defer (B.pts_to inner "inner") { note 2ul; B.free inner };
  if (mode = 0) { 7 }
  else if (mode = 1) { return 7 }
  else { raise 9 }
}
```

Native exceptions carry an ownership protocol for each payload, so a failing step hands its resources to the handler. "Extraction of native exceptions is not yet supported" (December 2026), so this covers verification only. Some library resources cannot be reclaimed: `Pulse.Lib.Mutex`, "A model of Rust mutex", has no `free` in its interface.

---

## 10. Effects, continuations and async

F* has no run-time continuations: no handlers, no fibers and no `async`. Consequences for memory:

- **Free-monad effect trees** (`examples/layeredeffects/Alg.fst`, `Pulse.Lib.Effects.Core`) are ordinary data. Pulse's version states that "A tree is a description of code, not an owned live resumption. Constructing or duplicating it neither executes its actions nor duplicates the ownership needed to run them". Multi-shot use is therefore safe by construction: ownership lives in the `slprop`s the interpreter requires, not in the tree.
- **Exceptions in Cherry** are error returns: "a raise stores the exception in a thread-local slot (`cherry_exn_slot`) and returns", and "the caller releases the owned references it holds and returns in turn". A reuse token that would be used after a possible raise "is freed on that exit path".
- **Divergence** (`divergent fn`, `stt_div`) does not change memory rules. It changes storability (section 7) and which operations may buy "later credits" (section 11).
- **Cancellation** does not exist. A forked Pulse thread must end in `emp` (`fork_core … (fun _ -> emp)`), so whatever it owned must be released or handed off before it finishes.

---

## 11. Concurrency

Pulse is the only concurrent tier. Data-race freedom follows from permissions: a write needs `1.0R`, so no other thread can hold any fraction. Shared mutable state lives in **invariants**, `inv i p`: duplicable facts that `p` holds now and always. They can be opened "within the scope of at most one atomic step, preceded or succeeded by as many ghost or unobservable steps as needed" (`pulse_atomics_and_invariants.rst`). Atomics are sequentially consistent `_Atomic(t)` in C and `Atomic.t` in OCaml. **(real, `PulseTutorial.AtomicsAndInvariants.fst`)**

```pulse
atomic
fn update_ref_atomic (r:A.atomic_ref U32.t) (i:iname) (v:U32.t)
preserves inv i (owns r)
requires later_credit 1
opens [i]
{
  with_invariants_a unit emp_inames i (owns r) emp (fun _ -> emp)
  fn _ { // owns r
     unfold owns;        //ghost step;  exists* u. r |-> u
     A.store r v;        //atomic step; r |-> v
     fold owns;          //ghost step;  owns r
  } // inv i (owns r)
}
```

Invariants are **impredicative**: an invariant can contain other invariants, as when a lock protects a structure that contains further locks. PulseCore handles this with step-indexing and "later credits". `later_credit_buy n` extracts to `()`, and since December 2026 it is only allowed in divergent code. Thread transfer uses `is_send` instances for each resource kind. Libraries include `par`/`par_div`, task pools with "pledges", spin locks, mutexes, reader-writer locks, condition variables, counting semaphores and cancellable invariants.

Cherry makes reference counting safe under these threads by **publication**. Values become multi-threaded (atomic counts) when stored into a Pulse container, a shared mutable cell or a `par`/spawn argument, and "Invariant: everything stored in a Pulse container is multi-threaded". The F* compiler's global caches made marking expensive ("about 1.5x slower"), so persistent references stay single-threaded "until the program starts its first thread".

Low* has no concurrency: "Low★ has no support for concurrency. Our plan for … miTLS-fstar involved delegating the management of disjoint connections to unverified client code" (Everest §2.1.4).

---

## 12. Escape hatches

| Hatch | Tier | Effect |
| --- | --- | --- |
| `assume val f : ... -> ST ...` / `[@@custard_extern]` | All | Bind C/OCaml code with an assumed spec; its memory behaviour is trusted |
| `Unsafe` effect | Low* | `push_frame`/`pop_frame` themselves; "for C/C++ extraction it shall only be used by code that would later extract to OCaml or by library functions" |
| `gcmalloc` | Low* | A heap buffer never freeable ("GC'd" in the model; a leak in C) |
| `stt_admit`, `assume_ p`, `admit ()` | Pulse | Assume a triple or a resource (`let assume_ (p:slprop) = admit() //intentional`) |
| `as_atomic` | Pulse | Declare a proved `stt` operation atomic; `[@@warn_on_use "as_atomic is a an assumption"]` |
| `Reference.alloc` / `Reference.free` | Pulse | `[@@deprecated "Reference.alloc is unsound; only use for model implementations"]`; use `with_local` or `Box` |
| `impersonate_core` | Pulse | `[@@deprecated "impersonate_core is unsound; only use for model implementations"]` |
| `[@@@cherry_owned]` / `[@@@cherry_borrowed]` | Cherry | Override inferred calling conventions; "Both are always sound" |
| `-DCHERRY_DEBUG` | Cherry | Check at run time the facts Cherry relies on ("Lax-checked code, such as the compiler, can break these facts, and the result is undefined behaviour") |

There is no custom-allocator API in the language. Cherry links mimalloc optionally. Low* heap regions "serve only to logically partition the heap": "we do not support freeing heap objects en masse by deleting heap regions" (ICFP 2017).

---

## 13. What can still go wrong

| Failure | ML-style F* | Low* | Pulse |
| --- | --- | --- | --- |
| Use after free, double free | No | No (proved) | No (proved) |
| Leaks | OCaml: no; Cherry: cycles through references | Yes in `ST` | Yes (affine logic; `Mutex` has no `free`) |
| Out-of-memory | Abort/exception | `malloc` failure unmodelled ("the extracted C was `KRML_HOST_CALLOC` followed directly by" a dereference, issue #2114); `_partial` variants exist | Unmodelled for `Box`/`Vec` |
| Stack overflow | Cherry: "Stack overflow: the N MiB stack is exhausted (CHERRY_STACK_MB sets its size)." | Unmodelled; KaRaMeL warns on variable-length stack arrays (Warning 6) | Unmodelled; constant-size stack arrays only |
| Pauses | OCaml GC; Cherry: freeing large structures is synchronous | None | None |
| Miscompilation | Unverified extractors; Custard found its own (C integer promotion, fused casts) | Six KaRaMeL bugs found by testing, including `NULL+0` and integer promotion | Same extractors |
| Unsound proof | TCB bugs; 26 F* soundness bugs over Everest's life | Same | Same, plus the trusted PulseCore `run` semantics and native compilation |

---

## 14. Proofs and erasure

**Memory is in the logic for Low* and Pulse.** Low*'s HyperStack is an F* data structure (a map from region ids to heaps), and `live`, `modifies` and `loc_disjoint` are F* predicates with SMT patterns. Pulse's `slprop` is "affine predicates on this full heap", built from partial commutative monoids, and is proved sound in F* by PulseCore (~15,000 lines, "checkable in about 2.5 minutes on a modern laptop using 12 threads"). Its trusted part is the interpreter `run` and the native compilation: "This native compilation of Pulse is part of our trusted computing base" (PulseCore paper).

**Erasure.** Ghost arguments, `erased` values, `slprop`s, permissions, ghost functions, ghost references and lemma calls disappear. In C they are gone from signatures (`uint32_t *votes, size_t len`). In OCaml and in the retired Pulse-to-Rust extractor they remained as `()` parameters. **Ghost state** (`Pulse.Lib.GhostReference`, PCM-based ghost state, monotonic ghost references) is mutable but erased, and the agentic book uses it to state complexity bounds in types (a ghost tick counter, [verification](verification.md#6-ai-assisted-proof)).

**The RC runtime is not verified.** Cherry is tested ("every Cherry test runs under AddressSanitizer (leak checking = every cell freed exactly once)", PR #4667). In a different case, the team used F* to verify a memory manager: a generational garbage collector for OCaml written in Pulse and extracted to C ("about 80,000 lines of F* and Pulse", "about 2,000 lines of verified C", RiSE blog, August 2026), whose top-level theorem is "a reachable sub-graph isomorphism between the heaps before and after a collection".

---

## 15. Other targets

| Target | Memory model there |
| --- | --- |
| OCaml (`--codegen OCaml`) | GC; Pulse `let mut` becomes heap references; `free` becomes a no-op or a model |
| F# (`--codegen FSharp`) | .NET GC |
| C via KaRaMeL (`KrmlC`) | Low*/Pulse as written: C stack, `calloc`/`free` |
| C direct (`--codegen C`) | Same, with "no runtime of their own"; rejects closures, GC'd references, `Prims.int`, recursive datatypes (error 368) |
| C with Cherry (`--codegen Cherry`) | Reference counting runtime (`cherry.h`/`cherry.c`), optional mimalloc |
| Rust via KaRaMeL (`KrmlRust`) | Buffers become slices; pointer arithmetic becomes `split_at_mut` ("this will throw a runtime exception in Rust -- in a sense, our compilation scheme is optimistic"); `push_frame`/`pop_frame` are removed; heap arrays become `Box<[T]>`; `free` is a no-op ("Rather than error out, we do nothing"); source must follow Rust's borrow discipline to borrow-check |
| Wasm via KaRaMeL (`-backend wasm`) | Heap allocation "in a very degenerate fashion … nothing is ever freed"; last changelog entry 2022 |
| JavaScript | No current target (an older F* had "Fully Abstract Compilation to JavaScript", POPL 2013) |

Static guarantees (permissions, liveness) are erased and cost nothing on any target. Rust adds its own run-time bounds checks even though Pulse proved the indexes in bounds.

---

## 16. Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| HACL* (Low*→C, GCC) "as fast as the fastest pure C implementations in OpenSSL and Libsodium … between 1.1x-5.7x slower than the fastest hand-optimized vectorized assembly"; Curve25519 154,580 cycles vs OpenSSL (no asm) 358,764 | HACL* paper (CCS 2017), Table 2 | Measured by authors, 2017 hardware |
| Same code under CompCert: Salsa20/ChaCha20 ~3× slower, Poly1305/Curve25519 30–60× slower | ICFP 2017 | Authors |
| EverCrypt Curve25519 (Low*+Vale) "the fastest verified or unverified implementation on record" at the time; 2.7M Merkle insertions/s | EverCrypt (S&P 2020) | Authors; 2019 hardware |
| Verified parsers in Hyper-V: requirement of "no more than an end-to-end overhead of 2% in throughput … we were able to meet, and even exceed" | Everest perspectives §3.3 | Authors; production deployment |
| Cherry vs F*'s OCaml backend: 0.004× (Points) to 0.73× (RBMap) of OCaml time; vs Lean 4.37.1 and Koka 3.2.9 roughly comparable (BinaryTrees 2.558 s vs Lean 3.804 vs Koka 2.413) | `doc/ref/cherry.md` Benchmarks (24-core x86-64, clang 21, median of 5) | Authors' benchmark suite, December 2026; programs ported by them |
| "with glibc's `malloc`, BinaryTrees takes 2.2 times as long as with mimalloc linked" | `cherry.md` | Same |
| Reuse "about 2.3x faster than allocating" (list map, 10^6 elements) | `cherry.md` | Microbenchmark |
| Agent-written verified GC: 1.01×–2.34× slower than stock OCaml 4.14 on 8 benchmarks, "very preliminary" | RiSE blog, August 2026 | Preliminary |
| DPE in Pulse: ~3,000 lines → 1,955 lines of Rust or 2,315 lines of C | PulseCore paper | Size only |

No independent benchmark of Pulse-generated C against hand-written C was found.

---

## 17. What it costs the programmer

**Low\*.** Every stateful function states liveness, disjointness and `modifies`. Proofs about pointer-rich data scale poorly ("more than six months" for a doubly linked list). The HACL* streaming APIs "turned into a frustrating effort where proofs would regularly break because of proof instability" and were rewritten "in a very manual style" (Everest §4.3.2). The `Stack` effect's failures are described rather than printed in the manual: for an `alloca` without `push_frame`, "F* reports an assertion failure for the `is_stack_region` predicate", and with a missing `pop_frame` "F* now reports an error for the `equal_domains` predicate". KaRaMeL then imposes a closure-free, first-order subset.

**Pulse.** Frames are inferred, and failures print the goal and the context. Returning a stack reference: **(real, `pulse_ch2.rst`)**

```
  - Cannot prove:
      pts_to s 0
  - In the context:
      emp
```

Writing with a read-only permission (needs `--print_implicits` to show the permission): **(real, `pulse_ch2.rst`)**

```
  - Cannot prove:
      pts_to #a r #1.0R (reveal #a _)
  - In the context:
      pts_to #a r #p (reveal #a w)
```

Using erased data computationally, and composing two atomic steps under one open invariant: **(real, `pulse_ghost.rst`, `pulse_atomics_and_invariants.rst`)**

```
    Cannot bind ghost expression reveal x with ST computation
```

```
   - Cannot compose computations in this atomic block:
   - This computation has effect: ‘stt_atomic emp_inames’
   - The continuation has effect: ‘stt_atomic emp_inames’
```

| Pattern | Status |
| --- | --- |
| Folding and unfolding user predicates | Manual ("currently very manual in Pulse") |
| Intro/elim lemmas for recursive predicates | Hand-written ("We expect the Pulse checker will automate these boilerplate ghost lemmas in the future") |
| Iterative traversal of a linked list | Needs trades accumulated in the loop invariant ("Perhaps the lesson from all this is that recursive programs are much easier to write and prove correct than iterative ones?") |
| Total functions that open invariants | Must take `later_credit n` from callers since December 2026 |
| Code that must extract to Rust | Must stay within a borrow-checkable subset ("not all Pulse programs can be extracted to Rust and pass the borrow-checker") |
| Resizable vectors | `Vec` does not resize ("we don't yet support automatic resizing"); `ResizableVec` exists |

**Cherry and OCaml.** No annotations, but the costs are invisible: a stray reference forces a copy (Cherry) and boxed F* integers dominate time (OCaml backend). Cherry needs GCC 15+ or clang for guaranteed tail calls, and the compiler needs an 8 GiB reserved stack, because "its frames are larger than OCaml's".

---

## 18. Rosetta: six small tasks

### 1. In-place map

Pulse: full ownership of the array, a loop with an invariant, and a `decreases` measure so the function is a terminating `fn`. Memory: the elements are rewritten in the caller's buffer, with no allocation. **(sketch, modelled on `copy2` in `PulseTutorial.Array.fst`)**

```pulse
fn double_all (a:A.array U32.t) (len:SZ.t)
  requires A.pts_to a 's ** pure (Seq.length 's == SZ.v len /\ (forall i. U32.v (Seq.index 's i) < pow2 31))
  ensures exists* s'. A.pts_to a s' ** pure (Seq.length s' == SZ.v len)
{
  let mut i = 0sz;
  while (!i < len)
    invariant exists* vi s. R.pts_to i vi ** A.pts_to a s **
              pure (SZ.v vi <= SZ.v len /\ Seq.length s == SZ.v len /\
                    (forall j. j >= SZ.v vi /\ j < SZ.v len ==> Seq.index s j == Seq.index 's j))
    decreases (SZ.v len - SZ.v !i)
  {
    let vi = !i;
    let x = a.(vi);
    a.(vi) <- U32.(x + x);           // overflow ruled out by the precondition
    i := vi + 1sz
  }
}
```

ML-style F* on Cherry: write it purely, and the update happens in place only if the array is unique (`FStar.ImmutableArray.upd` takes it owned, "update it in place when `rc == 1`"). On the OCaml backend, `upd` "copies the whole array". **(sketch)**

```fstar
let rec double_from (i:nat) (a:IA.t U32.t{i <= IA.length a}) : Tot (IA.t U32.t) (decreases IA.length a - i) =
  if i = IA.length a then a else double_from (i + 1) (IA.upd a i (double (IA.index a i)))
```

### 2. Call a closure twice

ML-style F*: accepted; the closure is a GC object (OCaml) or a counted cell (Cherry), and both calls borrow it. Pulse: the closure captures only a pointer, and each call's precondition requests ownership again. **(real, `PulseTutorial.HigherOrder.fst`)**

```pulse
fn test_counter ()
{
    let c = new_counter ();
    let next = c.next;
    let destroy = c.destroy;
    let x = next _; //FIXME: Should be able to write c.next
    assert pure (x == 0);
    let x = next _;                  // second call: c.inv 1 is in the context, so it is allowed
    assert pure (x == 1);
    destroy _;                       // frees the captured box
}
```

Memory: one heap box, freed by `destroy`. Calling `next` after `destroy` would fail with "Cannot prove: c.inv _", in the format of the errors in section 17.

### 3. Tree with parent pointers

Pure F*: cannot be built as an immutable value; use indices into an array. Pulse: pointers may alias, so parent links are fine, and a representation predicate ties every child's `parent` field to its owner. **(sketch)**

```fstar
noeq type tnode = { value: int; left: tptr; right: tptr; parent: tptr }
and tptr = option (Box.box tnode)

// is_tree p t ptr: ptr points to a tree with logical shape t, whose root's parent is p
let rec is_tree (p:tptr) (t:tree) (x:tptr) : Tot slprop (decreases t) =
  match t with
  | Leaf -> pure (x == None)
  | Node l v r -> exists* (b:Box.box tnode) (lp rp:tptr).
      pure (x == Some b) ** (b |-> { value = v; left = lp; right = rp; parent = p }) **
      is_tree x l lp ** is_tree x r rp
```

Freeing is a recursive `fn rec` that unfolds `is_tree`, frees both subtrees and then `Box.free`s the node, with `decreases t`. Forgetting to free it is accepted (affine logic). Low*: possible, but the Everest team's doubly linked list "took one team member more than six months". Cherry with ML references: back pointers form cycles, which leak.

### 4. Open a file, use it, guarantee it is closed

There is no file library in Pulse. With an assumed binding and Pulse's `defer`, closing becomes a proof obligation on every exit. Native exceptions verify but do not extract (December 2026). **(sketch)**

```pulse
assume val file : Type0
assume val is_open : file -> slprop
assume val fopen (p:string) : stt file emp (fun f -> is_open f)
assume val fclose (f:file) : stt unit (is_open f) (fun _ -> emp)
assume val read_line (f:file) : stt string (is_open f) (fun _ -> is_open f)

exception EmptyFile

fn first_line (p:string)
  returns s:string
  raises (fun (e:exn) -> pure (e == EmptyFile))
{
  let f = fopen p;
  defer (is_open f) { fclose f };    // cleanup checked from is_open f to emp, run on every exit
  let s = read_line f;
  if (s = "") { raise EmptyFile } else { s }
}
```

The `defer (slprop) { cleanup }` form is the one in `Example.NativeExceptions.Stress.fst` (section 9).

ML-style F*: `open_read_file`/`close_read_file` in `ML`, with no guarantee; an exception skips the close unless the code catches it.

### 5. Share a large immutable value between two concurrent tasks

Pulse: split a read permission and run both tasks with `par`. No copy is made; `gather` restores full ownership afterwards. **(sketch, using the real `share`, `gather` and `par` signatures)**

```pulse
divergent fn sum_twice (a:V.vec U32.t) (len:SZ.t)
  requires a |-> 's
  ensures a |-> 's
{
  V.share a;                                   // a |-> Frac 0.5 's ** a |-> Frac 0.5 's
  par (fun _ -> sum_left  a len)               // each task gets one half (read-only)
      (fun _ -> sum_right a len);
  V.gather a                                   // back to full permission
}
```

Memory: one array; no reference counts on the C path. On Cherry, values captured by `par`'s closures are marked multi-threaded, so their counts become atomic and in-place updates of them stop.

### 6. Use after free / use after move

Low*: rejected at compile time, because `index` requires `live`, which `free` destroyed. Pulse: rejected at compile time, because `free` consumed `b |-> v`. **(sketch; error format as in section 17)**

```pulse
fn bad ()
{
  let b = Box.alloc 42;
  Box.free b;
  let x = !b;           // rejected
  ()
}
// - Cannot prove:
//     Box.pts_to b ?v
// - In the context:
//     emp
```

ML-style F*: there is no `free`; giving a value away never invalidates it, and OCaml's GC or Cherry's counts keep it alive.

---

## 19. Takeaways as options

| Option | What it gives | What it costs |
| --- | --- | --- |
| Separation logic as the ownership system, outside the type system (Pulse) | Aliasing allowed and reasoned about; fractional sharing; frame inference; concurrency and data-race freedom; the same code extracts to C, OCaml or (a subset) Rust | Specs on every function; manual fold/unfold; a second checker; leaks allowed (affine) |
| A region/`modifies` memory model with SMT (Low*) | C-level control; proved at scale (HACL*, EverParse) | Disjointness proofs scale badly; instability; superseded by Pulse in F* itself |
| Scoped locals with an "ownership back at scope end" obligation (`with_local`) | Stack allocation without lifetimes in types | Needs a logic to state the obligation |
| Exact ownership transfer at every jump and `defer` cleanup checked to `emp` | No resource leaks on error paths, statically | Every exit must be accounted for |
| Ghost state, `erased`, ghost functions | Specifications and bookkeeping with zero run-time cost | Users must learn non-informative types and ghost/total distinctions |
| A Lean-style RC backend for the functional fragment (Cherry) | No GC; in-place updates; deterministic freeing; compiled the F* compiler itself | Cycles leak; silent copies; atomic counts after publication; needs guaranteed tail calls from the C compiler |
| Monomorphizing whole-program extraction with unboxed records and options | Values returned by value without allocation (Points 0.226 s vs Lean 1.147 s) | No separate compilation of generic code; long whole-program builds |
| One source, several memory backends (GC, RC, manual) chosen at extraction | Prototype on OCaml, ship C | Semantics must be the same everywhere; refinements erased at boundaries |
| Linearity *not* in the core types (F* dropped affine types in 2015) | A simpler type theory | The Everest authors now regret it for Rust-style code |

---

## Corrections applied to other pages

Applied on 2026-12-20, except those aimed at `perspectives/`, which are handled in the perspective documents.

These pages are not edited; the contradictions are listed here.

- [Rattle overview](../rattle/assessment.md#beside-lean-4-bend-2-f-dafny) treats "F* / Dafny / Verus" together and gives Memory as "GC (Dafny), Rust ownership (Verus)", which leaves F* out. F* has three tiers: GC or RC for ML-style code, manual memory with region proofs (Low*), and separation-logic ownership (Pulse). The same table's Effects cell, "F*: effect system with indexed monads", was true until August 2026; since then effects carry no indices.
- [Rattle overview](../rattle/assessment.md#beside-lean-4-bend-2-f-dafny) says "F*'s Low* is the closest prior art … Rattle's addition is a proved backend plus a machine model, so the claim reaches bytes rather than stopping at C." Low*'s claim does not quite reach C either. The translation to C is a paper proof about a model (λow* → C* → Clight), and "the KreMLin tool … is currently implemented in unverified OCaml, and is also trusted" (ICFP 2017). Low* has also been superseded by Pulse in F* itself (moved out of `ulib` in 2026; HACL* frozen).
- [Rattle type system](../rattle/type-system.md#5-where-the-dependent-types-are) and [perspectives/type-systems.md](../../perspectives/type-systems.md) group F* with Verus and Dafny as "code + specification logic" layering with "twins". In F*, specifications and programs are terms of one dependent type theory: a spec is a type, a lemma is a function, and ghost code is code in the `GTot` effect. Pulse adds a separation logic, but its assertions are still F* terms (`slprop`) and no spec copy of the code is needed.
- [memory-concepts.md](../../memory-concepts.md) mentions F* only as an Aeneas target. It also summarizes "Linear types / QTT … Not in any shipping dependently typed language: Idris 2 runs on Chez's GC" under "Does linearity remove the GC?" (§12.11). F*/Pulse is a shipping dependently typed language that removes the GC for its low-level tier, but it does so with separation-logic ownership proved per program rather than with linear types.
- [csharp memory](../csharp/memory.md#14-proofs-and-erasure) says "F* historically extracted to F#". F# extraction still exists in December 2026 (`--codegen FSharp`), although the F# support library was removed.

## Sources

- F* repository, tag `v2026.12.20` (https://github.com/FStarLang/FStar):
  - `doc/ref/cherry.md`, read in full: representation, reference counting, borrow inference, reuse, closures, exceptions, threads, benchmarks, known gaps
  - `doc/ref/custard.md` §0–7, §11–13 (via notes): erasure, direct C backend rejections, Pulse effects at extraction
  - `doc/ref/pulse_exceptions.md` (exact ownership, `defer`, exceptions)
  - `doc/ref/targets.md`
  - `pulse/lib/common/Pulse.Lib.Core.fsti`; `pulse/lib/pulse/lib/` `Pulse.Lib.Reference.fsti`, `Box.fsti`, `Vec.fsti`, `Array.Core.fsti`, `Closure.fsti`, `Mutex.fsti`, `SpinLock.fsti`, `Par.fsti`, `Task.fsti`, `Send.fsti`, `Borrow.fsti`, `LinkedList.fst*`
  - `pulse/lib/core/PulseCore.InstantiatedSemantics.fst`
  - Book chapters `doc/book/PoP-in-FStar/book/pulse/*.rst` and examples `pulse/share/pulse/examples/by-example/*.fst`
  - `doc/book/code/MemCpy.fst` (current, Pulse) and `doc/book/code/out/MemCpy.c`
  - `CHANGES.md` (Pulse section)
- `doc/book/code/MemCpy.fst` at commit `19c09a029f` (the Low* version): https://github.com/FStarLang/FStar/blob/19c09a029f/doc/book/code/MemCpy.fst
- FStarLang/LowStar (https://github.com/FStarLang/LowStar), `lib/FStar.HyperStack.ST.fsti`, `lib/FStar.Monotonic.HyperStack.fsti`, `lib/LowStar.Monotonic.Buffer.fst*`, `lib/FStar.ModifiesGen.fst`, via reading notes
- KaRaMeL repository and manual (https://github.com/FStarLang/karamel, https://fstarlang.github.io/lowstar/html/): `book/Core.rst`, `book/Libraries.rst`, `book/Introduction.rst`, `test/MemCpy.fst`, `lib/Warn.ml`, `lib/AstToMiniRust.ml`, `lib/SimplifyRust.ml`, `Changes.md` (Wasm), via reading notes
- Protzenko et al., *Verified Low-Level Programming Embedded in F\**, ICFP 2017: https://arxiv.org/abs/1703.00053 (memory model, theorems, TCB, numbers)
- Zinzindohoué et al., *HACL\**, CCS 2017; Protzenko et al., *EverCrypt*, S&P 2020; Polubelova et al., *HACL×N*, CCS 2020 (performance and deployment, via reading notes)
- Swamy et al., *SteelCore*, ICFP 2020; Fromherz et al., *Steel*, ICFP 2021; Ebner et al., *PulseCore*, PLDI 2025 (https://fstar-lang.org/papers/pulsecore-indirection-2025.pdf), via reading notes
- Ahman et al., *Project Everest: Perspectives…*, TOPLAS 2026, §2.1.1, §2.1.4, §3.3, §4.2, §4.3: https://project-everest.github.io/assets/everest-perspectives-2025.pdf
- F* issue #2114 (malloc failure), via reading notes: https://github.com/FStarLang/FStar/issues/2114
- PR descriptions: #4667 (Cherry prototype), #4813 (`Pulse.Lib.Closure`), #4948 (`stt` semantically total)
- RiSE blog, *A Verified Generational GC for OCaml* (2026-08-21): https://risemsr.github.io/blog/2026-08-21-gc/
