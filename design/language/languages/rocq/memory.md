# Rocq: memory model

Gallina has no memory model: values are mathematical terms, nothing is allocated, mutated or freed, and the logic cannot observe sharing. Memory appears only after a program leaves Rocq: extracted code runs on the host's **garbage collector** (OCaml's, normally), and CertiRocq-compiled code runs on a generational copying collector written in C whose specification is a hypothesis of the compiler's correctness theorem (a separate VST proof covers the collector). The short part of this page covers that. The long part is what makes Rocq unique in this set: it is the language in which memory models and ownership disciplines of *other* languages are defined and proved, in Iris (separation logic with points-to, invariants, ghost state and the later modality), RustBelt (Rust's lifetimes and borrows as a logic), VST (C) and CompCert (blocks, offsets and permissions). Back to [overview](overview.md); the compilation paths are on [runtime](runtime.md).

Version read: Rocq 9.3.1 and master (2026-12-19); Iris and λRust at their master branches (both state compatibility with Rocq 9.3.0); CertiRocq master; CompCert `common/Memtype.v` at the `AbsInt/CompCert` default branch. Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written here and not compiled.

| | Gallina (the language) | Extracted OCaml | CertiRocq output |
| --- | --- | --- | --- |
| Mechanism | None: terms have no location | OCaml's generational tracing GC | Generational copying GC in C (Cheney-style), OCaml object layout |
| Decided when | n/a | Run time | Run time |
| GC? RC? | n/a | Tracing GC; no RC | Tracing (copying) GC; no RC |
| Programmer annotations | None | None (but `Extract` mappings choose representations) | None |
| Can go wrong at run time | Nothing (no run time) | GC pauses, out of memory, stack overflow, leaks through retained closures, unsound `Extract`/`Obj.magic` | Out of memory (allowed by the theorem), GC bugs outside the proof's hypotheses |
| Ownership in the types | None | None | None |
| Ownership in a logic | Iris, RustBelt's lifetime logic, VST, CompCert's permissions | — | — |

---

## 1. The model in one example

A Gallina function is a term; in the prover it is evaluated by rewriting, and the prover's own OCaml heap holds the terms. After extraction the same function becomes an ordinary OCaml function whose allocations the OCaml GC reclaims. **(sketch; the extracted code is what extraction produces for this shape)**

```coq
Fixpoint double_all (l : list nat) : list nat :=
  match l with
  | nil => nil
  | cons x t => cons (x + x) (double_all t)        (* a new list: Gallina cannot mutate *)
  end.

Extract Inductive list => "list" [ "[]" "(::)" ].
Extract Inductive nat => int [ "0" "succ" ] "(fun fO fS n -> if n=0 then fO () else fS (n-1))".
Extraction double_all.
```

```ocaml
(* extracted *)
let rec double_all = function
| [] -> []                                         (* [] is an immediate, no allocation *)
| x :: t -> (x + x) :: (double_all t)              (* one cons cell per element, minor heap;
                                                      the old list is garbage once the caller drops it;
                                                      not tail recursive: deep lists use stack *)
```

Without the two `Extract Inductive` lines, `nat` stays unary (`S (S (S O))`), so the number 1,000,000 is a chain of a million heap cells; this is the most common memory surprise in extracted code.

## 2. Where values live

**In Gallina:** nowhere. The kernel represents terms as OCaml values (`kernel/constr.ml`) and shares them by hash-consing in places; this is the prover's memory, not the program's.

**In extracted OCaml:** OCaml's representation. A value is one word: a 63-bit integer tagged in the low bit, or a pointer to a heap block with a header word (size, GC colour, tag). Constructors without arguments are immediates; constructors with arguments are blocks; floats are boxed. Primitive `int63` extracts to OCaml `int` (unboxed); primitive floats to `float` (boxed except in float arrays); primitive arrays to a `Parray` module copied from the kernel.

**In CertiRocq output:** the same layout, by design. **(real, CertiRocq `runtime/gc_stack.h`, A. Appel, 2016)**

```
The current Certicoq code generator uses Ocaml object formats …

       31   10 9       8 7        0
      +-------+---------+----------+
      | size  |  color  | tag byte |
      +-------+---------+----------+
v --> |              value[0]      |
      |              value[1]      |
      |                   .        |
      |           value[size-1]    |
      +----------------------------+
```

Integers and pointers are told apart by the low bit, and the runtime's helpers for that are, in the runtime's own words, undefined behaviour in C that "should (in practice) compile correctly in CompCert". **(real, `runtime/gc_stack.c`)**

```c
/* The following 5 functions should (in practice) compile correctly in CompCert,
   but the CompCert correctness specification does not _require_ that
   they compile correctly:  their semantics is "undefined behavior" in
   CompCert C (and in C11), but in practice they will work in any compiler. */
int test_int_or_ptr (value x) /* returns 1 if int, 0 if aligned ptr */ {
    return (int)(((intnat)x)&1);
}
```

There is no stack allocation of user values, no regions, no value types, no layout control in Gallina; extraction targets decide all of it.

