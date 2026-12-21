# OxCaml: memory model

Back to [overview](overview.md). OCaml 5 manages memory with a **tracing garbage collector** (a runtime that finds objects no longer reachable from the program and reuses their memory): a small per-domain young heap collected by copying, and one shared old heap collected by a mostly-concurrent, non-moving mark-and-sweep. OxCaml keeps that GC and adds **modes** (compile-time labels on how a value is used) that let the compiler put some values on a stack instead of the GC heap, refuse escapes, refuse data races, and track sole ownership; **layouts** (a classification of types by machine representation) that let values live unboxed in registers and flat inside other values; and a checked **`[@zero_alloc]`** attribute that proves a function never touches the GC heap. The GC is never removed: modes and layouts let a program avoid it where it chooses to.

| | |
| --- | --- |
| Mechanism | Tracing GC (generational: per-domain copying minor heaps, shared concurrent mark-and-sweep major heap) **[OCaml 5]**, plus region-based stack allocation checked by the `local` mode **[OxCaml · Stable]** |
| Decided when | Reclamation of heap values: run time (GC). Reclamation of `local` values: compile time (region ends, stack pointer reset). Escape, race and aliasing rules: compile time |
| GC? | Yes, always present. A function can be proved GC-free (`[@zero_alloc]`) |
| RC? | No |
| Annotations the programmer writes | None required (legacy modes are the defaults). Optional: `@ local`, `stack_`, `exclave_`, `@ unique`, `@ once`, `@ portable`, `@ contended`, modalities `@@ global`/`@@ aliased`/`@@ portable`, kinds `: immutable_data`, layouts `float#`/`#( … )`, `[@zero_alloc]`. Interfaces (`.mli`) must spell out modes; implementations infer them |
| What can go wrong at run time | GC pauses, OOM, leaks through live references, stack overflow, unresumed continuations leaking fibers, `Continuation_already_resumed`, unsafe escape hatches (`Obj.magic`, `[@local_opt]` on externals, C stubs). Use-after-free of `local` values and data races in mode-checked code are ruled out at compile time |

