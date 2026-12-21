# Lean 4: memory model

Lean 4 frees memory by **reference counting** (RC): every heap object stores how many references point at it, and the object is freed the moment that count reaches zero. The compiler inserts every count update itself. Because the counts are exact, an object whose count is 1 can be **mutated in place** or **reused** for a new value of the same shape, so pure code over arrays, strings and lists can run like imperative code. None of this appears in the type system. Back to [overview](overview.md); the compiler pipeline is on [runtime](runtime.md#pipeline).

Version read: Lean 4.37.1 (released 2026-12-14), its `lean.h`, its runtime sources and its compiler, plus the reference manual for 4.38.0-rc2. Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not compiled.

| | |
| --- | --- |
| Mechanism | Reference counting with compiler-inserted `inc`/`dec`, in-place update and cell reuse when the count is 1 |
| Decided when | Count updates and reuse candidates: compile time. Whether a value is unique: run time, per operation |
| Tracing GC? | None. No cycle collector |
| Counts | 32-bit, non-atomic for single-thread objects, atomic once an object is reachable from another thread, none for "persistent" objects |
| Programmer annotations | None required. Optional `@&` (borrowed parameter); `@[extern]` ownership in C; `Array.markLinear` (debugging aid) |
| What goes wrong at run time | Silent O(n) copies when a value is unexpectedly shared; leaks through `IO.Ref` cycles; stack overflow on deep non-tail recursion; out of memory aborts |

---

## 1. The model in one example

`bumpAll` adds one to every element of an array and returns it. Read the comments top to bottom. **(sketch)**

```lean
def bumpAll (xs : Array Nat) : Array Nat :=      -- xs arrives "owned": the callee holds one count
  xs.map (· + 1)                                  -- count == 1 → elements rewritten in the same buffer
                                                  -- count > 1  → a fresh buffer; the old one stays for the other owner

def main : IO Unit := do
  let xs := Array.range 1000000                   -- heap: one array object (header, size, capacity, 1M slots);
                                                  --       each Nat < 2^63 is an immediate, not an allocation
  let ys := bumpAll xs                            -- xs is dead after this line, so its count is passed on, not
                                                  -- incremented: bumpAll sees count 1 and mutates in place
  IO.println ys.size                              -- `ys.size` borrows ys: no count change
                                                  -- end of main: count of ys drops to 0 → buffer freed here
```

Had `main` printed `xs.size` after the call, the compiler would emit `inc xs` before `bumpAll`, the count would be 2, and `map` would copy all million slots. Nothing in the types changes between the two versions.

The manual shows the same effect in the compiler's intermediate representation (IR). `inc x` adds one to a count, `dec x` subtracts one (freeing at zero). **(real, manual "Reference Counting")**

```
def process (x_1 : obj) : obj :=          -- returns (str.set 0 ' ', "")
  let x_2 : tagged := 0;
  let x_3 : u32 := 32;
  let x_4 : obj := String.set x_1 x_2 x_3; -- no inc: x_1 is passed on, can be updated in place
  let x_5 : obj := process._closed_0;
  inc x_5;
  let x_6 : obj := ctor_0[Prod.mk] x_4 x_5;
  ret x_6

def process' (x_1 : obj) : obj :=         -- returns (str.set 0 ' ', str)
  let x_2 : tagged := 0;
  let x_3 : u32 := 32;
  inc x_1;                                 -- str is still needed, so its count goes to 2 → String.set copies
  let x_4 : obj := String.set x_1 x_2 x_3;
  let x_5 : obj := ctor_0[Prod.mk] x_4 x_1;
  ret x_5
```

## 2. Where values live

### Boxed and unboxed

A **boxed** value is one machine word: either a pointer to a heap object or, if its lowest bit is 1, a small immediate shifted left by one. An **unboxed** value is a raw C scalar (`uint8_t`, `double`…) held directly. **(real, `lean.h`)**

```c
static inline uint8_t lean_is_scalar(lean_object * o) { return ((size_t)(o) & 1) == 1; }
static inline lean_object * lean_box(size_t n) { return (lean_object*)(((size_t)(n) << 1) | 1); }
static inline size_t lean_unbox(lean_object * o) { return (size_t)(o) >> 1; }
```

The manual's rule: scalar types are unboxed "in contexts where the compiler can be sure that the value has said type", and boxed in polymorphic positions such as `Array α`. A `Bool` field in a constructor is a byte; a `Bool` inside `Array Bool` is a boxed word.

| Type | Unboxed form | When boxed |
| --- | --- | --- |
| `Bool`, enums (≤ 2³² nullary constructors) | `uint8_t`/`uint16_t`/`uint32_t` | Immediate, no allocation |
| `UInt8/16`, `Int8/16`, `Char` | C integer | Immediate |
| `UInt32`, `Int32` | `uint32_t` | Immediate on 64-bit, heap object on 32-bit |
| `UInt64`, `USize`, `Int64`, `ISize` | `uint64_t`/`size_t` | "may require pointers on all architectures" (a heap object) |
| `Float` | `double` | A heap object holding the `double` |
| `Nat`, `Int` | always boxed | Immediate below 2⁶³ (64-bit), else a GMP bignum object |
| Constructor with no relevant fields (`none`, `[]`) | | Immediate `lean_box(ctor index)` |

Sources: manual pages *Boxing*, *Fixed-Precision Integers*, *Natural Numbers*, *Inductive Types §4.4.4*.

### The object header

Every heap object starts with one 64-bit header: a signed 32-bit count, a 16-bit size slot used by the allocator, an 8-bit "other" field (number of pointer fields, or element size) and an 8-bit tag. **(real, `lean.h`, 4.37.1)**

```c
typedef struct {
    int      m_rc;          // > 0: single-threaded count; < 0: thread-shared count (negated); 0: persistent
    unsigned m_cs_sz:16;
    unsigned m_other:8;
    unsigned m_tag:8;       // constructor index 0..243, or one of the kinds below
} lean_object;

#define LeanMaxCtorTag  243
#define LeanPromise     244
#define LeanClosure     245
#define LeanArray       246
#define LeanStructArray 247
#define LeanScalarArray 248
#define LeanString      249
#define LeanMPZ         250
#define LeanThunk       251
#define LeanTask        252
#define LeanRef         253
#define LeanExternal    254
```

The 2019 paper describes a 16-byte constructor header with the count stored in front; the current header is 8 bytes. Since Lean 4.35 (#14948, mimalloc built with 8-byte alignment) "objects like `List.cons` take 24 bytes instead of 32".

### Constructor layout

A constructor object is the header, then the pointer (boxed) fields, then the unboxed scalar fields "sorted by their types". The FFI section warns that "there are no guarantees about the exact layout of fields in a constructor object; the compiler is free to select any layout". There is no `repr(C)`, no packing control, and no value types: every non-trivial structure is a separate heap object reached by a pointer. **(sketch)**

```lean
structure Particle where
  name : String     -- pointer field
  pos  : Float      -- unboxed double in the scalar area
  id   : UInt64     -- unboxed uint64 in the scalar area
  live : Bool       -- unboxed byte
-- heap: [header 8][name ptr 8][pos 8][id 8][live 1 + padding] -- order of scalars chosen by the compiler
```

Two shapes avoid the heap entirely. A **trivial wrapper** (one constructor, one relevant field: `Subtype`, `Fin`, `Int8`) is represented as that field. A type with only nullary constructors is a scalar. The manual adds a 2026 condition: a public wrapper is unwrapped only if "the public scope of the module in which it is defined contains enough information to determine that it is a trivial wrapper".

### Arrays, scalar arrays, strings

`Array α` is a contiguous buffer of boxed words with size and capacity; `push` doubles capacity when full. `ByteArray` and `FloatArray` are **scalar arrays**: unboxed `uint8_t`/`double` elements, the only way to get an unboxed numeric array (the manual: "Lean does not specialize the representation of inductive types or arrays"). `String` is UTF-8 bytes plus a cached character count. **(real, `lean.h`)**

```c
typedef struct { lean_object m_header; size_t m_size; size_t m_capacity; lean_object * m_data[]; } lean_array_object;
typedef struct { lean_object m_header; size_t m_size; size_t m_capacity; uint8_t m_data[]; } lean_sarray_object;
typedef struct { lean_object m_header; size_t m_size; size_t m_capacity; size_t m_length; char m_data[]; } lean_string_object;
```

### Stack, heap, and nothing else

Unboxed scalars and pointers live in C locals (registers or the C stack); every boxed object lives on the heap. There are no regions, arenas or stack-allocated objects. "Stack-allocated objects" is listed as future work on the Lean FRO roadmap for Sep 2026 – Feb 2027, with implementation starting in 2027.

### The allocator

Since Lean 4.35 (#14982) small objects go through mimalloc, compiled into the same translation unit as Lean's allocation entry point so the fast path inlines; each allocation also bumps a thread-local "heartbeat" counter that the elaborator uses as a deterministic time limit. **(real, `src/runtime/mimalloc.cpp`, abridged)**

```c
extern "C" LEAN_EXPORT LEAN_ATTR_MALLOC lean_object * lean_alloc_small_object_core(unsigned sz) {
    lean_runtime_tls * tls = &lean_g_tls;
    tls->heartbeat++;
    ...
```

Older descriptions of a Lean-specific page/slab "small object allocator" are out of date for 4.35+. A build option `LEAN_MI_SECURE` (4.31, #13401) turns on mimalloc hardening "at the cost of 2%-20% instruction count"; it is off in release builds.

## 3. Who frees, and when

### Compiler-inserted counts

The compiler inserts `inc` before each use that consumes a reference while the variable is still needed later, and `dec` right after a variable's last use. The paper's model: a count is a pile of **tokens**; an **owned** parameter hands the callee one token, which it must consume exactly once (return it, store it, pass it on, or `dec` it). **(real, Ullrich & de Moura 2019, §2)**

```
id x          = ret x                                   -- consumes its one token: no RC op
mkPairOf x    = inc x ; let p = Pair x x ; ret p        -- needs two tokens
fst x y       = dec y ; ret x                           -- drops the unused one
```

### Freeing

`dec` on a single-threaded count above 1 is a plain decrement; at 1 it frees. Freeing walks children with an explicit work list threaded through the dead objects' own headers, so dropping a million-element list does not recurse on the C stack. **(real, `src/runtime/object.cpp`, abridged)**

```c
extern "C" LEAN_EXPORT void lean_dec_ref_cold(lean_object * o) {
    if (lean_internal_get_rc(o) != 1) {
        if (LEAN_UNLIKELY(lean_is_never_freed(o))) return;
        if (std::atomic_fetch_add_explicit(lean_get_rc_mt_addr(o), 1, std::memory_order_acq_rel) != -1) return;
    }
    object * todo = nullptr;
    while (true) {
        todo = lean_del_core(o, todo);        // decs each child; children reaching 0 are pushed on `todo`
        if (todo == nullptr) return;
        o = pop_back(todo);
    }
}
```

Freeing a large structure is proportional to its size and happens synchronously at the last `dec` (the paper: pause times are "deterministic but may still be unbounded"). `Runtime.forget` deliberately leaks a graph to skip that cost at process exit.

### Reuse: `reset` / `reuse`

The paper's **resurrection hypothesis**: "many objects die just before the creation of an object of the same kind." The compiler pairs a pattern-matched value with a constructor of the same size built in the same branch. `reset x` checks uniqueness and, if unique, drops the children and keeps the cell; `reuse w in ctor …` writes into that cell (or allocates if `reset` found the value shared). **(real, paper §2: `List.map`)**

```
map f xs = case xs of
  (ret xs)
  (let x = proj1 xs ; inc x ; let s = proj2 xs ; inc s ;
   let w = reset xs ;
   let y = f x ; let ys = map f s ;
   let r = (reuse w in ctor2 y ys) ; ret r)
```

In the shipped compiler the pair is expanded into an explicit fast path (unique: overwrite fields) and slow path (shared: allocate). From the current manual, for `discardElems : List α → List Unit`: **(real, manual "Memory Reuse in IR")**

```
let x_10 : u8 := isShared x_1;
case x_10 : u8 of
Bool.false →                       -- unique: drop the old head, keep the cell
  let x_11 : tobj := proj[0] x_1;
  dec x_11;
  jmp block_1 x_1 x_10
Bool.true →                        -- shared: keep the tail alive, release our reference
  inc x_3;
  dec x_1;
  jmp block_1 ◾ x_10
...
Bool.false →  set x_4[1] := x_7; set x_4[0] := x_6; jmp block_2 x_4     -- write into the old cell
Bool.true  →  let x_9 : obj := ctor_1[List.cons] x_6 x_7; jmp block_2 x_9
```

Reuse works on a *prefix*: if the first k cells are unique and the rest shared, the first k are reused and the rest copied. The paper's red-black tree section shows the flip side: reuse depends on the shape of the code (inlining `balance1`, or passing the old node in explicitly, is what makes insertion allocation-free).

### Primitive in-place updates

Built-in array and string operations check the count themselves. **(real, `lean.h`)**

```c
static inline lean_obj_res lean_ensure_exclusive_array(lean_obj_arg a) {
    if (lean_is_exclusive(a)) return a;
    return lean_copy_expand_array_nonlinear(a, false);   // shared: copy (O(n))
}
static inline lean_object * lean_array_uset(lean_obj_arg a, size_t i, lean_obj_arg v) {
    lean_object * r   = lean_ensure_exclusive_array(a);
    lean_object ** it = lean_array_cptr(r) + i;
    lean_dec(*it);
    *it = v;
    return r;
}
```

### What each operation costs

| Operation | Single-threaded object | Thread-shared object | Persistent object |
| --- | --- | --- | --- |
| `inc` | branch + non-atomic add | relaxed atomic `fetch_sub` | branch, nothing |
| `dec` | branch + non-atomic sub (+ free at 1) | `acq_rel` atomic add (+ free) | branch, nothing |
| uniqueness test | compare count with 1 | always "shared" | always "shared" |
| `Array.set` | in place if count 1, else O(n) copy | always O(n) copy (the copy is single-threaded) | always copy |

The last two rows follow from `lean_is_exclusive`, which returns `false` for any count that is not a positive single-threaded 1. **(real, `lean.h`)**

```c
static inline bool lean_is_exclusive(lean_object * o) {
    if (LEAN_LIKELY(lean_is_st(o))) return lean_internal_get_rc(o) == 1;
    else return false;
}
```

### The 2025–2026 compiler: where the RC passes live now

The "new code generator" (default since 4.22, August 2025) compiles through **LCNF**, a typed A-normal-form IR. Through 2026 the RC machinery moved into it: reset/reuse insertion (4.29, #12315), borrow inference (4.29, #12413), boxing (4.29, #12458), the expanded reset/reuse fast/slow paths (4.30, #12665, "~15% decrease in binary size"), and finally C emission (4.30, #12781, "the final step of the IR/LCNF conversion"). In 4.37.1 the last phase of the pipeline reads: **(real, `Lean/Compiler/LCNF/Passes.lean`)**

```lean
impurePasses := #[
  pushProj (occurrence := 0),
  insertResetReuse,
  elimDeadVars (phase := .impure) (occurrence := 0),
  simpCase,
  inferBorrow,
  explicitBoxing,
  explicitRc,
  expandResetReuse,
  coalesceRC,          -- 4.30 (#13136): merge several incs/decs of one variable in a block
  ...
```

`set_option trace.compiler.ir.result true` still prints the final IR; the per-pass traces `trace.Compiler.explicitRc` and `trace.Compiler.inferBorrow` show RC insertion and borrow decisions with reasons.

## 4. Static vs runtime: what is checked when

| Property | When | By what |
| --- | --- | --- |
| No use after free | Compile time, by construction | The compiler inserts all counts; user code never frees |
| No cycles among pure values | Compile time | Inductive types are built bottom-up and immutable |
| Uniqueness of a value | Run time, at each update | Count == 1 test (`isShared`, `lean_is_exclusive`) |
| Which `inc`/`dec`/reuse are emitted | Compile time | LCNF passes (§3) |
| "This array is updated in place" | Not at all, statically | `dbgTraceIfShared`; since 4.35 `markLinear` + `LEAN_ABORT_ON_NONLINEAR` at run time |
| Borrowed parameter really outlived | Compile time | Borrow inference plus caller-side `inc`/`dec` |
| Thread safety of counts | Run time | Marking objects thread-shared when they cross threads (§11) |
| Data races on mutable cells | Not at all | `IO.Ref` get-then-set races are the programmer's problem |
| Counter overflow | Run time | 32-bit counts freeze ("sticky") instead of wrapping (4.34) |
| `@[extern]` C code obeys ownership | Not at all | Convention, documented in `lean.h` typedefs |
| Stack depth | Run time | Guard page → "Stack overflow detected. Aborting." |

## 5. Aliasing, sharing and mutation

### No references, only values

Lean has no pointer, reference or borrow type in user code. Two variables bound to "the same" array are two counted references to one object; neither can observe a write through the other, because a write to a shared object copies first. **(sketch)**

```lean
def demo : Array Nat × Array Nat :=
  let a := #[1, 2, 3]
  let b := a.set! 0 99      -- a is used below, so the count is 2 here: set! copies
  (a, b)                    -- (#[1,2,3], #[99,2,3])
```

### Functional but in place

"Functional but in-place" (FBIP, the Perceus paper's name for it) means writing the pure algorithm and relying on the count to make it destructive. FPIL's insertion sort is the standard example: the only risky operation is `Array.swap`. **(real, FPIL §8.6, proof terms elided)**

```lean
def insertSorted [Ord α] (arr : Array α) (i : Fin arr.size) : Array α :=
  match i with
  | ⟨0, _⟩ => arr
  | ⟨i' + 1, _⟩ =>
    match Ord.compare arr[i'] arr[i] with
    | .lt | .eq => arr
    | .gt => insertSorted (arr.swap i' i) ⟨i', by grind⟩
```

With `(dbgTraceIfShared "array to swap" arr).swap i' i`, a run that retains the input prints `shared RC array to swap` exactly once: "the copy that results from the call to `Array.swap` is itself unique, so no further copies need to be made."

### The swap trick inside the standard library

To update an element of an array in place, the element itself must be unique while the function runs, but the array still points at it. `Array.modify` therefore takes the element out first. **(real, `Init/Data/Array/Basic.lean`)**

```lean
@[inline]
unsafe def modifyMUnsafe [Monad m] (xs : Array α) (i : Nat) (f : α → m α) : m (Array α) := do
  if h : i < xs.size then
    let v                := xs[i]
    -- Replace a[i] by `box(0)`.  This ensures that `v` remains unshared if possible.
    -- Note: we assume that arrays have a uniform representation irrespective
    -- of the element type, and that it is valid to store `box(0)` in any array.
    let xs'               := xs.set i (unsafeCast ())
    let v ← f v
    pure <| xs'.set i v (Nat.lt_of_lt_of_eq h (size_set ..).symm)
  else
    pure xs
```

`Array.mapM` uses the same trick per slot. `ST.Ref.modify` does it for reference cells via `take`/`put`; `HashMap.alter`/`modify` do it for map values ("This function ensures that the value is used linearly"). The manual's hash map example: **(real, manual "Maps and Sets")**

```lean
def addAlias (aliases : HashMap String (Array String)) (key value : String) :=
  let prior := aliases.getD key #[]
  aliases.insert key (prior.push value)          -- the map still holds `prior`: push copies it

def addAlias'' (aliases : HashMap String (Array String)) (key value : String) :=
  aliases.alter key fun prior? =>
    some ((prior?.getD #[]).push value)          -- one reference: push is in place
```

### What breaks uniqueness silently

Each of these turns an O(1) update into an O(n) copy with no warning. **(sketch, each grounded in the cited source)**

```lean
let ys := xs.set! 0 1; ... xs.size ...     -- any later use of the old version (manual, process')
let (a, _) := (s.arr, s.arr)               -- duplicating a field
m.insert k ((m.get! k).push v)             -- reading out of a container, then writing back (manual, addAlias)
#eval f xs                                 -- "#eval will report that many more values are shared" (FPIL)
Array.mk xs.toList                         -- logical constructors: two O(n) conversions (manual, Arrays)
(← IO.wait task).set! 0 x                  -- a task's result is thread-shared: first write copies (§11)
def table : Array Nat := ...  table.set!…  -- top-level constants are persistent: never unique (§8)
withReader f (…)                           -- ReaderT context is borrowed since 4.30 (#12942); modifying it allocates
```

Optimizer behaviour can also move a read after a write. Issue #2218 (2023) showed an `if` floated below an `Array` update, copying the array every iteration; it was closed in 2025 as "fixed by the new compiler", but the class of problem (a correct program's sharing depends on optimizer choices) remains.

### `dbgTraceIfShared` and `markLinear`

`dbgTraceIfShared msg x` prints `shared RC <msg>` to stderr when `x`'s count is above 1. Since 4.35 (#15052, #15049, #15069), `markLinear` copies a value once if it is shared and then sets a header bit; every later copy-on-write of that object becomes a hard error when the environment variable `LEAN_ABORT_ON_NONLINEAR` is set. **(real, `Init/Data/Array/Basic.lean`)**

```lean
/--
Marks an array as linear, which is a no-op logically.

At runtime the array is first made unique, copying it if the reference is not already unique, and
then marked. If the environment variable `LEAN_ABORT_ON_NONLINEAR` is set, every non-linear use
from that point on causes a panic instead of a silent copy.
-/
@[never_extract, extern "lean_array_mark_linear", expose]
def markLinear (xs : Array α) : Array α := xs
```

It exists for `Array`, `String`, `ByteArray`, `FloatArray`, `Vector`, `HashMap`/`DHashMap`/`HashSet`. It is a runtime check, only on the next write, only for these types. Issue #16800 (late 2026) reports that `Runtime.deepCopy` and `ShareCommon` drop the mark.

### `ptrEq` and friends

Pointer identity is observable only through `unsafe` functions, because it "can distinguish between definitionally equal values". `withPtrEq` (safe) short-circuits an equality check on pointer equality, and the compiler refuses it at types whose values could contain erased types. **(real, `Init/Util.lean`)**

```lean
@[inline] unsafe def ptrEq (a b : α) : Bool := ptrAddrUnsafe a == ptrAddrUnsafe b

@[extern "lean_is_exclusive_obj", never_extract]
unsafe opaque isExclusiveUnsafe {α : Type u} (a : @& α) : Bool
```

## 6. Linearity, affinity, uniqueness in the types

None. A **linear** value must be used exactly once; an **affine** value at most once; a **unique** value has exactly one reference at a given moment (see [concepts](../../concepts.md#6-affine-and-linear-values)). Lean's types say none of this. Uniqueness is a run-time fact recomputed at every update, and the same function serves unique and shared inputs. The Perceus paper names this as the deliberate trade-off: "reuse analysis relies on dynamic runtime information, and thus reuse can be performed generally… a single function that can be used for both unique or shared objects (since the uniqueness property is not part of the type)."

The only static ownership annotation is `@&` (borrowed), which changes calling convention, not typing (§7, §12). Attempts at more:

| Effort | What | Status (Dec 2026) |
| --- | --- | --- |
| `dbgTraceIfShared` | Print when shared | Shipped since Lean 4's start |
| `markLinear` + `LEAN_ABORT_ON_NONLINEAR` | Abort on a copy-on-write of a marked value | Shipped 4.35 (Oct 2026) |
| Lean FRO roadmap Sep 2026 – Feb 2027 | "uniqueness annotations", "stack-allocated objects", "better support for array manipulating programs" | Design phase; implementation "at the beginning of 2027" |
| `lean-unique` (third party) | `@* T` uniqueness contracts checked against the post-RC compiler IR | Prototype pinned to 4.36.0 |

The `lean-unique` README shows the intended feel. **(real, third-party README)**

```lean
def bump (xs : @* Array Nat) (i : Nat) : @* Array Nat := xs.set! i 0

def twice (xs : @* Array Nat) : Array Nat × Array Nat := (bump xs 0, bump xs 1)
-- error: `bump` needs `xs` to be unique, but `xs` is used again afterwards...
```

Its design keeps `@* T` as metadata the kernel ignores ("existing theorems apply unchanged") and checks it *after* RC insertion, so the check sees exactly what runs. Its listed limits: first-order code over arrays, nested arrays and structures only; closures that need a unique capture "cannot be stored, partially applied, or passed to a library function"; library functions without summaries (`Array.reverse`) are rejected.

## 7. Closures

A closure is a heap object: header, C function pointer, arity, number of captured arguments, then the captured values as owned references. Partial application ("pap") of a known function allocates the same object. **(real, `lean.h`)**

```c
typedef struct {
    lean_object   m_header;
    void *        m_fun;
    uint16_t      m_arity;     /* Number of arguments expected by m_fun. */
    uint16_t      m_num_fixed; /* Number of arguments that have been already fixed. */
    lean_object * m_objs[];
} lean_closure_object;
```

Applying it goes through `lean_apply_1` … `lean_apply_16` (`lean_apply_m` for more). "Functions stored in closures use the 'standard' calling convention", that is, every argument owned, so a borrowed value passed to a closure must first be `inc`'d. The paper adds that partially applying a function with borrowed parameters goes through an all-owned wrapper.

A closure can be copied (another count), called any number of times, stored in data, and sent to another thread (it is marked thread-shared, §11). What it captures is shared while the closure lives, which matters for in-place updates. **(sketch)**

```lean
def mkAppender (buf : Array Nat) : Nat → Array Nat :=
  fun x => buf.push x          -- `buf` is captured: the closure holds one count
-- each call: the closure still owns buf, so push sees count ≥ 2 and copies buf every time
```

A thunk (`Thunk α`) is a closure plus a cached result slot; the runtime swaps the closure out atomically when forcing, so two threads forcing the same thunk evaluate it once. **(real, manual "Lazy Computations")**

```
m_value   — saved value, null until computed
m_closure — closure to call; "either the closure or the saved value is a null pointer.
            If both are null pointers, then the thunk is being forced on another thread."
```

## 8. Cyclic and shared data

### Pure data cannot be cyclic

A constructor's fields must exist before the constructor is built, and nothing can be mutated afterwards, so pure values form a directed acyclic graph. The manual: "Because the verifiable fragment of Lean cannot create cyclic data, the Lean runtime does not have a technique to detect it." Sharing is free and common: a DAG with shared subtrees costs one count per extra parent.

### Parent pointers and doubly linked lists

These are not expressible as plain values. The idiomatic replacements are an **arena** (an array of nodes addressed by index, so "pointers" are `Nat`s) or a **zipper** (a focus plus the path back up, rebuilt as you move). The paper's list zipper shows reuse makes moving a zipper allocation-free when unshared. **(real, paper §2)**

```
goForward ([], bs)     = ([], bs)
goForward (x : xs, bs) = (xs, x : bs)      -- compiled with two reset/reuse pairs: no allocation if unshared
```

### Where cycles can form

Mutable cells and closures. An `IO.Ref` can hold a closure that captures the same `IO.Ref`; nothing frees either. **(sketch)**

```lean
def leak : IO Unit := do
  let r ← IO.mkRef (fun (_ : Unit) => (pure 0 : IO Nat))
  r.set (fun _ => do let k ← r.get; k ())      -- the stored closure captures r itself
  -- heap: r → closure → r. When `leak` returns, the cell's count is still 1: never freed.
```

The same holds for task graphs whose closures capture refs that hold the tasks. FPIL's statement that circular references need "mutable references" and that "Lean supports neither" is accurate only for pure code.

### Caches and global data

Top-level constants are computed at module initialization and marked **persistent** (count 0, never counted, never freed). The emitted initializer calls `lean_mark_persistent` on each one. `IO.Ref`s created during initialization are treated as possibly thread-shared. `Runtime.markPersistent` does the same to any graph on request (`unsafe`: "only safe to use on objects … which are not used concurrently"). Consequence: a global array is never unique, so the first write copies it.

### Compacted regions: `.olean` files

Imported modules are **compacted regions**: one contiguous buffer per `.olean`, memory-mapped at a deterministic base address when possible, holding objects with count 0. **(real, `Lean/CompactedRegion.lean`)**

```lean
/--
A compacted region holds multiple Lean objects in a contiguous memory region, which can be
read/written to/from disk. Objects inside the region do not have reference counters and cannot be
freed individually. The contents of `.olean` files are compacted regions.
-/
public structure CompactedRegion where
  filePath       : System.FilePath
  size           : USize
  isMemoryMapped : Bool
  ...
```

The compactor also de-duplicates structurally equal objects ("max sharing") as it writes. Freeing a region while references into it remain is undefined behaviour (`CompactedRegion.free` is `unsafe`). This is how Mathlib's environment loads without allocating or counting millions of objects.

## 9. Resources that are not memory

There are no destructors for user types. A resource is wrapped in an **external object** (`lean_external_object`, a C pointer plus a class with a `finalize` callback), and the finalizer runs when the count reaches zero. File handles work this way, and the manual states the consequence: "There is no explicit way to close a file handle other than by ensuring that there are no references to it." **(real, manual "Files, File Handles, and Streams")**

```lean
IO.FS.withFile (fn : System.FilePath) (mode : IO.FS.Mode) (f : IO.FS.Handle → IO α) : IO α
-- "The file handle is closed when the last reference to it is dropped. If references escape f,
--  then the file remains open even after IO.FS.withFile has finished."
```

`withFile` is only `Handle.mk fn mode >>= f`; it adds no scope. Errors in `IO` are ordinary return values (`EIO ε α` is a state-and-error monad, [effects](effects.md#io-eio-baseio-st)), so an exception path drops references like any other path and the handle closes when the last one goes. `try … finally` exists for other cleanup. `panic!` does not unwind: by default it prints and returns a default value ("we continue execution after panics by default", 4.30 notes), unless `LEAN_ABORT_ON_PANIC` is set.

Other resources follow the same pattern: dropping the last reference to a pure `Task` cancels it; an `IO` task keeps running but sees `IO.checkCanceled = true`; a dropped unresolved `IO.Promise` makes `promise.result?` resolve to `none`. Locks are `Std.Mutex α`, used through `atomically`, which releases on exit via `MonadFinally`.

## 10. Effects, continuations and async

Effects are monads ([effects](effects.md)), and a monadic action is an ordinary closure. There is no runtime stack capture, no fibers and no delimited continuations. A user-defined CPS or list monad can resume a continuation several times; that is safe because values are immutable, and the cost model degrades rather than breaks: anything captured by a continuation that runs twice is shared, so in-place updates on it become copies. (The 4.29 `do` elaborator's ability to invoke a continuation more than once is compile-time code generation, not a runtime feature.)

`Task` is the async primitive (OS thread pool, `LEAN_NUM_THREADS`); `Async` adds promises over libuv. Cancellation is cooperative for `IO` tasks and automatic for pure tasks when their last reference drops. Memory crosses the task boundary by marking (§11).

## 11. Concurrency

### Single-threaded, thread-shared, persistent

The count's sign is the thread mode. New objects are single-threaded (count > 0, plain arithmetic). When a value may be reached from another thread, the runtime first walks everything reachable from it that is still single-threaded and negates its count, so all later updates are atomic. The invariant from the paper: "from multi-threaded values, we can only reach persistent or multi-threaded values." **(real, `object.cpp`, abridged)**

```c
static lean_task_object * alloc_task(obj_arg c, unsigned prio, bool keep_alive) {
    lean_mark_mt(c);                          // the task's closure and everything it captures
    ...
void resolve_core(unique_lock<mutex> & lock, lean_task_object * t, object * v) {
    mark_mt(v);                               // the task's result
    ...
```

Marking also happens when storing into an `IO.Ref` that is already thread-shared or persistent ("our runtime relies on the fact that a single-threaded object cannot be reached from a multi-thread object"), when a shared thunk is forced, and on demand via `Runtime.markMultiThreaded`. The walk visits each object at most once in its life, but task creation is O(reachable single-threaded objects) the first time.

### What this costs and buys

Pure values are immutable, so there are no data races on them; only the counts need synchronizing, and only after marking. The cost is permanent: a thread-shared object never counts as exclusive again (§3), so in-place updates on it always copy, and its counts stay atomic even after other threads are gone. The paper measured "-ST" (atomic counts for everything) at up to 2.31× slower (`unionfind`, Fig. 6); Perceus reports 5%–59% slowdowns for the same experiment in Koka.

### Mutable state across threads

`IO.Ref` reads and writes are each atomic, but a read followed by a write is not; the manual's bank-balance example goes negative. `ST.Ref.modify` holds the cell empty (other readers spin) while the function runs, making the update atomic and keeping the contents unique. `Std.Mutex`, `Std.Channel` and promises are the higher-level tools. **(real, manual "Mutable References")**

```lean
balance.modify fun b =>
  if cost < b then b - cost else b      -- "atomic call to ST.Ref.modify": no negative balance
```

`ST.Ref.take`/`put` (`unsafe`) expose the lock directly; "breaking this invariant may lead to undefined behavior."

## 12. Escape hatches

### `@[extern]` and `@[export]` ownership

The FFI is the C ABI. Object parameters are **owned** by default ("the external code is passed a 'virtual RC token' and is responsible for passing this token along to another consuming function (exactly once) or freeing it via `lean_dec`"); `@&` makes one borrowed ("must only be passed to other non-consuming functions (arbitrarily often) or converted to owned values using `lean_inc`"). Results are always owned. `lean.h` documents the convention in typedefs only; the C compiler checks nothing. **(real, `lean.h`)**

```c
typedef lean_object * lean_obj_arg;   /* Standard object argument. */
typedef lean_object * b_lean_obj_arg; /* Borrowed object argument. */
typedef lean_object * u_lean_obj_arg; /* Unique (aka non shared) object argument. */
typedef lean_object * lean_obj_res;   /* Standard object result. */
typedef lean_object * b_lean_obj_res; /* Borrowed object result. */
```

`@[export]` functions take everything owned; since 4.30 (#13017) a borrow annotation on an `@[export]` declaration is an error. Constructor layout is unspecified, so C must build and take apart Lean data through exported Lean functions.

### `@&` on ordinary functions (new in 4.30)

Until 2026 the manual's statement held that `@&` "has no effect on functions not marked `@[extern]`". Since 4.30 (#12830) borrow inference respects user annotations on any definition, except where correctness overrides them (tail calls, reset/reuse). This is a trade: a borrowed parameter can never be reused in place. From the compiler's tests, the same function with and without `@&` on `p q`: **(real, `tests/elab/compile_borrowed_reset_jp.lean`, abridged)**

```
def testWithAnnotation @&n @&p @&q : obj :=
  jp _jp.1 fst.2 @&snd.3 : obj :=
    let snd := oproj[1] snd.3;
    inc snd;
    let _x.4 := ctor_0[Prod.mk] fst.2 snd;     -- always allocates
    return _x.4;

def testWithoutAnnotation @&n p q : obj :=
  jp _jp.1 fst.2 snd.3 : obj :=
    let snd := oproj[1] snd.3;
    inc snd;
    let _x.4 := reset[2] snd.3;
    let _x.5 := reuse _x.4 in ctor_0[Prod.mk] fst.2 snd;   -- reuses the input pair if unique
    return _x.5;
  ... | Bool.true => dec[ref] q; ...                          -- owned: the unused one is dropped early
```

Inference starts from "all borrowed" and marks a parameter owned when it is reset, stored in a constructor, passed to an owned parameter, partially applied, or passed in a self tail call. The real output on `isNone : Option α → Bool`: **(real, `tests/elab/simple_reuse.lean`)**

```
[Compiler.inferBorrow] size: 5
    def isNone._redArg @&x : UInt8 :=
      cases x : UInt8
      | Option.none => let _x.1 := 1; return _x.1
      | Option.some => let _x.2 := 0; return _x.2
```

### `unsafe`, `implemented_by`, raw pointers

`unsafe` definitions are invisible to the logic and may use `unsafeCast`, `ptrAddrUnsafe`, `isExclusiveUnsafe`, `Ref.take/put`. `@[implemented_by]` swaps a compiled body for an unchecked one, which is how `modifyMUnsafe` and `mapMUnsafe` (§5) ship. There are no raw pointers or pointer arithmetic in Lean source; `USize` addresses from `ptrAddrUnsafe` cannot be dereferenced. There is no custom-allocator, arena or region API; `Runtime.forget`, `Runtime.markPersistent` and `Runtime.deepCopy` are the only knobs on object lifetime.

## 13. What can still go wrong

| Failure | Possible? | Notes |
| --- | --- | --- |
| Use after free, double free | Not in safe Lean | Ruled out by compiler-inserted counts; possible through `unsafe`, wrong `@[extern]` C, freeing a compacted region, `Ref.put` misuse |
| Leaks | Yes | `IO.Ref`/closure cycles; `Runtime.forget`; escaped handles; frozen counts (below) |
| Silent O(n) copies | Yes, the common one | §5 |
| Out of memory | Aborts | `lean_internal_panic_out_of_memory`; 4.31 turned several silent allocation failures into panics |
| Stack overflow | Yes | Non-tail recursion over long lists; only self tail calls become loops ("two functions that each end with a tail call to the other will not be optimized", FPIL). Since 4.30 the default stack is 1 GB, "pages are allocated dynamically", configurable with `LEAN_STACK_SIZE_KB`; overflow prints "Stack overflow detected. Aborting." |
| Pauses | Yes, bounded by garbage freed | Freeing a big graph is synchronous at the last `dec`; no tracing pauses |
| Fragmentation | Not addressed by Lean | Objects never move; left to mimalloc |
| Counter overflow | Was a bug | 4.34 (#14838): "on machines with at least 18GB of free RAM this could be turned into a use-after-free in the official kernel and extended into a proof of False". Counts now freeze in a "sticky" band (an intentional, bounded leak) |

The sticky band, as implemented: **(real, `lean.h`)**

```c
#define LEAN_RC_STICKY      (INT_MIN + 0x10000000)
#define LEAN_RC_STICKY_DROP (INT_MIN + 0x20000000)
/* ... This trades an unbounded but practically exceedingly unlikely memory leak for memory safety
   under reference-count over/underflow. */
```

## 14. Proofs and erasure

### Erasure

Types, type formers and proofs have no run-time representation ([type-system](type-system.md#proof-irrelevance-and-erasure)). They disappear from constructor fields and from function arguments, and where a placeholder is needed (polymorphic positions) they are `lean_box(0)`, printed `◾` in IR (`discardElems (x_1 : ◾) (x_2 : tobj)` in §3). A subtype, `Fin n` or `Vector α n` costs nothing beyond its data; `Decidable p` is a `Bool`.

Erasure has one memory-model consequence the compiler now guards against: two values that differ only in an erased type can be the same object, so pointer equality does not imply equality at such types. That is why `withPtrEq` checks the type (4.36 added the check, `LCNF/WithPtrEq.lean`).

### The logic does not see memory

Lean's prover reasons about the logical model (an `Array` is a `List`, a `Thunk` is a function from `Unit`); counts, sharing, in-place updates and copies are invisible to it. `#eval` itself is misleading about sharing. FPIL: "Lean's proof logic works at the level of pure functional programs, not the underlying implementation. This means that the best way to discover whether a program unnecessarily copies data is to test it." Code marked `unsafe`/`implemented_by` is trusted to agree with its reference definition.

### Proofs about the runtime itself

The 4.37.1 repository carries a Lean model (introduced alongside the 4.34 overflow fix; exact date unverified) of `lean_inc_ref_n`/`lean_dec_ref`, kept in sync with `lean.h` by comments, with theorems that the 32-bit count refines an ideal `Nat` count and that overflowed counts never free. **(real, `tests/verif/Verif/runtime/RC.lean`)**

```lean
/-! A model of what `lean_inc_ref_n` and `lean_dec_ref` do to a reference count, and proofs of
the properties they exist to provide: that a count tracks the references it stands for, that an
object is freed only when its last reference disappears, and that a count which cannot track them
any more (because of overflow) leaks the object rather than freeing it too early. -/
theorem run_spec (rc : Int32) (ops : List Op) : ...
theorem run_never_frees (rc : Int32) (ops : List Op) (h : isNeverFreed rc) : ...
```

This verifies the counter arithmetic, not the compiler's insertion of `inc`/`dec`.

## 15. Other targets

There is no JavaScript or WebAssembly *language* target. The runtime does build with Emscripten (`#ifdef LEAN_EMSCRIPTEN` branches exist in `object.cpp`, e.g. `LEAN_ABORT_ON_NONLINEAR` is ignored there), which compiles the same C runtime and the same RC scheme to Wasm; this is not documented as a user target. The LLVM backend (`EmitLLVM`) emits the same RC calls as the C backend. The IR interpreter used in the editor runs the same RC semantics but, per FPIL and the manual, reports more sharing than compiled code.

## 16. Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| Disabling reuse slows `rbmap` 3.23×, `const_fold` 1.64×, `unionfind` 1.41×; disabling borrow inference slows `binarytrees` 1.14×, `deriv` 1.16×; all-atomic counts slow `unionfind` 2.31×, `rbmap` 1.71×, `parser` 1.68× | Paper Fig. 6 (IFL 2019, i7-3770, 50 runs) | Measured, but on the 2019 compiler and runtime |
| Lean faster than GHC, OCaml, MLKit, Swift on `const_fold`, `deriv`, `rbmap`; "Lean is 5x as fast as OCaml on `const_fold`"; "Lean spends only 17% of the runtime deallocating memory, while OCaml spends 90% in the GC" (excluding count updates) | Paper Fig. 7 | Same caveats; authors note absolute times depend on "many factors other than the implementation of garbage collection" |
| Updates on shared trees (`rbmap_1`, a snapshot after every insert) run 4.72× slower than unshared | Paper Fig. 6 | Shows the cost of losing uniqueness |
| Pure array quicksort comparable to OCaml/Haskell `ST` destructive versions | Paper §8 | Lean used boxed elements; MLton and Swift unboxed |
| Atomic counts: 5% (`rbtree`) to 59% (`nqueens`) slowdown | Perceus TR (Koka, same tagging scheme) | Different language and runtime |
| Expanded reset/reuse in LCNF: "~15% decrease in binary size and slight speedups" | 4.30 release notes | Vendor claim, no benchmark table |
| `List.cons` 24 bytes instead of 32 | 4.35 release notes (#14948) | Arithmetic from the header layout |
| `LEAN_MI_SECURE`: "2%-20% instruction count" | 4.31 release notes | Vendor claim |

No independent, current (2025–2026) benchmark of Lean's memory management against other languages was found.

## 17. What it costs the programmer

There is nothing to write: no lifetimes, no ownership annotations, no frees. The costs are all in knowing what the compiler and runtime will do.

**Invisible performance cliffs.** The same source can be O(n) or O(n²) depending on whether an earlier line still holds a reference. FPIL: "understanding whether a value is referred to uniquely may require reading the whole program." There is no compile-time error for a copy; the tools are runtime traces. Since 4.35 a marked value can at least fail loudly. **(real, runtime panic text, `object.cpp`)**

```
INTERNAL PANIC: array marked by `Array.markLinear` was used non-linearly
```

(The message is assembled from `lean_internal_panic`, which prints `"INTERNAL PANIC: %s\n"` and exits with status 1, preceded by a backtrace.)

**Instrumentation changes proofs.** Adding `dbgTraceIfShared` to `insertSorted` changes the term, so FPIL has to add `grind [dbgTraceIfShared]` to the termination proof.

**Reading IR.** Diagnosing a copy means reading `trace.compiler.ir.result` (§1), and the manual warns that "the specifics of reference count manipulations can depend on the results of optimization passes such as inlining."

**Awkward or impossible patterns.**

| Pattern | Status |
| --- | --- |
| Doubly linked list, graph with back edges | Arena of indices, zipper, or `IO.Ref` (and then manual cycle breaking) |
| Persistent (shared, versioned) arrays and hash maps | Every update copies the whole array; use `TreeMap`/`PersistentHashMap` |
| Unboxed array of `UInt64` or of structures | Only `ByteArray`/`FloatArray`; `Array UInt64` boxes each element |
| Struct layout control, value types, stack allocation | Not available |
| Guaranteed in-place update across a closure capture | Not expressible |
| Deterministic close of a resource that escaped | Not available: no explicit `close` for `Handle` |
| Mutual tail recursion | Grows the stack |

## 18. Rosetta: six small tasks

### 1. In-place map

`Array.map` writes into the same buffer when the array is unique, using the `box(0)` swap per slot (§5, `mapMUnsafe`). `List.map` reuses each cons cell (§3). **(sketch)**

```lean
def doubleAll (xs : Array Nat) : Array Nat := xs.map (· * 2)

def main : IO Unit := do
  let xs := (Array.range 10).markLinear          -- optional: abort if it is ever copied
  let ys := doubleAll xs                          -- xs dead after this: in place, no allocation
  IO.println ys
```

Memory: no new buffer if `xs` has count 1; one O(n) copy if anything else still references it. With `LEAN_ABORT_ON_NONLINEAR=1`, the copy becomes an abort.

### 2. Call a closure twice

Accepted. `f` is a counted closure object; both calls share it. **(sketch)**

```lean
def applyTwice (f : α → α) (x : α) : α := f (f x)

def main : IO Unit := do
  let big := Array.range 1000
  let f := fun (n : Nat) => n + big.size          -- closure object capturing `big` (count +1)
  IO.println (applyTwice f 0)                     -- each call: inc f before applying, closure stays alive
```

Memory: one closure allocation; `big` lives until the closure's count drops to 0. If `f` mutated `big` (`big.push n`), each call would copy `big`, because the closure keeps holding it.

### 3. Tree with parent pointers

Rejected in the sense that it cannot be written as a value: a node cannot refer to a parent built after it. The usual answer is an arena. **(sketch)**

```lean
structure Node where
  label  : String
  parent : Option Nat        -- index into the arena
  kids   : Array Nat

def build : Array Node :=
  #[{ label := "root", parent := none,   kids := #[1, 2] },
    { label := "a",    parent := some 0, kids := #[] },
    { label := "b",    parent := some 0, kids := #[] }]
-- freeing: drop the arena; one dec frees the array and every node, no cycles to collect
```

With `IO.Ref` parents the structure is cyclic, and nothing frees it unless the program clears the refs first (§8).

### 4. Open a file, use it, guarantee it is closed

There is no explicit close; the handle closes when its last reference drops, including on the error path, because `IO` errors are returned values. **(sketch)**

```lean
def firstLine (path : System.FilePath) : IO String :=
  IO.FS.withFile path .read fun h => do
    let line ← h.getLine
    if line.isEmpty then throw (IO.userError "empty file")   -- h's count drops on this path too
    return line
-- closed when `h` dies: end of the callback here. If the callback stored h in an IO.Ref or
-- returned it, the file would stay open ("If references escape f, then the file remains open").
```

### 5. Share a large immutable value between two tasks

Accepted; no copy. Spawning marks the captured graph thread-shared once (an O(size) walk), after which all counts on it are atomic. **(sketch)**

```lean
def main : IO Unit := do
  let table := Array.range 10_000_000                       -- single-threaded, count 1
  let t1 := Task.spawn fun _ => table.foldl (· + ·) 0        -- mark_mt(closure) walks table: now thread-shared
  let t2 := Task.spawn fun _ => table.size                   -- already marked: no walk
  IO.println (t1.get + t2.get)
-- a later table.set! 0 1 would copy all 10M slots: thread-shared objects are never exclusive
```

### 6. Use after free / use after move

Neither exists: giving a value away never invalidates the old name, and the compiler keeps it alive as long as it is used. The program is accepted and correct; the cost is a copy. **(sketch)**

```lean
def main : IO Unit := do
  let xs := #[1, 2, 3]
  let ys := xs.push 4          -- xs is used below → inc xs → push copies
  IO.println (xs, ys)          -- (#[1, 2, 3], #[1, 2, 3, 4]): xs is intact
```

With `let xs := #[1, 2, 3].markLinear` and `LEAN_ABORT_ON_NONLINEAR` set, the same program aborts at `push` with "array marked by `Array.markLinear` was used non-linearly". That is the only form of "use after move" error Lean has: at run time, opt-in, per value.

## 19. Takeaways as options

| Option | What it gives | What it costs |
| --- | --- | --- |
| Compiler-inserted RC over immutable data (no user annotations) | No GC, deterministic freeing, simple FFI (objects never move), no cycles in the pure fragment | Count traffic on every share; cycles only via mutable cells; freeing pauses proportional to garbage |
| Reset/reuse ("resurrection hypothesis") | Pure `map`, tree insertion, zippers allocate nothing when unshared, even for a unique prefix | Depends on code shape and inlining; invisible in types |
| Copy-on-write primitives checking `count == 1` | Imperative-speed arrays, strings, hash maps from pure code | Silent O(n) copies; performance is a whole-program property |
| Inferred borrowing, plus optional `@&` | Fewer count updates without annotations | A borrowed parameter cannot be reused; ABI decisions are heuristic and traced, not specified |
| Thread mode in the count's sign; mark on crossing | Non-atomic counts for the common single-thread case | O(graph) marking at task creation; shared objects never update in place again |
| Persistent objects and compacted, memory-mapped regions | Zero-cost loading and no counting for large immutable data (libraries, proof environments) | Never freed individually; global constants never unique |
| Runtime linearity marks (`markLinear`) | Opt-in loud failure instead of silent copies, no type-system change | Run-time only, per type, only on the next write, easy to lose (deepCopy) |
| Uniqueness/linearity in types (Lean's 2027 plan; `lean-unique`; Perceus suggests combining) | Static guarantee of in-place update, removable runtime checks | Annotation burden, polymorphism over uniqueness, closures and library summaries are the hard parts `lean-unique` lists |
| Erasure of proofs and types | Refinements and indices are free at run time | Pointer equality no longer implies equality at types containing erased data |
| Verifying the runtime's counter arithmetic in the language | Machine-checked overflow and freeing properties | Covers the arithmetic, not RC insertion by the compiler |

## Corrections applied to other pages

Applied to the sibling pages on 2026-12-20.

- [runtime.md](runtime.md#reference-counting-and-reuse-functional-but-in-place) says "`dbgTraceIfShared` and the IR trace are the only tools" for observing uniqueness. Since 4.35 (October 2026) `markLinear` plus `LEAN_ABORT_ON_NONLINEAR` adds a runtime check that aborts on a copy-on-write of a marked `Array`, `String`, `ByteArray`, `FloatArray`, `Vector` or hash map.
- [runtime.md](runtime.md#pipeline) gives the pipeline as "LCNF → IR → C". Since 4.30 (#12781) C is emitted from LCNF, and reset/reuse, borrow inference, boxing and RC insertion all run as LCNF passes (4.29–4.30). The IR still exists and `trace.compiler.ir.result` still prints it.
- [runtime.md](runtime.md#borrowing-extern-export) says borrow annotations "are mostly inferred", which is right; it is worth adding that since 4.30 (#12830) a user `@&` on an ordinary (non-`@[extern]`) definition is honoured, while the reference manual's docstring for `@&` still says it "has no effect on functions not marked `@[extern]`" (out of date), and that `@&` on `@[export]` is an error (#13017).
- [runtime.md](runtime.md#trade-offs) lists "atomic counts for shared-across-threads values" as a cost; the larger cost found here is that thread-shared objects are never treated as exclusive, so every in-place update on them copies.
- [overview.md](assessment.md#sources) and [runtime.md](runtime.md#sources) record *Counting Immutable Beans* as "abstract only (full text not read)". This page read the full text; its 16-byte header and per-page allocator descriptions are superseded (8-byte header; mimalloc since 4.35).
- FPIL's statement (quoted on this page, §8) that Lean supports neither uncontrolled recursion nor mutable references, so cycles are impossible, holds only for pure code; `IO.Ref` and closures can form leaked cycles.

## Sources

- Lean reference manual, https://lean-lang.org/doc/reference/latest/ (local copy, 4.38.0-rc2): `Run-Time-Code/` (index, `Boxing`, `Reference-Counting`, `Multi-Threaded-Execution`, `Foreign-Function-Interface`) for the RC model, IR examples, FFI ownership; `The-Type-System/Inductive-Types` §4.4.4 for run-time representation and trivial wrappers; `Basic-Types/` `Arrays`, `Natural-Numbers`, `Fixed-Precision-Integers`, `Lazy-Computations`, `Maps-and-Sets` for representations and linear-use advice; `IO/` `Mutable-References`, `Tasks-and-Threads`, `Files___-File-Handles___-and-Streams` for refs, tasks, promises, handles; `Iterators/Run-Time-Considerations`.
- *Functional Programming in Lean*, https://lean-lang.org/functional_programming_in_lean/: `Programming___-Proving___-and-Performance/` `Insertion-Sort-and-Array-Mutation`, `Special-Types`, `Summary` (tail calls, `dbgTraceIfShared`, `#eval` caveat, cycles statement).
- Lean 4.37.1 toolchain sources: `include/lean/lean.h` (header, counts, sticky band, closures, arrays, ownership typedefs, `lean_is_exclusive`); `src/lean/Lean/Compiler/LCNF/` `Passes.lean`, `InferBorrow.lean`, `ExplicitRC.lean`, `ResetReuse.lean`, `ExpandResetReuse.lean`, `CoalesceRC.lean`, `ExplicitBoxing.lean`, `WithPtrEq.lean`, `EmitC.lean`, `ToDecl.lean`; `Lean/Compiler/IR.lean`; `Lean/CompactedRegion.lean`, `Lean/Environment.lean`; `Init/Data/Array/Basic.lean` (`markLinear`, `modifyMUnsafe`, `mapMUnsafe`, `swap`), `Init/System/ST.lean`, `Init/System/IO.lean` (`Runtime.*`, `withFile`), `Init/Util.lean` (`dbgTraceIfShared`, `ptrEq`, `withPtrEq`).
- Lean v4.37.1 runtime on GitHub, https://github.com/leanprover/lean4/tree/v4.37.1/src/runtime: `object.cpp` (freeing loop, `lean_mark_mt`, `lean_mark_persistent`, tasks, thunks, nonlinearity panic), `io.cpp` (`ST.Ref` primitives), `compact.cpp`, `mimalloc.cpp`, `stack_overflow.cpp`, `thread.cpp`.
- Lean tests at v4.37.1: `tests/elab/simple_reuse.lean`, `tests/elab/compile_borrowed_reset_jp.lean` (real borrow/RC traces); `tests/verif/Verif/runtime/RC.lean` (verified counter model).
- Lean release notes, https://lean-lang.org/doc/reference/latest/releases/ v4.22.0 through v4.37.0: compiler migration to LCNF (4.29, 4.30), user borrow annotations (4.30), 1 GB stack (4.30), mimalloc hardening and allocation-failure fixes (4.31), `dbgTraceIfShared` leak fix (4.33), RC overflow fix (4.34), `markLinear`, mimalloc allocator, 24-byte cons cells (4.35), derived-borrow change (4.36).
- Ullrich & de Moura, *Counting Immutable Beans: Reference Counting Optimized for Purely Functional Programming*, IFL 2019, https://arxiv.org/abs/1908.05647 (full text): λRC, reset/reuse, borrow inference, thread tagging, benchmarks.
- Reinking, Xie, de Moura, Leijen, *Perceus: Garbage Free Reference Counting with Reuse*, MSR-TR-2020-42 v4 / PLDI 2021, https://www.microsoft.com/en-us/research/wp-content/uploads/2020/11/perceus-tr-v4.pdf: relation to Lean (drop/reuse specialization, precise RC, FBIP name), uniqueness-in-types discussion, atomic-count slowdowns.
- Lean FRO roadmap Sep 2026 – Feb 2027, https://lean-lang.org/fro/roadmap/y4-1/: "uniqueness annotations", "stack-allocated objects".
- `lean-unique` (third-party prototype), https://github.com/posix4e/lean-unique: `@*` uniqueness contracts and their limits.
- lean4 issues #2218 (if-then-else breaks linearity, fixed by the new compiler) and #16800 (`deepCopy`/`ShareCommon` drop the linear mark), https://github.com/leanprover/lean4/issues.