## 3. Who frees, and when

**Extracted OCaml:** OCaml's GC. A minor heap is collected by copying survivors to the major heap; the major heap is collected incrementally by mark-and-sweep with optional compaction; OCaml 5 has one minor heap per domain. Freeing is never explicit.

**CertiRocq:** a generational copying collector. Roots are found by scanning a shadow stack ("A version of GC that scans a stack in order to find the roots. It is useful when compiling direct-style programs"); each generation is a space twice the size of the previous; the nursery is sized for the L2 cache. **(real, `runtime/gc_stack.c`)**

```c
/* A "space" describes one generation of the generational collector. …
   Either start==NULL (meaning that this generation has not yet been created),
   or start <= next <= limit.  The words in start..next  are allocated
   and initialized, and the words from next..limit are available to allocate. */

#ifndef RATIO
#define RATIO 2   /* size of generation i+1 / size of generation i */
/*  Using RATIO=2 is faster than larger ratios, empirically */
#endif
/* Rationale for LOG_NURSERY_SIZE = 16: The size of generation 0 (the "nursery") should
   approximately match the size of the level-2 cache of the machine …  */
```

The compiler's end-to-end theorem treats the collector as a specified external call: every behaviour "terminates with exit code 0 after printing exactly `print_value p v` … or runs out of memory", assuming "the runtime (`runtime/gc_stack.c`, `runtime/certirocq_io.c`) meets `runtime_input_spec`". **(real, CertiRocq README)** A collector of this design was verified in VST (Wang, Cao, Mohan, Hobor, OOPSLA 2019), and a December 2026 paper verifies a multi-generation version with remembered sets for mutable references (Wang, Stark, Appel, arXiv 2609.13186); see §16 for what that second proof found.

**In the logics (how Rocq reasons about freeing in other languages):** freeing is the consumption of a resource. In Iris's `heap_lang`, `Free` takes the **points-to** assertion `l ↦ v` (ownership of location `l` holding `v`) and gives back nothing, so no later step can use `l`. **(real, `iris_heap_lang/primitive_laws.v`)**

```coq
Lemma wp_alloc s E v :
  {{{ True }}} Alloc (Val v) @ s; E {{{ l, RET LitV (LitLoc l); l ↦ v ∗ meta_token l ⊤ }}}.

Lemma wp_store s E l v' v :
  {{{ ▷ l ↦ v' }}} Store (Val $ LitV (LitLoc l)) (Val v) @ s; E {{{ RET LitV LitUnit; l ↦ v }}}.

Lemma wp_free s E l v :
  {{{ ▷ l ↦ v }}} Free (Val $ LitV (LitLoc l)) @ s; E {{{ RET LitV LitUnit; True }}}.
```

`∗` is the **separating conjunction** ("these two resources are disjoint"), `▷` the **later modality** ("one step from now"), `{{{ P }}} e {{{ RET v; Q }}}` a Hoare triple. CompCert's memory model expresses the same thing with permissions: after `free`, an address has no permission and `load` returns `None` (§14).

## 4. Static vs runtime: what is checked when

| Property | Gallina | Extracted OCaml | Program verified in Iris/VST/RustBelt |
| --- | --- | --- | --- |
| No use after free | Vacuous (nothing is freed) | By the GC | At proof time: the points-to was consumed |
| No data races | Vacuous | Not checked (OCaml 5 allows races on mutable data) | At proof time: λRust programs with data races get stuck; Iris invariants and fractional permissions |
| No leaks | Vacuous | GC; logical leaks possible | Iris is affine: dropping a resource is allowed, so leaks are not ruled out unless a linear variant is used |
| Bounds of arrays | Total functions (`PArray.get` returns a default out of bounds) | As extracted | Proved per access |
| Memory exhaustion | Vacuous | Run time (exception) | CertiRocq's theorem explicitly allows "runs out of memory" |
| Correct layout and GC interaction | n/a | Trusted OCaml runtime | CertiRocq: the GC spec is a hypothesis; VeriFFI for C clients |

## 5. Aliasing, sharing and mutation

Gallina values are immutable and sharing is invisible, so the logic never has to reason about aliasing. The one place where "immutable value, mutable implementation" appears is primitive arrays. **(real, manual "Primitive arrays")**

> "Rocq's primitive arrays are persistent data structures. Semantically, a set operation `t.[i <- a]` represents a new array that has the same values as `t`, except at position `i` where its value is `a`. The array `t` still exists, can still be used and its values were not modified. Operationally, the implementation … keeps one version of `t` as an OCaml native array and other versions as lists of modifications to `t`. Accesses to the native array version are constant time operations. However, accesses to versions where all the cells of the array are modified have O(n) access time."

The kernel's implementation mutates in place and reroots on access (Conchon and Filliâtre's persistent arrays). **(real, `kernel/parray.ml`)**