Tags used on every page: **[OCaml 5]** = upstream OCaml 5.x; **[OxCaml · Stable/Beta/Alpha]** = OxCaml-only, with the maturity the compiler itself assigns (`parsing/language_extension.ml` at commit `87bed6c`, 2026-12-19; see [overview](assessment.md#stability-classification)). OxCaml's word for "experimental" is **Alpha**. Snippets are **(real)** (copied or lightly abridged from the cited source; compiler output included) or **(sketch)** (written for this page, never compiled). Nothing was compiled or run for this page.

## 1. The model in one example

A function that sums prices with a stack-allocated counter and closure, returning a fresh heap record. **(sketch, after the stack-allocation reference and the Oxidizing paper's `convert_currency`)**

```ocaml
type summary = { total : float; count : int }          (* ordinary boxed record *)

let summarise (prices : float array) : summary =
  let acc = stack_ (ref 0.0) in                         (* 1: on the local stack   *)
  let n = ref 0 in                                      (* 2: inferred local       *)
  Array.iter prices ~f:(fun p ->                        (* 3: closure captures acc *)
      acc := !acc +. p;                                 (*    so it is local too   *)
      incr n) [@nontail];                               (* 4: keep region open     *)
  { total = !acc; count = !n }                          (* 5: GC heap, returned    *)
```

| Value | Lives | Freed by, when |
| --- | --- | --- |
| `acc` cell | Local stack of the current fiber (a separate stack laid out like the minor heap, not the C call stack) | Stack pointer reset when `summarise`'s region ends |
| `n` cell | Local stack if inference proves it does not escape (the reference assumes "that `incr` takes its argument `local`ly"), else minor heap | Same, or the GC |
| The closure `fun p -> …` | Local stack: it captures local `acc`, so it *must* be local | Region end |
| Contents of `acc` (a `float`) | The `float` stored in a mutable field must be `global`, so each `!acc +. p` result is a boxed float on the GC heap, unless Flambda 2 unboxes it | Minor GC |
| The returned `summary` | Minor heap (young generation), promoted to the major heap if it survives a minor collection | Major GC when unreachable |

What the compiler checked: `Array.iter` must take `~f` at mode `local` (an `iter` typed `f:('a -> unit) @ local` as the reference recommends; whether a given library's `Array.iter` is annotated was not checked). With the unannotated type `val iter : 'a list -> f:('a -> unit) -> unit`, line 3 is rejected, as in the reference's `length` example: *"Error: The value count is local, so cannot be used inside a closure that might escape"*. Line 4: without `[@nontail]`, the call is in tail position, the region would end before the call, and the compiler rejects passing a local closure to a tail call ([§17](#17-what-it-costs-the-programmer)).

## 2. Where values live

### Value representation **[OCaml 5]**

Every OCaml value is one machine word: either an **immediate** (an integer with its low bit set to 1, "tagged"), or a pointer to a **block** (a heap object with a one-word header). Header layout on 64-bit in OxCaml's runtime **(real, `runtime/caml/mlvalues.h`)**:

```c
     +----------+--------+-------+-----+
     | reserved | wosize | color | tag |
     +----------+--------+-------+-----+
bits  63    64-R 63-R  10 9     8 7   0

where 0 <= R <= 31 is HEADER_RESERVED_BITS. R is always
set to 8 for the OxCaml compiler in order to support
mixed blocks. In the upstream compiler, R is set with the
--enable-reserved-header-bits=R argument.
```

`wosize` is the size in words, `color` is the GC's mark state, `tag` distinguishes constructors and special blocks (closures, strings, float arrays, custom blocks). The GC scans every field of an ordinary block, so every field must be a valid value: this is why upstream `float`, `int64`, `int32` are boxed (a pointer to a block holding the raw bits), and why records whose fields are all `float` get the special "flat float record" representation.

### Layouts: unboxed and flat values **[OxCaml · Stable]**

OxCaml classifies every type by a **layout**, part of its **kind** (the type of a type). Unboxed types have non-`value` layouts and never allocate **(real, unboxed types intro)**:

```
* `float64` is the layout of the `float#` unboxed float type.
* `float32` is the layout of the `float32_u` unboxed 32-bit float type.
* `void` is the layout of the `unit#` unbox unit type. It has no runtime representation.
* `bits8` … `bits64`, `word`, `vec128` (SIMD)
* `l1 & l2 & ... & lk` is the layout of unboxed products
```

```ocaml
(* real, unboxed types intro *)
type t = #{ f : float# ; s : string }        (* unboxed record: passed in two registers *)
let inc #{ f ; s } = #{ f = Float_u.add f #1.0 ; s }

let flip #(x,y,~lbl:z) = #(~lbl:z,y,x)       (* unboxed, labelled tuple *)
```

A boxed record may contain unboxed fields; it becomes a **mixed block**, whose header's reserved bits record how many leading fields the GC must scan; the compiler reorders fields so values come first **(real, unboxed types intro)**:

```ocaml
type t =
  { w : float#;
    x : string;
    y : int64_u;
    z : int
  }
(* "The compiler will represent this type with a block where the fields are in the
   order x, z, w, y." *)
```

Arrays of unboxed elements are packed by width (`int16#` arrays hold four per word; tags such as `Untagged_int16_array_one_tag` encode padding). `'a or_null` is an option that does not allocate: `Null` is the machine word 0, which no ordinary OCaml value can be (layout `value_or_null`).

### Where each value goes

| Place | How a value gets there | Status |
| --- | --- | --- |
| Registers | Immediates (`int`, constant constructors, `bool`), unboxed numbers, unboxed products, `unit#` (nothing at all) | [OCaml 5] immediates; [OxCaml · Stable] unboxed |
| Local stack (per fiber) | `local` values: `stack_` allocations, inferred non-escaping allocations, closures that capture locals, results of `exclave_` functions in the caller's region | [OxCaml · Stable] |
| Minor heap (per domain) | Every other allocation: bump-pointer, a few instructions | [OCaml 5] |
| Major heap (shared) | Promoted survivors; large blocks allocated directly | [OCaml 5] |
| Inline in a parent block | Unboxed fields of mixed blocks, elements of unboxed arrays | [OxCaml · Stable] |
| Outside the OCaml heap | `Bigarray`/bigstring data, custom blocks' payloads, C memory | [OCaml 5] |
| Statically allocated | Constant structures lifted by the compiler (e.g. `let mk () = { x = 1 }` may return one shared block, see [§6](#uniqueness-and-linearity)) | [OCaml 5] + Flambda |

The local stack is a separate memory area per fiber: the runtime's `struct stack_info` carries `local_arenas`, `local_sp` and `local_limit` (`runtime/caml/fiber.h`); the reference manual says stack allocations "do not take place on the function call stack, but on a separately-allocated stack that follows the same layout as the OCaml minor heap", which is what lets `exclave_` return a value into the caller's frame without copying.

## 3. Who frees, and when

### The GC **[OCaml 5]**

| Generation | Algorithm | Pauses |
| --- | --- | --- |
| Minor heap, one per domain | Copying collection of live young objects into the major heap. **Stop-the-world across all domains**: the ICFP 2020 paper measured a concurrent alternative and found "the stop-the-world minor collector outperforms the concurrent minor collector in almost all circumstances" | Every minor GC stops every domain |
| Major heap, shared | Incremental, mostly concurrent, **non-moving** mark-and-sweep, best-fit / size-class allocator; "a few short stop-the-world pauses" to change cycle phase | Bounded slices; the paper's worst benchmark saw a 635–1125 ms maximum pause, 47–171 ms at the 99.9th percentile |
| Compaction | Not automatic in OCaml 5: reintroduced in 5.2 as an explicit `Gc.compact ()` (from memory of the 5.2 changelog; not re-read) | Full stop when called |

The compiler inserts no frees. It inserts: allocation (bump the minor-heap pointer, check the limit), **poll points** (where a domain checks whether another domain requested a stop-the-world), and **write barriers**: every store of a pointer into a mutable field of a block goes through `caml_modify`, which records old-to-young pointers for the minor GC and keeps the concurrent marker's invariant (a "deletion/Yuasa/snapshot-at-the-beginning" barrier, per the ICFP 2020 paper). Initialising writes and reads need no barrier, which is why OCaml favours immutable data. OxCaml's **externality** kind axis lets the compiler skip `caml_modify` when the stored type is known never to be a GC pointer (`mod external_`).

| Operation | Cost |
| --- | --- |
| Heap allocation | Pointer bump + limit check |
| Immutable field read | One load, no barrier |
| Mutable pointer write | `caml_modify` call (or skipped for `external_` types) |
| Atomic read/write | Fence instructions; the PLDI 2018 memory-model paper reports "no overhead on x86, ~0.6% on ARM" for the plain-access side of the model |
| `local` allocation | Bump the local stack pointer (no limit-triggered GC) |
| End of region | Reset the local stack pointer |

### Regions **[OxCaml · Stable]**

A **region** is a stretch of code whose local allocations are freed together. Function bodies, loop bodies, `lazy` bodies and module-level bindings are regions **(real, stack allocation reference)**:

```ocaml
let f () =
  let counter =
    let r = stack_ (ref 42) in
    incr r;
    r                     (* outlives r's scope, but not f's region: accepted *)
  in
  ...
```

`exclave_` ends the current region early and runs the rest in the caller's region, so a function can return a stack value **(real, reference)**:

```ocaml
let make () = exclave_
  ref 0                   (* allocated in the caller's region *)

let rec maybe_length p l =
  match l with
  | [] -> Some 0
  | x :: xs ->
      if p x then None
      else begin
        match maybe_length p xs with
        | None -> None
        | Some count -> exclave_ Some (count + 1)   (* O(1) stack: exclave delayed *)
      end
```

### `[@zero_alloc]`: a checked "never touches the GC" **[OxCaml · Stable]**

The check runs late, after inlining and unboxing, and reports every offending site **(real, `zero_alloc_check.md`)**:

```ocaml
let[@zero_alloc] local_pair x y  = stack_ (x,y)   (* passes: stack allocation is allowed *)
let[@zero_alloc] pair x y  = (x,y)                (* fails *)
```

```
Error: Annotation check for zero_alloc failed on function Test.foo (camlTest__foo_3_6_code)
...
Error: called function may allocate (indirect call)
...
Error: allocation of 24 bytes
```

| Variant | Meaning |
| --- | --- |
| `[@zero_alloc]` (relaxed) | No allocation on paths that return normally; allocation on paths that `raise` with a backtrace is ignored |
| `[@zero_alloc strict]` | No allocation on any path |
| `[@zero_alloc opt]` | Checked only in optimised builds (`-zero-alloc-check all`) |
| `[@zero_alloc assume]` | Trusted, not analysed |

Limits the documentation states: "all indirect calls are considered to be allocating"; "the check ignores poll instructions… Therefore, `[@zero_alloc]` is not sufficient to ensure the absence of context switches"; results are "very sensitive to the optimization level". It costs nothing at run time.

## 4. Static vs runtime: what is checked when

| Property | When | By what | Status |
| --- | --- | --- | --- |
| Heap memory not freed while reachable | Run time | GC | [OCaml 5] |
| A `local` value does not outlive its region | Compile time | Locality mode | [OxCaml · Stable] |
| `stack_` really allocates on the stack | Compile time (error if it would escape) | `stack_` | [OxCaml · Stable] |
| A function performs no heap allocation | Compile time, after optimisation | `[@zero_alloc]` | [OxCaml · Stable] |
| A `unique` value has no other reference | Compile time | Uniqueness analysis | [OxCaml · Stable] (for data-race APIs); destructive uses Alpha |
| A `once` closure runs at most once | Compile time | Linearity | [OxCaml · Stable] |
| A continuation is resumed at most once | Run time (`Continuation_already_resumed`) | Runtime flag on the continuation | [OCaml 5] |
| A continuation is resumed at least once | Not at all ("the user's responsibility") | — | [OCaml 5] |
| No data race in mode-checked code | Compile time | Portability + contention | [OxCaml · Stable] |
| Mutable field writes are GC-safe | Run time | Write barrier | [OCaml 5] |
| Array bounds | Run time (removable with `unsafe_get`) | Bounds check | [OCaml 5] |
| Marshalled data has the expected type | Not at all | — | [OCaml 5] |
| Stack depth | Run time (stack overflow → exception on native Linux; fibers grow by copying) | Runtime | [OCaml 5] |
| Pause times, heap size | Not at all (tunable via `OCAMLRUNPARAM`/`Gc.set`) | — | [OCaml 5] |

Modes have no run-time tags; they are erased after type checking.

## 5. Aliasing, sharing and mutation

OCaml has no borrows or interior pointers in the base language: values are shared by copying the word (pointer or immediate). Mutation is explicit (`mutable` fields, `ref`, arrays) and visible through every alias **[OCaml 5]**. Block indices **[OxCaml · Stable]** add typed, unboxed offsets into a block (`(line, int) idx_imm`, `idx_mut`, `idx_atomic`) without interior pointers.

### Borrowing with `local` **[OxCaml · Stable]**

A `local` parameter is a borrow in Rust's sense: the callee may use the value but not keep it **(real, stack allocation intro)**:

```ocaml
val uses_callback : f:(int Foo.Table.t @ local -> 'a) -> 'a
```

```ocaml
(* real, reference *)
# let f1 (x : int list @ local) = [1; 2; 3]
val f1 : int list @ local -> int list
# let f2 (x : int list @ local) = x
val f2 : int list @ local -> int list @ local
# let f3 (x : int list @ local) = (42 :: x)
                                         ^
Error: This value escapes its region
```

Locality is per variable, not per field: a local tuple's components are local unless a field carries the `@@ global` modality. Mutable fields "require their contents to be `global`" (an older local cell must not point at a younger local value).

### Borrowing a unique value: `borrow_` **[OxCaml, on main; ungated]**

`borrow_ x` temporarily uses a `unique` value as `aliased local`, after which `x` is unique again **(real, borrowing doc)**:

```ocaml
let foo () =
  let x @ unique = "hello" in
  local_aliased_use (borrow_ x);  (* temporarily alias x *)
  unique_use x                    (* x is still uniquely owned *)
```

```
Error: This value is used as "unique" here, but it is being borrowed.
```

It appears only as a `let` right-hand side, a function argument, or a `match` scrutinee. Capturing `x` in a closure is currently a permanent aliased use ("We plan to switch to the expected behavior in the near future"). On `main` it is not behind an extension flag; the Nov 2026 `5.4.0+ox9` release notes do not mention it, so whether the release has it is unverified.

### In-place update of immutable values: designed, not implemented **[OxCaml · Alpha]**

The ICFP 2024 paper's motivating feature is overwriting a unique cell in place (`Cons { overwrite x_xs with tl = acc }`). The syntax exists (`overwrite_ e with …`, extension `overwriting`, Alpha) and type-checks, but code generation is a stub. The compiler's own test **(real, `testsuite/tests/typing-unique/overwriting_map.ml`, flags `-extension-universe alpha`)**:

```ocaml
let rec map f xs =
  match xs with
  | hd :: tl as xs -> overwrite_ xs with f hd :: map f tl
  | [] -> []
```

```
Line 3, characters 22-57:
3 |   | hd :: tl as xs -> overwrite_ xs with f hd :: map f tl
                          ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^
Alert Translcore: Overwrite not implemented.
>> Fatal error: Location.todo_overwrite_not_implemented
```

`lambda/translcore.ml` at 2026-12-19 still calls `Location.todo_overwrite_not_implemented` for `Texp_overwrite`. So OxCaml today has **no** compiler-driven functional-but-in-place update; uniqueness is used for APIs (`free`, capsule keys).

## 6. Linearity, affinity, uniqueness in the types

Modes attach to a *use* of a value (a variable, a function argument or result), never to a type: "types are not modes, modes are not types, types do not have modes" ([modes intro](https://oxcaml.org/documentation/modes/intro/)). Each axis is a small lattice with a **legacy** default equal to plain OCaml, so old code type-checks unchanged. **Submoding** lets a value move to a weaker mode freely. The full axis table, kinds and stability is in [modes.md](modes.md); the memory-relevant axes:

| Axis | Past/future | Lattice (default in bold) | Memory meaning |
| --- | --- | --- | --- |
| Locality | future | **global** < local | local = may be on the stack; may not escape its region |
| Uniqueness | past | unique < **aliased** | unique = this is the only reference |
| Linearity (the docs also say "affinity") | future | **many** < once | once = may be used at most once (affine, not linear) |
| Contention | past | **uncontended** < shared, corrupted < contended | contended = another thread may write it |
| Portability | future | portable < shareable, corruptible < **nonportable** | portable = may be sent to another thread |
| Yielding | future | **unyielding** < yielding | yielding = may perform effects handled in its parent stack |

"Past" axes record what has happened to a value (has it been aliased? shared?); "future" axes restrict what may happen to it. **Affine** means "used at most once" and **linear** "exactly once" ([concepts.md](../../concepts.md#6-affine-and-linear-values)): OxCaml's `once` is affine; nothing in OxCaml forces a value to be used.

### Uniqueness and linearity

```ocaml
(* real, uniqueness intro *)
val free : t @ unique -> unit
let duplicate : t -> t * t @ aliased = fun t -> t, t
let delay_free : t @ unique -> (unit -> unit) @ once = fun t -> fun () -> free t
```

Real errors **(real, `testsuite/tests/typing-unique/unique.ml`)**:

```
let dup x = ((x, x) : @ unique)
Error: This value is used here, but it is also being used as unique at:

let dup (x @ once) = (x, x)
Error: This value is used here,
       but it is defined as once and is also being used at:
```

Rules worth knowing: uniqueness is branch-aware (`if c then free t else (store t; store t)` is fine, because "we can rely on the GC for deallocation"); field-aware (free `r.field1`, then match `r` and free `field2`); a `for` loop may not use an outer unique value uniquely ("This identifier cannot be used uniquely, because it was defined outside of the for-loop"); return modes default to `aliased` (so the compiler can share constant allocations), and become `unique` only through a signature or a unique use in the same module.

The compiler distinguishes two maturities of uniqueness: `maturity_of_unique_for_drf = Stable` and `maturity_of_unique_for_destruction = Alpha` (`parsing/language_extension.ml`). The intro page warns that pattern-matching a unique value whose field has the `aliased` modality and then freeing it is currently unsound without the `use t (fun t -> …)` local-borrow idiom, because "the compiler may perform the read of `field` after the `free`, causing a segfault"; the "unique barriers" that fix this are only enforced at Alpha.

### Mode crossing by kind

A type **crosses** an axis when its values can't be affected by that axis, so the mode is ignored. `int` crosses all of them; `string` (immutable, no functions) crosses contention, portability and linearity; functions cross uniqueness. Kinds state crossing for abstract types **(real, parallelism tutorial 1)**:

```ocaml
type float_and_int : immutable_data = float * int
let always_portable (a : float_and_int @ nonportable) : float_and_int @ portable =
  let a' @ portable = a in a'
```

### Modalities

A **modality** on a record or constructor field cuts off a mode's deepness: `{ g : 'a @@ global }` is heap-allocated even inside a local record; `{ a : 'a @@ aliased }` can hold aliased elements inside a unique list. `global` as a modality implies `aliased` (and `@@ global unique` is rejected, because it would make borrowing unsound).

### Inference and polymorphism

Within a file every mode is inferred; across files, the `.mli` is authoritative ("Inference does not cross file boundaries"; with no `.mli`, exported functions default to `global` arguments). **Mode polymorphism** (one function usable at several modes) is limited:

| Mechanism | What it gives | Status |
| --- | --- | --- |
| `[@local_opt]` on `external` primitives | Both `local` and `global` versions of a primitive, unchecked ("Nothing checks that the locality ascriptions are sound") | [OxCaml · Stable] |
| Mode variables in inference (`'a @ [< 'm] -> 'a @ [> 'm]`), no surface syntax | Real mode polymorphism | [OxCaml · Alpha] (`mode_polymorphism_alpha`) |
| `ppx_template` (`let%template[@mode m = (global, local)]`) | Generates one copy per mode, name-mangled | Library (Jane Street), see [metaprogramming.md](metaprogramming.md#templates-ppx_template) |

The ICFP 2024 paper counted "85 functions duplicated across different locality modes in our corporate codebase" (April 2024) for lack of mode polymorphism.

## 7. Closures

A closure is a block holding a code pointer and captured values. Its modes follow from what it captures **[OxCaml · Stable]**:

| Captures | Closure must be |
| --- | --- |
| A `local` value | `local` (stack-allocated, cannot escape) |
| A `unique` value it consumes | `once` |
| An `uncontended` mutable value | `nonportable` (cannot run on another thread) |
| A `yielding` value (e.g. an effect handler token) | `yielding` |
| Nothing mutable | can be `portable` / `stateless` |

```ocaml
(* real, stack allocation reference *)
val iter : 'a list -> f:('a -> unit) @ local -> unit        (* iter promises not to keep f *)
val iter : 'a list -> f:('a @ local -> unit) @ local -> unit (* and f must not keep elements *)
```

Currying interacts with locality: in `string @ local -> string -> string`, partial application yields a local closure, so the type is read as `string @ local -> (string -> string) @ local`; a partially applied `iter print_foo` cannot be a module-level definition when `f` comes first (pitfalls page).

Sending a closure to another thread requires `portable`; calling one twice requires `many`; storing one requires `global`. Serialising a closure is possible with `Marshal` and the `Closures` flag, but only to "processes that run exactly the same program, with exactly the same compiled code" ([runtime.md](runtime.md#marshalling-values-and-closures)).

## 8. Cyclic and shared data

The tracing GC collects cycles; nothing needs breaking by hand **[OCaml 5]**. OCaml supports cyclic immutable values directly with `let rec` on constructors (`let rec ones = 1 :: ones`), and OxCaml extends this "through unboxed fields" (5.4.0+ox9 notes). Parent pointers use `mutable` fields or `Lazy`. Weak references and ephemerons (`Weak`, `Ephemeron`) exist for caches; finalisers via `Gc.finalise`.

Sharing immutable data is free and unlimited: many references to one block, no counting. In OxCaml, immutable data **crosses contention and portability**, so the same immutable tree may be read by every domain without copying or locking ([§11](#11-concurrency)).

Local values cannot form long-lived cycles with heap values: heap (global) values may never point at local ones, and mutable fields only hold globals.

## 9. Resources that are not memory

No destructors, no RAII in the language **[OCaml 5]**. The idioms: `Fun.protect ~finally`, `In_channel.with_open_bin`, `Exn.protect` in Base, and GC finalisers (non-deterministic). OxCaml adds typed restrictions that help resource APIs:

| Tool | Gives | Status |
| --- | --- | --- |
| `local` parameter on a callback | The handle cannot escape the `with_` scope | [OxCaml · Stable] |
| `unique` on `close`/`free` | No use after close, at compile time (`val free : t @ unique -> unit`) | Stable for checking; [Alpha] for soundness of destructive patterns (§6) |
| `once` closure | A cleanup thunk cannot run twice | [OxCaml · Stable] |
| Type abstraction to stop mode crossing | A file descriptor that is really an `int` can still be kept local | [OxCaml · Stable] |

Nothing forces a resource to be closed (no linear types), and an exception that escapes a `with_` function still runs `finally`. `Fun.protect` raises `Finally_raised` if the cleanup raises.

## 10. Effects, continuations and async

OCaml 5 effect handlers run each handled computation on a **fiber**: a heap-allocated stack segment, initially small (the PLDI 2021 paper: "this area is initially 16 words") and grown by copying it to a region of double size; fibers are GC-scanned objects. Continuations are **one-shot**: resuming twice raises `Continuation_already_resumed`; never resuming leaks the fiber "and any resources" it holds **[OCaml 5]** (details in [effects.md](effects.md#one-shot-continuations)).

OxCaml-specific interactions:

| Concern | OxCaml rule | Status |
| --- | --- | --- |
| Local values across a `perform` | Each fiber has its own local stack (`stack_info.local_arenas`); a one-shot continuation captures it and restores it on resume | Runtime, [OxCaml] |
| A function that may perform an effect handled in its parent stack | Must be `yielding`; `local` values default to `yielding`, `global` ones to `unyielding` | [OxCaml · Stable] mode |
| Handler capability | `Effect.Safe.perform : Handler.t @ local -> 'a t -> 'a`; the token is `void` (zero bytes) and `local`, so it cannot escape the handler's extent | [OxCaml] stdlib (`#6281`, in 5.4.0+ox9) |
| Computation given to `Effect.Deep.Safe.try_with` | Must be `unyielding` with respect to outer handlers | [OxCaml] |
| Preemption | `Effect.Deep.Preemptible` handlers receive `Effect.Preemption` at allocation or poll points after a timer tick | [OxCaml], experimental per the ox9 notes |

Why one-shot matters for memory: Yarrow (arXiv 2607.15876, 2026, an Iris-verified model "inspired by the runtime of OCaml but refined for regions") shows that with one-shot handlers a region captured in a continuation is restored on resume, while "multi-shot continuations exit regions multiple times", making region allocation unsafe. OCaml's one-shot restriction is what keeps OxCaml's stack allocation compatible with effects.

## 11. Concurrency

**[OCaml 5]** A **domain** is a unit of parallelism mapped to an OS thread; all domains share one major heap; data races are memory-safe and "bounded in space and time" (DRF programs get sequential consistency). Nothing static stops a race.

**[OxCaml · Stable]** Two mode axes make races a type error **(real, parallelism tutorial 1)**:

| | `contended` | `portable` |
|--------|-------------|------------|
| Rule 1 | No parallel `uncontended` accesses | Only `portable` values may cross domains |
| Rule 2 | No accessing `contended` `mutable` state | A `portable` function only sees `portable` `contended` values |
| Rule 3 | Can treat `uncontended` as `contended` | Can treat `portable` as `nonportable` |
| Rule 4 | Everything in a `contended` value is `contended` | Everything in a `portable` value must be `portable` |

```ocaml
(* real, tutorial 1 *)
let beat_the_system par =
  let t = { price = 42.0; mood = Neutral } in
  let #((), ()) =
    Parallel.fork_join2 par
      (fun _par -> cheer_up t)
      (fun _par -> bum_out t)
  in
  ()
(* Error: This value is contended but expected to be uncontended. *)
```

Sharing mutable state uses atomics (`Atomic.t`; `[@atomic]` record fields [OCaml 5.4]) or **capsules** (library: `basement`'s `Capsule`, `portable`'s `Portable.Capsule`): data branded with a type `'k` and reachable only through a unique `'k Key.t`, a local `'k Password.t`, an uncontended `'k Access.t`, or a `'k Mutex.t` **(real, capsules page)**:

| Type | Represents | Provides | Safety axis |
|---|---|---|---|
| `'k Access.t` | Proof that `'k` is the current capsule | Access to data in `'k` | Contention |
| `'k Password.t` | Permission to enter capsule `'k` | `'k Access.t` | Locality |
| `'k Key.t` | The capsule `'k` itself | `'k Password.t` | Uniqueness |

Large immutable values are shared across domains with no copy: immutable types cross contention, so `fork_join2` tasks may read them freely. An `aliased` capsule key gives `shared` (read-only) access to mutable data in parallel; the tutorial's image blur went from 309 ms (1 domain, mutex) to 51 ms (8 domains, shared key).

Soundness: the POPL 2025 paper formalises the system (DRFCaml) and proves it sound with a semantic model "in the Iris program logic on top of the Rocq proof assistant". The modes reference documents a known hole in the implementation: first-class modules "do not account for portability and contention of extension constructors defined inside them. This leads to a soundness problem" (with a real counterexample).

## 12. Escape hatches

| Hatch | Effect |
| --- | --- |
| `Obj.magic`, `Obj.repr` | Arbitrary casts; can break every mode guarantee [OCaml 5] |
| `[@local_opt]` on `external` | Unchecked mode polymorphism for primitives [OxCaml] |
| `Marshal.from_*` | Returns `'a` unchecked [OCaml 5] |
| C stubs | `caml_alloc_local` allocates in the current region; `caml_region_begin/end` let C free a callback's stack allocations (ox9 notes); `[@@noalloc]` externals are trusted by `[@zero_alloc]` |
| `Bigarray`, bigstrings, custom blocks | Off-heap memory with finalisers |
| `Mode crossing` via abstract kinds | `type t : immutable_data` in an `.mli` is checked against the implementation; `Obj.magic` is not |
| `[@zero_alloc assume]` | Trusted, not analysed |
| `ppx_globalize` | Copies a local value to the heap ("check out `ppx_globalize`") |

Custom allocators: none in the language; arenas are hand-rolled over arrays or C memory.

## 13. What can still go wrong

| Failure | Possible? | Why |
| --- | --- | --- |
| Use-after-free of heap values | No (without `Obj`/C) | GC |
| Dangling `local` value | No | Region check |
| Use after `free` on a unique external resource | Ruled out by uniqueness, except the pattern-match/free reordering hole documented as needing Alpha barriers | §6 |
| Data race | Possible in unannotated code (bounded semantics); ruled out in mode-checked code except via the first-class-module exception hole | §11 |
| Leaks | Yes: live references, unresumed continuations, local values in a long-running region (an `exclave_` loop that never returns its frame) | — |
| GC pauses | Yes; every minor GC stops all domains | §3 |
| Local-stack growth | Locals are freed only at region end, so a loop allocating locally in one region grows the stack; loop bodies are regions to bound this | Reference |
| Fragmentation | Yes: the major heap is non-moving and compaction is manual | §3 |
| Stack overflow | Yes; fibers grow by copying | §10 |
| `Continuation_already_resumed` | Yes, at run time | §10 |
| Polymorphic compare / hash / marshal on mixed blocks | Raise at run time ("These operations raise an exception at runtime") | Unboxed types page |

## 14. Proofs and erasure

There is no prover in the language. Modes and layouts are erased after type checking (layouts determine code generation, then disappear). The guarantees are proved for **calculi**, not for the compiler:

| Claim | Proof |
| --- | --- |
| Locality, uniqueness, affinity sound (stack allocation, in-place reuse, borrowing) | ICFP 2024: "We prove soundness of our calculus against a usage-aware store semantics" (paper proof, with a graded-modal reading) |
| Contention + portability + capsules ⇒ data-race freedom | POPL 2025: machine-checked in Rocq/Iris; "Theorem 3.1 (No Crash Implies No Race)" plus semantic type soundness |
| Regions + one-shot / multi-shot handlers | Yarrow (2026), Rocq/Iris, a model language not OxCaml |
| Effect handlers' runtime | PLDI 2021 formalises the stack/C interaction; no mechanised proof found |

The Alpha `law_?` syntax (`law_? length_nonneg (xs : 'a list) : length xs >= 0`) records laws in `.cmx` files for an external tool (`ocamllaws extract`); the type checker currently answers "Laws are not supported yet." See [verification.md](verification.md#laws-in-oxcaml).

## 15. Other targets

| Target | Memory | Modes and layouts there |
| --- | --- | --- |
| Native (x86-64, ARM64) | OCaml 5 runtime + local stacks | Full |
| Bytecode | Same runtime | The externality docs say "The only 32-bit target currently supported by the OxCaml compiler is bytecode"; stack allocation is "not implemented on 32-bit platforms" (kinds syntax page) |
| JavaScript (`js_of_ocaml`, patched for OxCaml) | The JS engine's GC; ints are 32-bit, floats unboxed numbers, blocks are arrays | Modes are erased; `immediate64` types are allowed to be boxed; effects via CPS |
| WasmGC (`wasm_of_ocaml`, patched) | WasmGC heap (GC structs, `i31ref`) | Same; effects via JSPI, CPS, or Wasm stack switching |

The OxCaml stdlib marks `Effect.perform` with an alert: "Use [Effect.Safe.perform]. [Effect.perform] may not function correctly on Js_of_ocaml"; the `Handler.t` token "is also necessary to ensure that effect handlers are compiled correctly on the OxCaml branch of the Js_of_ocaml compiler" (OxCaml `stdlib/effect.mli`).

## 16. Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| Locals cut `ocamldep`'s heap allocation from 247 kB to 18 kB per iteration and GCs from 30 to 2 per 1k iterations, with no speedup alone (485 vs 490 µs); with unrelated heap work in the same process, ~9% faster (1131 vs 1038 µs) | ICFP 2024, Table 1 | Medium: one program, authors' measurement |
| "This branch has been successfully employed by hundreds of developers"; 2,648 of 187,765 `.mli` files used `local`/`global` (Feb 2024) | ICFP 2024 §7 | Adoption evidence, not speed |
| Uniqueness and affinity "unused outside of our development tests" (2024) | ICFP 2024 §7 | Superseded in part: capsules now rely on unique keys |
| OCaml 5 serial programs 3.5% slower than OCaml 4 on average (ParMinor), 61% less memory | ICFP 2020 | Pre-release multicore; OCaml 5 has changed since |
| Effect handlers: 1% mean overhead on code not using them; fiber create+switch 23 ns, perform 5 ns, resume 11 ns, return 7 ns | PLDI 2021 | Microbenchmarks on one machine |
| Parallel quicksort of 10,000 ints: 2.36 ms sequential → 0.78 ms on 8 domains; blur 287 ms → 51 ms | Parallelism tutorial 2 | Doc examples |
| A JIT emitting OxCaml via runtime metaprogramming reached "within 1.4x of C" (AVX2) and "did not allocate on the heap" | Jane Street blog, Nov 2026 | Preliminary, single project |

## 17. What it costs the programmer

Nothing, until a value must be stack-allocated, shared across domains, or uniquely owned. Then:

| Cost | Example |
| --- | --- |
| Interfaces must state modes | `val price : t @ contended -> float @@ portable`; `@@ portable` at the top of an `.mli` |
| Tail calls end regions | `Error: This local value escapes its region` / `Hint: This argument cannot be local, because this is a tail call`; fix with `[@nontail]` or a `let` |
| Libraries must be re-annotated | Upstream `List.iter` cannot take a local closure: `Error: The value count is local, so cannot be used inside a closure that might escape` |
| Partial applications become local | Reorder parameters so `~f` comes last |
| Unique code is purely functional in style | `val set : 'a array @ unique -> int -> 'a -> 'a array @ unique`, threaded through recursion; "exclusive mutable" is planned |
| No real mode polymorphism | Duplicate functions or `ppx_template` |
| Silent fallbacks | Without `stack_`, an allocation that escapes silently moves to the heap |
| `[@zero_alloc]` is optimisation-dependent | May pass at `-O3` and fail at `-O1` |
| Error messages | Short and localised, with hints (`because it is the quote of a computation`, `because it was defined outside of the for-loop`) |

## 18. Rosetta: six small tasks

### 1. In-place map

OxCaml cannot do a compiler-checked in-place `map` over an immutable list today: overwriting is Alpha and fails in code generation (§5). The working options are a mutable array updated in place **[OCaml 5]**, or a unique array threaded through calls **(sketch)**:

```ocaml
let double_in_place (a : int array) =
  for i = 0 to Array.length a - 1 do
    a.(i) <- 2 * a.(i)                 (* int: no write barrier, no allocation *)
  done

(* the designed form, Alpha, fails at Translcore today *)
let rec double (xs : int list @ unique) : int list @ unique =
  match xs with
  | [] -> []
  | x :: tl as cell -> overwrite_ cell with (2 * x) :: double tl
```

### 2. Call a closure twice

**(sketch)**

```ocaml
let apply_twice (f @ local) x = f (f x)          (* f : _ @ local many: may be called twice *)

let demo () =
  let prefix = String.make 3 '>' in              (* heap string *)
  apply_twice (fun s -> prefix ^ s) "x"          (* closure may be stack-allocated *)
```

Accepted: `f` is `many` by default. If the closure consumed a unique value it would be `once`, and `f (f x)` fails with *"This value is used here, but it is defined as once and is also being used at"* (real message, `unique.ml`).

### 3. Tree with parent pointers

**(sketch)**

```ocaml
type node = { label : string; mutable parent : node option; mutable children : node list }

let build () =
  let root = { label = "root"; parent = None; children = [] } in
  let leaf = { label = "leaf"; parent = Some root; children = [] } in
  root.children <- [ leaf ];          (* caml_modify write barrier *)
  root
(* freeing: drop the last reference; the tracing GC collects the cycle *)
```

A local tree with parent pointers is not possible: mutable fields must hold `global` values.

### 4. Open a file, use it, guarantee it is closed

**(sketch)**

```ocaml
let first_line path =
  let ic = open_in path in
  Fun.protect ~finally:(fun () -> close_in_noerr ic)
    (fun () -> input_line ic)          (* raises End_of_file: finally still runs *)

(* OxCaml: forbid escape of the handle with a local callback *)
val with_file : string -> f:(In_channel.t @ local -> 'a) -> 'a
```

`with_file` + `local` stops `f` storing the channel; nothing stops a caller from never calling `with_file`'s cleanup if they use `open_in` directly.

### 5. Share a large immutable value between two concurrent tasks

**(sketch, after tutorial 1's `average_par`)**

```ocaml
let both par (big : string iarray) =
  let #(a, b) =
    Parallel.fork_join2 par
      (fun _ -> Iarray.length big)                       (* immutable: crosses contention *)
      (fun _ -> Iarray.fold big ~init:0 ~f:(fun n s -> n + String.length s))
  in
  a + b
```

No copy, no lock, no annotation: `iarray` of `string` is immutable data. With `string array` instead, element reads in the tasks are rejected (*"This value is contended but expected to be uncontended"*).

### 6. Use after free / use after move

**(real, `typing-unique/borrow.ml` pattern and the borrowing doc)**

```ocaml
let foo () =
  let x = "hello" in
  let y = borrow_ x in
  unique_use x;            (* Error: x is being borrowed *)
  ()
```

```
Error: This value is used as "unique" here, but it is being borrowed.
```

For ordinary values there is no "move": `let alias = x` makes a second reference, both stay valid, and the GC frees later. For an API that takes `t @ unique`, a second use after `free t` is rejected at compile time.

## 19. Takeaways as options

| Option | Gain | Cost |
| --- | --- | --- |
| Modes on uses, not types | One `string` type usable local or global; old code unchanged | Mode polymorphism needed or functions are duplicated (85 duplicates at Jane Street, 2024) |
| Regions with `exclave_` | Stack allocation of results without copying | A second stack per fiber; tail-call rules; explicit region control |
| Past/future axes (uniqueness vs linearity) | Clean account of closures capturing unique values (`once`) | Two lattices where Rust has one ownership notion |
| Mode crossing via kinds | Ints and immutable data skip all checks | A kind system with with-bounds |
| Contention + portability + capsules | Static DRF with shared mutable state behind locks | Seven-element and diamond lattices, branded types, an annotated library ecosystem |
| `[@zero_alloc]` as a post-optimisation check | Proves the GC is never entered | Fragile across optimisation levels; indirect calls count as allocating |
| Uniqueness for in-place reuse | FBIP without RC | Not delivered in OxCaml after two years (Alpha, codegen stub); Ship and Koka/Lean do it differently |
| Keep a GC, avoid it selectively | Safe default; hot paths heap-free | Never "no GC": pauses remain possible whenever any code allocates |
| One-shot continuations | Regions and effects coexist; no stack copying | No backtracking handlers |

What "a GC language made to avoid its GC selectively" achieves: function-level, checked guarantees that a hot path allocates nothing on the heap (`[@zero_alloc]`), stack-allocated closures and temporaries, flat unboxed data, and race-free parallelism, all inside a language whose default stays garbage-collected. What it cannot do: free heap memory deterministically (no `free` for GC blocks), remove the runtime or its stop-the-world minor collections, give memory-layout guarantees across optimisation levels, or (today) reuse immutable cells in place.

## Corrections applied to other pages

Applied on 2026-12-20, except those aimed at `perspectives/`, which are handled in the perspective documents.

- [memory-concepts.md §10](../../memory-concepts.md#10-modes-on-a-gc-oxcaml) lists the axes as five plus "newer axes (yielding, forkable, visibility, statefulness)". The compiler also has a `staticity` axis (`static`/`dynamic`, Alpha, for compile-time layout polymorphism) and the kind-only `externality` axis. It also says data-race freedom requires `Multicore.spawn` with a portable function; the OxCaml docs show `Parallel.fork_join2` (library `parallel`); `Multicore.spawn` was not found in the docs read for this page (**unverified**, not contradicted).
- memory-concepts §10 is right that overwriting is not implemented; as of 2026-12-19 it now *type-checks* under `-extension overwriting` (Alpha) and fails in `Translcore`.
- memory-concepts §3 table: "OCaml 5 | Per-domain minor heaps (copying) + shared major heap (mostly concurrent mark-sweep)". Correct; it should add that minor collections are stop-the-world across domains (ICFP 2020 chose this design).
- [ship/memory.md §11](../ship/memory.md#ship-vs-oxcaml-vs-ocaml-5) table: "Uniqueness | OxCaml: `unique < aliased`; 'overwriting hasn't been implemented yet'". Still true; add that `borrow_` now exists. Its "Locality | global < local" row omits `exclave_`'s caller-region semantics vs Ship's `@ placed`. Its note "In OxCaml, `unique` is paired with `aliased` and `shared` lives on the uniqueness/contention side" (quoted from Ship): `shared` is on the contention axis only. Full comparison in [modes.md](modes.md#where-ship-differs-from-oxcaml).
- [ship/memory.md §19](../ship/memory.md#19-takeaways-as-options): "Modes over a GC (Ship, OxCaml) … zero annotations required" holds for OxCaml implementations but not interfaces: OxCaml requires modes in `.mli` files for cross-file use.

## Sources

All read 2026-12-17 to 2026-12-20.

- OxCaml documentation, source of oxcaml.org (`jane/doc/extensions/` in [oxcaml/oxcaml](https://github.com/oxcaml/oxcaml) at `87bed6c`, 2026-12-19): [modes intro](https://oxcaml.org/documentation/modes/intro/), reference, syntax; [stack allocation](https://oxcaml.org/documentation/stack-allocation/intro/) intro, reference, pitfalls; [uniqueness](https://oxcaml.org/documentation/uniqueness/intro/) intro, reference, pitfalls, borrowing; [unboxed types](https://oxcaml.org/documentation/unboxed-types/intro/) intro, or_null, block indices, C ABI; [kinds](https://oxcaml.org/documentation/kinds/intro/) intro, syntax, non-modal bounds; [parallelism tutorials 1–2](https://oxcaml.org/documentation/tutorials/intro-to-parallelism-part-1/), [capsules](https://oxcaml.org/documentation/parallelism/capsules/); [zero_alloc](https://oxcaml.org/documentation/miscellaneous-extensions/zero_alloc_check/); let-mutable, immutable arrays. Used for every OxCaml claim and real snippet.
- OxCaml source: `parsing/language_extension.ml` (maturity), `typing/typemode.ml` (axis names, gating), `lambda/translcore.ml` (overwrite stub), `runtime/caml/mlvalues.h` (header), `runtime/caml/fiber.h` (local arenas), `stdlib/effect.mli`, `stdlib/marshal.mli`, tests `typing-unique/{unique,borrow,overwriting_map}.ml`, `typing-modes/yielding.ml`.
- Lorenzen, White, Dolan, Eisenberg, Lindley, "Oxidizing OCaml with Modal Memory Management", ICFP 2024 ([PDF](https://homepages.inf.ed.ac.uk/slindley/papers/mode-inference.pdf)): soundness claim, §7 implementation status, Table 1.
- Georges et al., "Data Race Freedom à la Mode", POPL 2025 ([PDF](https://iris-project.org/pdfs/2025-popl-drfcaml.pdf)): Rocq/Iris proof, Theorem 3.1.
- Sivaramakrishnan et al., "Retrofitting Parallelism onto OCaml", ICFP 2020 ([arXiv](https://arxiv.org/abs/2004.11663)): GC design, pause and overhead numbers.
- Sivaramakrishnan et al., "Retrofitting Effect Handlers onto OCaml", PLDI 2021 ([arXiv](https://arxiv.org/abs/2104.00250)): fiber layout, costs.
- Dolan, Sivaramakrishnan, Madhavapeddy, "Bounding Data Races in Space and Time", PLDI 2018 ([PDF](https://kcsrk.info/papers/pldi18-memory.pdf)): local DRF, overhead.
- Mathiasen, Timany, Birkedal, "Yarrow: Reconciling Effect Handlers and Region-Based Memory Management" ([arXiv 2607.15876](https://arxiv.org/abs/2607.15876)): regions vs multi-shot.
- Madhavapeddy, ["Checking out the latest features in OxCaml 5.4.0+ox9"](https://anil.recoil.org/notes/oxcaml-ox9-improvements) (2026-11-06): release contents, `Handler.t`, C regions, tail-call leak fix.
- Jane Street blog, ["Writing a DSL for high performance parallel programming in OxCaml"](https://blog.janestreet.com/writing-a-dsl-for-high-performance-parallel-programming-in-oxcaml/) (2026-11-06): JIT numbers.
- OCaml manual, [effects](https://ocaml.org/manual/5.5/effects.html); OCaml [5.4.0](https://ocaml.org/releases/5.4.0) and [5.5.0](https://ocaml.org/releases/5.5.0) release notes.

Not verified: OCaml 5 compaction details (from memory); whether `borrow_` ships in 5.4.0+ox9; exact semantics of the `staticity` axis (undocumented); GC behaviour of local stacks (assumed scanned as roots, not read in source).