```ocaml
type 'a t = ('a kind) ref
and 'a kind =
  | Array of 'a UArray.t * 'a
  | Updated of int * 'a * 'a t

let set p n e =
  let a = reroot p in
  ...
    let v' = UArray.unsafe_get a i in
    UArray.unsafe_set a i e;                (* write in place *)
    let t = ref !p in                       (* the new version owns the real array *)
    p := Updated (i, v', t);                (* the old version becomes a diff *)
    t
```

This is the run-time counterpart of Lean's "functional but in place": Lean checks a reference count to decide whether to copy ([Lean memory §5](../lean4/memory.md#5-aliasing-sharing-and-mutation)); Rocq's persistent arrays never copy, but make old versions slower. One critical bug was a mutation leaking through this structure ("conversion would compare the mutated version of primitive arrays instead of undoing mutation where needed"). Whether the structure is safe under OCaml 5 parallel domains was not checked here (unverified).

In the logics, aliasing is controlled by ownership: `l ↦ v` is exclusive, so two of them for the same `l` are contradictory; **fractional** points-to `l ↦{#q} v` share read access; `l ↦□ v` is a persistent (freely duplicable, read-only) points-to. **(real, `iris_heap_lang/primitive_laws.v`)**

```coq
Lemma pointsto_agree l dq1 dq2 v1 v2 : l ↦{dq1} v1 -∗ l ↦{dq2} v2 -∗ ⌜v1 = v2⌝.
Lemma pointsto_ne l1 l2 dq2 v1 v2 : l1 ↦ v1 -∗ l2 ↦{dq2} v2 -∗ ⌜l1 ≠ l2⌝.   (* full ownership ⇒ no alias *)
Lemma pointsto_persist l dq v : l ↦{dq} v ==∗ l ↦□ v.                    (* give up writes forever *)
Global Instance pointsto_persistent l v : Persistent (l ↦□ v).
```

`-∗` is the **magic wand** (separating implication: "give me this resource and I give you that one").

## 6. Linearity, affinity, uniqueness in the types

None in Gallina: no linear, affine or unique types, no modes, no quantities ([type-system](type-system.md#13-ownership-and-linearity)). Substructural reasoning lives in the embedded logics:

| Logic | Discipline | Duplicable part |
| --- | --- | --- |
| Iris base logic | **Affine** separation logic (resources may be dropped, never duplicated) | Persistent propositions `□ P` (invariants, `l ↦□ v`, Hoare triples) |
| Iris with MoSeL for linear BIs | Linear variants are supported by the proof mode framework | — |
| RustBelt lifetime logic | Borrows `&{κ} P` and lifetime tokens `q.[κ]` (fractional) | Dead tokens `[†κ]`, persistent borrows |
| VST | Shares (`sh : share`, `writable_share sh`) on `field_at`, `data_at` | Read shares can be split |
| CompCert memory model | Permissions per byte: `Freeable > Writable > Readable > Nonempty` | — (not a logic of ownership; a semantic model) |

The relationship to types is the RustBelt method: a type is *interpreted* as a predicate in the logic, and the typing rules are proved sound as lemmas. Ownership is in the logic, and the language being verified can have it in its types (λRust) or not (`heap_lang`, C).

## 7. Closures

Gallina functions are values; extraction makes them OCaml closures (heap blocks with a code pointer and captured values), which can be copied, called any number of times, and stored. CertiRocq performs closure conversion in λANF and allocates environments on its heap.

In Iris, how often a closure may be called is a property of its *specification*, not of its type: a spec guarded by the persistence modality `□` can be used any number of times; a magic wand `-∗` is consumed by one use. The spin lock's `newlock` returns a wand that initializes the lock once. **(real, `iris_heap_lang/lib/spin_lock.v`)**

```coq
Local Lemma newlock_spec_delay_init :
  {{{ True }}} newlock #() {{{ lk γ, RET lk; ∀ R E, R ={E}=∗ is_lock γ lk R }}}.
```

`={E}=∗` is a wand combined with a **fancy update** (a step that may open invariants in mask `E` and update ghost state). This is the logic-level version of Rust's `FnOnce` versus `Fn`.

## 8. Cyclic and shared data

**Gallina inductive values are well-founded trees**, so they cannot be cyclic; sharing (DAGs) is invisible. **Coinductive values can be cyclic after extraction**: `CoFixpoint c := cons 0 c` extracts to an OCaml `lazy` value that refers to itself, collected by the GC like any cycle. Parent pointers, doubly linked lists and graphs are written as arenas of indices (§18) or as heap structures *in an embedded language*, where separation logic describes them. VST's examples include doubly linked lists and graph algorithms; the CertiGraph library (used for the GC proofs) gives graphs a "big star" over nodes.

## 9. Resources that are not memory

None in Gallina. In models: an ITrees effect for opening and closing files, interpreted by a handler; in Iris, any resource can be modelled as **ghost state** (logical state with no run-time representation, e.g. the `token γ` of the spin lock) whose rules are given by a **resource algebra** (a partial commutative monoid describing how pieces combine). Ensuring a file is closed in the *extracted* program is the OCaml driver's job (`Fun.protect` or similar), outside the proof.

## 10. Effects, continuations and async

ITrees continuations `k : X -> itree E R` are ordinary closures; a handler may call one zero, one or many times, which is safe because values are immutable, and the GC reclaims them ([effects](effects.md#4-interaction-trees)). There are no fibers or stack capture. In Iris, `fork` hands part of the current resources to the new thread: **(real, `iris_heap_lang/primitive_laws.v`)**

```coq
Lemma wp_fork s E e Φ :
  ▷ WP e @ s; ⊤ {{ _, True }} -∗ ▷ Φ (LitV LitUnit) -∗ WP Fork e @ s; E {{ Φ }}.
```

The forked thread's proof `WP e {{ _, True }}` must be built from resources the parent gives up (by the separating conjunction in the proof of the wand), which is how ownership transfer to a thread is expressed.

## 11. Concurrency

Gallina has none; extracted OCaml can use OCaml 5 domains, with no race freedom guarantee from Rocq. In Iris, sharing between threads uses **invariants** `inv N P` (a resource `P` that holds between every atomic step, owned by no thread, opened only around atomic operations), fractional permissions, and ghost state. The spin lock's invariant: **(real, `spin_lock.v`)**

```coq
Local Definition lock_inv (γ : gname) (l : loc) (R : iProp Σ) : iProp Σ :=
  ∃ b : bool, l ↦ #b ∗ if b then True else token γ ∗ R.

Local Definition is_lock (γ : gname) (lk : val) (R : iProp Σ) : iProp Σ :=
  ∃ l: loc, ⌜lk = #l⌝ ∧ inv N (lock_inv γ l R).

Local Lemma locked_exclusive (γ : gname) : locked γ -∗ locked γ -∗ False.
Proof. iIntros "H1 H2". by iCombine "H1 H2" gives %?. Qed.
```

Read: when the lock is free (`b = false`), the invariant holds the exclusive `token γ` and the protected resource `R`; acquiring moves both to the thread; the token's exclusivity (`locked_exclusive`) is what makes mutual exclusion a theorem. `heap_lang` is sequentially consistent; RustBelt Relaxed (POPL 2020) moved λRust to a C11-style relaxed model and found a real race in Rust's `Arc::get_mut` ("one ordering was `Relaxed` where `Acquire` was required").

## 12. Escape hatches

| Hatch | What it allows | Checked? |
| --- | --- | --- |
| `Extract Constant` / `Extract Inductive` | Arbitrary OCaml (mutable arrays, `Hashtbl`, IO) behind an axiom | No |
| `Obj.magic` inserted by extraction | Untyped casts where ML types fail | Justified on paper (Letouzey) |
| `Extract Foreign Constant`, `Extract Callback` | C functions via OCaml `external`, callbacks from C | No |
| CertiRocq C FFI | C functions on CertiRocq's heap | VeriFFI (POPL 2025) verifies them against Gallina specs using the GC's VST spec |
| Custom allocators, arenas | Not expressible in Gallina | — |

## 13. What can still go wrong

| Failure | Gallina | Extracted | CertiRocq | Verified embedded program |
| --- | --- | --- | --- | --- |
| Use after free, double free | Impossible | Impossible (GC) unless FFI | Impossible in generated code if the GC meets its spec | Ruled out by the proof |
| Leaks | n/a | Retained closures, unbounded lazy streams | Same | Not ruled out (affine logic) |
| Out of memory | n/a | Exception | Allowed by the theorem | Usually not modelled (CompCert's `alloc` "never fails: we are modeling an infinite memory") |
| Stack overflow | n/a | Non-tail recursion on long lists or unary `nat` | Shadow stack; not checked here | Not modelled |
| Pauses | n/a | GC pauses | GC pauses | n/a |
| Representation mismatch | n/a | `nat` mapped to `int` overflows ("theoretically possible to build nat values larger than max_int") | Primitives in C (`prim_*.c`) | n/a |

## 14. Proofs and erasure

This is where Rocq's view of memory lives. Four systems, each a different level of abstraction.

### Iris: separation logic as a library

Iris is a higher-order concurrent separation logic, built in Rocq on a model of step-indexed resources ("Iris from the ground up", JFP 2018), with an interactive proof mode (IPM, POPL 2017; MoSeL, ICFP 2018) whose tactics (`iIntros`, `iDestruct`, `iFrame`, `iMod`, `iInv`, `wp_load`…) manipulate named separation-logic hypotheses.

| Iris construct | Meaning | Programming analogue |
| --- | --- | --- |
| `l ↦ v`, `l ↦{#q} v`, `l ↦□ v` | Exclusive / fractional / persistent ownership of a heap cell | `Box`/`&mut`, shared `&`, frozen data |
| `P ∗ Q` | P and Q hold of disjoint resources | Two disjoint borrows |
| `P -∗ Q` | Consume P to get Q | A one-shot function on owned data |
| `□ P` | Duplicable (persistent) knowledge | `Copy`/`Clone` of a fact |
| `▷ P` | P holds one step later | Needed to break circularity in invariants and recursion (Löb induction) |
| `inv N P` | Shared invariant, opened around atomic steps | A lock-free shared structure's protocol |
| `|={E}=> P` | Fancy update: open invariants in `E`, change ghost state | Proof-only state transition |
| Ghost state (`own γ a`, `token γ`) | Logical resources from resource algebras (cameras) | Typestate, capabilities, erased at run time |
| `WP e {{ Φ }}` | Running `e` is safe and ends in a value satisfying `Φ` | The contract of `e` |

A complete small proof, with the proof mode doing the bookkeeping. **(real, `tests/heap_lang.v`)**

```coq
Definition heap_e : expr :=
  let: "x" := ref #1 in "x" <- !"x" + #1 ;; !"x".

Lemma heap_e_spec E : ⊢ WP heap_e @ E {{ v, ⌜v = #2⌝ }}.
Proof.
  iIntros "". rewrite /heap_e.
  wp_alloc l as "?". wp_pures. wp_bind (!_)%E. wp_load.
  wp_store. by wp_load.
Qed.
```

Why the later modality exists: Iris's invariants and higher-order ghost state can mention propositions that mention invariants, which is circular; guarding with `▷` makes the definitions well-founded by step-indexing, at the price that facts read from an invariant are available only "later" (after the next program step).

### RustBelt's lifetime logic in one page

RustBelt (Jung, Jourdan, Krebbers, Dreyer, POPL 2018) proves the soundness of λRust, a core of Rust, and of libraries using `unsafe` (`Cell`, `RefCell`, `Rc`, `Arc`, `Mutex`, `RwLock`, `mem::swap`, `thread::spawn`, `take_mut`…). Its key piece is a **lifetime logic** in Iris that turns Rust's lifetimes and borrows into resources. **(real, λRust `lifetime/lifetime_sig.v`, abridged)**

```coq
Parameter lft_tok : ∀ `{!lftGS Σ userE} (q : Qp) (κ : lft), iProp Σ.     (* q.[κ]: κ is alive *)
Parameter lft_dead : ∀ `{!lftGS Σ userE} (κ : lft), iProp Σ.             (* [†κ]: κ has ended *)
Parameter bor : ∀ `{!invGS Σ, !lftGS Σ userE} (κ : lft) (P : iProp Σ), iProp Σ.  (* &{κ} P *)

Parameter lft_tok_dead : ∀ q κ, q.[κ] -∗ [† κ] -∗ False.
Parameter bor_create : ∀ E κ P,
  ↑lftN ⊆ E → lft_ctx -∗ ▷ P ={E}=∗ &{κ} P ∗ ([†κ] ={E}=∗ ▷ P).
Parameter bor_sep : ∀ E κ P Q,
  ↑lftN ⊆ E → lft_ctx -∗ &{κ} (P ∗ Q) ={E}=∗ &{κ} P ∗ &{κ} Q.
```

```coq
Lemma bor_acc E q κ P :
  ↑lftN ⊆ E →
  lft_ctx -∗ &{κ}P -∗ q.[κ] ={E}=∗ ▷ P ∗ (▷ P ={E}=∗ &{κ}P ∗ q.[κ]).
```

Read as Rust: `bor_create` is "borrowing": put `P` (say, ownership of a `Vec`) into a **full borrow** `&{κ} P` for lifetime `κ`, and receive an **inheritance** `[†κ] ={E}=∗ ▷ P` that gives `P` back once `κ` is dead (when the borrow expires, the owner gets the value back). `bor_acc` is "using the borrow": with a token proving `κ` is still alive, get `P` temporarily and close it again to recover the token. A mutable reference type is then *defined* as a borrow of the pointee's ownership. **(real, λRust `typing/uniq_bor.v`, abridged)**

```coq
Program Definition uniq_bor (κ:lft) (ty:type) :=
  {| ty_size := 1;
     ty_own tid vl :=
       match vl return _ with
       | [ #(LitLoc l) ] => &{κ} (l ↦∗: ty.(ty_own) tid)     (* &'κ mut T owns a borrow of l's contents *)
       | _ => False
       end;
     ...
  |}%I.
```

Every typing rule of λRust is then a lemma about these predicates; an `unsafe` library is sound if its functions satisfy the predicates of their Rust types. The logic, not the type system, is where the proof happens.

### VST: separation logic for C

VST's Verifiable C logic is proved sound against CompCert's Clight semantics; Floyd provides automation. Specifications list pure facts (`PROP`), local variables (`LOCAL`/`PARAMS`) and spatial resources (`SEP`), with **shares** for fractional ownership. **(real, VST `progs/verif_reverse.v`)**

```coq
Definition reverse_spec :=
 DECLARE _reverse
  WITH sh : share, contents : list val, p: val
  PRE  [ tptr t_struct_list ]
     PROP (writable_share sh)
     PARAMS (p)
     SEP (lseg LS sh contents p nullval)
  POST [ (tptr t_struct_list) ]
    EX p:val,
     PROP () RETURN (p)
     SEP (lseg LS sh (rev contents) p nullval).
```

The C source is parsed by CompCert's `clightgen` into a Rocq AST (`VST.progs.reverse`), so the program proved is the program CompCert compiles.

### CompCert's memory model: blocks, offsets, permissions

CompCert's semantics represents memory as a collection of **blocks** (one per allocation), addressed by `(block, offset)` pairs, with a **permission** per byte and two permission levels (current and maximal). **(real, CompCert `common/Memtype.v`)**

```coq
(** Memory states are accessed by addresses [b, ofs]: pairs of a block
  identifier [b] and a byte offset [ofs] within that block.
  Each address is associated to permissions, also known as access rights. …
- Empty: not yet allocated or previously freed; no operation permitted. *)

Inductive permission: Type :=
  | Freeable: permission
  | Writable: permission
  | Readable: permission
  | Nonempty: permission.

(** [alloc m lo hi] allocates a fresh block of size [hi - lo] bytes. …
  Note that [alloc] never fails: we are modeling an infinite memory. *)
Parameter alloc: forall (m: mem) (lo hi: Z), mem * block.

(** [free m b lo hi] frees … Returns the updated memory
  state, or [None] if the freed addresses are not freeable. *)
Parameter free: forall (m: mem) (b: block) (lo hi: Z), option mem.

Parameter load: forall (chunk: memory_chunk) (m: mem) (b: block) (ofs: Z), option val.
```

Because blocks are never reused and pointer arithmetic stays inside a block, use-after-free and out-of-bounds accesses are *stuck* (undefined behaviour) in the semantics, and the compiler's correctness theorem only covers programs without undefined behaviour. CompCert 3.18 (August 2026) "improves the formal modeling of alignment constraints and the `free()` function".

### Erasure

Everything in these logics is erased: proofs are in `Prop`, ghost state has no run-time representation, and the verified program (`heap_lang`, λRust, Clight) is a separate object. The *Gallina* program itself is erased by extraction ([runtime](runtime.md#2-extraction-what-is-erased-and-what-is-trusted)).

## 15. Other targets

| Target | Memory management |
| --- | --- |
| Haskell extraction | GHC's GC; laziness can retain large thunks |
| Scheme extraction | The Scheme implementation's GC |
| CertiRocq Wasm back end | Not examined here (unverified whether it reuses the C runtime's collector or Wasm GC) |
| jsCoq / jsRocq | The prover compiled to JS; the browser's GC |
| JS via `js_of_ocaml` on extracted OCaml | The JS engine's GC (outside Rocq) |

## 16. Performance evidence

| Claim | Source | How far to trust |
| --- | --- | --- |
| "Using RATIO=2 is faster than larger ratios, empirically"; nursery sized for the L2 cache, citing Gonçalves and Appel | CertiRocq `runtime/gc_stack.c` comments | Authors' notes, no numbers given |
| Persistent arrays: constant time on the current version, O(n) on fully diverged versions | Manual | Structural |
| Unary `nat` costs one heap block per unit | Structural | Certain |
| No published benchmarks comparing CertiRocq's GC with OCaml's were found | — | Unverified |

Evidence about verified runtimes rather than speed: the 2019 VST proof of the CertiCoq collector "was verified correct in Rocq w.r.t. its specification", but when client programs were verified against it (Korkut et al., 2025) "they found that this specification was too weak to prove the clients correct. When we strengthened the specification, we found that the C program (the GC) did not satisfy the correct specification. At least one of the bugs was a corner case unlikely to have been uncovered in testing." (Wang, Stark, Appel, arXiv 2609.13186, December 2026; the authors used OpenAI Codex to continue the proof development after the manual part.) A verified runtime is only as good as the specification its clients need.

## 17. What it costs the programmer

**For Gallina programs:** nothing to annotate, and nothing to control. The costs appear at extraction: choosing `Extract Inductive` mappings (each one an unchecked claim), avoiding unary numbers, and accepting the host GC.

**For verified memory-manipulating programs:** the cost is proof effort, not annotations in the program. The spin lock above (four tiny functions) takes about 100 lines of definitions and proofs in Iris. VST proofs of list reversal take a few hundred lines with a heavily annotated tutorial. The logic is expressive enough for RustBelt, but every step needs the proof mode and an expert. Proof-mode errors name hypotheses and masks; a typical failure is trying to open an invariant whose namespace is not in the current mask, or forgetting a `▷` (a fact only available later).

| Pattern | In Gallina | In an embedded logic |
| --- | --- | --- |
| In-place update | Only through persistent arrays (semantically copies) | Natural (`wp_store`) |
| Shared mutable state | Not expressible | Invariants, ghost state |
| Cyclic structures | Not expressible (except coinductive values) | Lists segments, graphs (CertiGraph) |
| Deterministic resource release | Not expressible | Modelled with tokens and protocols |

## 18. Rosetta: six small tasks

### 1. In-place map

Gallina cannot update in place; `map` builds a new list. Primitive arrays give the closest thing: each `set` writes in place and turns the old version into a diff, so a loop that never looks back runs in place. **(sketch)**

```coq
From Corelib Require Import PrimInt63 PArray.
Open Scope uint63_scope.

Fixpoint double_from (fuel : nat) (a : array int) (i : int) : array int :=
  match fuel with
  | O => a
  | S f => if i <? PArray.length a then double_from f (a.[i <- a.[i] + a.[i]]) (i + 1) else a
  end.
(* each set mutates the underlying OCaml array; the previous version becomes an Updated diff,
   collected by the GC once unreachable. Termination needs fuel (or a proof on i). *)
```

In an embedded language the in-place loop is ordinary and the spec says the array was updated. **(sketch, heap_lang-style)**

```coq
{{{ a ↦∗ vs }}} map_inplace double a #(length vs) {{{ RET #(); a ↦∗ (map double vs) }}}
```

### 2. Call a closure twice

Accepted; closures are values. **(sketch)**

```coq
Definition apply_twice {A} (f : A -> A) (x : A) : A := f (f x).
Definition big := List.seq 0 1000.
Definition f := fun n => n + List.length big.        (* captures big *)
Compute apply_twice f 0.                              (* = 2000 *)
```

After extraction `f` is an OCaml closure holding `big`; both calls share it; the GC frees `big` when `f` is unreachable. In Iris the question becomes the spec's modality: calling twice needs `□ (∀ x, {{{ P x }}} f x {{{ y, RET y; Q y }}})`, not a one-shot wand.

### 3. Tree with parent pointers

Rejected as a Gallina value (inductives are well-founded trees with no back edges); the usual answer is an arena. **(sketch)**

```coq
Record node := { label : string; parent : option nat; kids : list nat }.
Definition tree : list node :=
  [ {| label := "root"; parent := None;   kids := [1; 2] |};
    {| label := "a";    parent := Some 0; kids := [] |};
    {| label := "b";    parent := Some 0; kids := [] |} ].
(* freeing: drop the list; the GC reclaims everything *)
```

In `heap_lang` or C under VST, real parent pointers are allocated with `ref`/`malloc`, described by a recursive separation-logic predicate (each node owns its children and holds a *non-owning* pointer to its parent), and freed by a recursive function whose spec consumes the whole predicate.

### 4. Open a file, use it, guarantee it is closed

No files in Gallina. The program is an `itree` over an effect signature, and "closed on every path" is a theorem about the tree under a handler that tracks open handles; the extracted program's actual guarantee depends on the OCaml driver. **(sketch)**

```coq
Variant fileE : Type -> Type :=
| Open  : string -> fileE nat           (* handle *)
| Read  : nat -> fileE (option string)
| Close : nat -> fileE unit.

Definition first_line (path : string) : itree fileE (option string) :=
  h <- trigger (Open path) ;;
  r <- trigger (Read h) ;;               (* "failure" is a None result, not an exception *)
  trigger (Close h) ;;
  Ret r.
(* Lemma: interp (track_handles) (first_line p) ≈ … with no open handles at Ret  — provable;
   the OCaml driver must implement Close with Fun.protect for the real file. *)
```

### 5. Share a large immutable value between two concurrent tasks

No tasks in Gallina. In extracted OCaml 5, an immutable value can be read by two domains without copying (OCaml's GC handles shared immutable data). In Iris, read-only sharing across `fork` is a fractional or persistent points-to. **(sketch)**

```coq
(* split ownership of a large array: each thread gets half the permission *)
{{{ a ↦∗{#1/2} vs ∗ a ↦∗{#1/2} vs }}}
  Fork (sum a) ;; length a
{{{ RET #(length vs); a ↦∗{#1/2} vs }}}
(* or make it persistent: a ↦∗□ vs is duplicable and read-only forever *)
```

### 6. Use after free / use after move

Gallina: inexpressible; there is no free, and giving a value away never invalidates it. In `heap_lang` the program runs (or gets stuck), but no proof can be completed: after `wp_free` consumes `l ↦ v`, `wp_load` has no points-to to use. **(sketch)**

```coq
Lemma uaf_spec : ⊢ WP (let: "x" := ref #1 in Free "x" ;; !"x") {{ _, True }}.
Proof.
  wp_alloc l as "Hl". wp_pures.
  wp_free.                       (* consumes "Hl" *)
  wp_pures. wp_load.             (* fails: no hypothesis of the form l ↦ _ — the proof is stuck *)
Abort.
```

In CompCert's semantics the same C program has undefined behaviour (`load` on a freed block returns `None`), so the compiler's theorem says nothing about it. Use-after-move in λRust is a type error in λRust's own type system, and RustBelt's theorem says well-typed λRust programs never reach such a state.

## 19. Takeaways as options

| Option | What it gives | Cost |
| --- | --- | --- |
| A pure core with no memory model, extracted to a GC'd host | The logic never reasons about memory; simplest proofs | No control of memory; GC required; extraction mappings unchecked |
| Verified compilation with the GC as a specified hypothesis (CertiRocq) | A precise trusted base ("runs out of memory" allowed, GC spec assumed) | The GC spec must be strong enough for clients; one was not |
| Persistent arrays with rerooting | Pure semantics, O(1) access on the newest version, no uniqueness analysis | O(n) on old versions; hidden mutation in the kernel (one critical bug) |
| Ownership as a separation logic library (Iris) | Exclusive, fractional and persistent ownership, invariants, ghost state, for any embedded language, concurrency included | Expert proof effort; affine (leaks not excluded); ownership is beside the types, not in them |
| Types interpreted as logical predicates (RustBelt method) | Prove a type system and its `unsafe` libraries sound once | A large one-time proof per language; found a real `Arc` bug |
| A block/offset/permission memory model (CompCert) | A semantics where use-after-free and out-of-bounds are stuck, suitable for compiler proofs | Infinite memory assumed; no account of exhaustion |
| Ghost state erased at run time | Typestate and capabilities in proofs at zero run-time cost | Only exists in proofs, not in a language's types |

## Corrections applied to other pages

Applied on 2026-12-20, except those aimed at `perspectives/`, which are handled in the perspective documents.

- [memory-concepts.md](../../memory-concepts.md) §12.10 summarizes RustBelt as "Proves Rust's type system sound, including unsafe libraries (`Rc`, `RefCell`, `Arc`, `Mutex`)". More precisely: RustBelt proves the soundness of **λRust**, a core calculus modelling a fragment of Rust, under a **sequentially consistent** memory model in the original POPL 2018 work; *RustBelt Meets Relaxed Memory* (POPL 2020) moved to relaxed memory and, while proving `Arc`, found a real data race in `Arc::get_mut` (a `Relaxed` load that had to be `Acquire`), since fixed in Rust.
- [concepts.md](../../concepts.md) §5 says impredicative `Prop` is safe "because proofs are irrelevant, meaning any two proofs of the same `Prop` are considered equal". Rocq's `Prop` is impredicative but **not** definitionally proof-irrelevant (only `SProp` is; proof irrelevance is an optional axiom), and it is consistent. What makes impredicative `Prop` safe in both Rocq and Lean is the **elimination restriction** (a proof of a non-singleton `Prop` cannot be matched on to build data); definitional proof irrelevance is an extra property Lean adds.

## Sources

- Rocq manual sources (master 2026-12-19): `language/core/primitive.rst` (persistent arrays, primitive types), `addendum/extraction.rst` (mappings, `Obj.magic`, caveats), `language/core/coinductive.rst`
- Rocq source: `kernel/parray.ml` (persistent array implementation), `plugins/extraction/ocaml.ml` (lazy for coinductives), `dev/doc/critical-bugs.md` (persistent array mutation bug)
- CertiRocq (https://github.com/CertiRocq/certirocq): `README.md` (CompileIO theorem and trusted base), `runtime/gc_stack.c`, `runtime/gc_stack.h` (object layout and GC design), `theories/Codegen/Harness_input.v` (`runtime_input_spec`)
- Iris (https://gitlab.mpi-sws.org/iris/iris): `iris_heap_lang/primitive_laws.v` (alloc, store, free, fork, points-to lemmas), `iris_heap_lang/lib/spin_lock.v` (read in full), `tests/heap_lang.v`, `docs/proof_mode.md` (skimmed); Jung et al., *Iris from the ground up*, JFP 2018; Krebbers, Timany, Birkedal, POPL 2017; Krebbers et al., *MoSeL*, ICFP 2018 (cited for concepts, not re-read)
- λRust (https://gitlab.mpi-sws.org/iris/lambda-rust): `README.md`, `lifetime/lifetime_sig.v`, `lifetime/lifetime.v` (`bor_acc`), `typing/uniq_bor.v`; Jung, Jourdan, Krebbers, Dreyer, *RustBelt*, POPL 2018 (cited); Dang, Jourdan, Kaiser, Dreyer, *RustBelt Meets Relaxed Memory*, POPL 2020, https://plv.mpi-sws.org/rustbelt/rbrlx/paper.pdf and Ralf Jung's post https://www.ralfj.de/blog/2018/07/13/arc-synchronization.html (via search summary)
- VST (https://github.com/PrincetonUniversity/VST): `progs/verif_reverse.v`
- CompCert (https://github.com/AbsInt/CompCert): `common/Memtype.v`; https://compcert.org/ (3.18 release note)
- Wang, Cao, Mohan, Hobor, *Certifying Graph-Manipulating C Programs via Localizations within Data Structures*, OOPSLA 2019 (via search summary); Wang, Stark, Appel, *Verification of a Generational Garbage Collector*, arXiv 2609.13186 (introduction read via fetch; sections 5–8 not read); Korkut et al., *A Verified Foreign Function Interface between Coq and C*, POPL 2025 (via search summary)
- [Lean 4 memory](../lean4/memory.md) for comparison
