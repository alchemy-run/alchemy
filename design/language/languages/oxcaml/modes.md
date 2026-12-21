# OxCaml: modes and kinds (reference)

Back to [overview](overview.md). This extra page exists because modes are the part of OxCaml with no counterpart elsewhere in this set except Ship, which borrowed them. A **mode** is a compile-time property of how a value is *used* (where it may go, how often, by which threads); a **modality** is a mode written on a record or constructor field that overrides the container's mode for that field; a **kind** is the type of a type, and in OxCaml it records a type's **layout** (machine representation) plus which mode axes the type **crosses** (ignores). Everything on this page is **OxCaml-only**; none of it is in upstream OCaml 5.5. Memory consequences are in [memory.md](memory.md); this page is the catalogue, the stability of each piece, and the precise comparison with [Ship](../ship/type-system.md#modes).

> Spelling note (2026-12-20): the prefix keywords `local_`, `global_`, `unique_` and `once_` are absent from the lexer on OxCaml's main branch, where modes are written with `@` annotations; it is not confirmed whether the current release still accepts the old spellings. Snippets on the OxCaml pages that use them come from the documentation as read; see [syntax](syntax.md) for the current forms.

## The axes

From the modes intro and syntax pages, and `typing/typemode.ml` (which lists every axis name the parser accepts). Least mode first; **legacy** (default) mode marked.

| Axis | Past / future | Modes (least → greatest) | Legacy | Restricts | Crossed by | Maturity |
| --- | --- | --- | --- | --- | --- | --- |
| Locality | future | `global` < `local` | `global` | Escaping a region | Types not allocated (immediates, unboxed) | Stable |
| Uniqueness | past | `unique` < `aliased` | `aliased` | Destructive use (free, overwrite) | Types with no overwritable memory, and functions | Stable (analysis); destructive uses Alpha |
| Linearity / affinity | future | `many` < `once` | `many` | Using a value twice | Types with no functions | Stable |
| Contention | past | `uncontended` < `shared`, `corrupted` < `contended` (diamond) | `uncontended` | Reading/writing mutable parts of shared data | Deeply immutable types | Stable |
| Portability | future | `portable` < `shareable`, `corruptible` < `nonportable` (diamond) | `nonportable` | Sending to another thread | Types with no functions | Stable |
| Forkable | future | `forkable` < `unforkable` | `forkable` (global) / `unforkable` (local) | Accessing shared values of the parent stack from a forked task | Types with no functions | Stable |
| Yielding | future | `unyielding` < `yielding` | `unyielding` (global) / `yielding` (local) | Performing effects handled in the parent stack | Types with no functions | Stable |
| Visibility | past | `read_write` < `read`, `write` < `immutable` (diamond) | `read_write` | Touching mutable fields at all (even atomically) | Deeply immutable types | Stable |
| Statefulness | future | `stateless` < `reading`, `writing` < `stateful` (diamond) | `stateful` | A closure reading/writing state it captured | Types with no functions | Stable |
| Staticity | past (monadic) | `static`, `dynamic` | `dynamic` | Compile-time evaluability for layout polymorphism | — | `static` needs `layout_poly_alpha` (Alpha); undocumented |
| Externality (kind-only) | — | `external_` < `external64` < `internal` | — | Whether the GC must scan values | non-pointer layouts | Stable; "we plan to make externality a mode" |

"Stable" means accepted by the default `-extension-universe` (see [overview](assessment.md#stability-classification)): `transl_mode_atoms` asserts `Mode Stable` for every axis name except `static`.

### Implications

Some modes imply others when unwritten **(real, syntax page)**:

| this | implies this |
|--------------|---------------|
| `global` | `forkable`, `unyielding` |
| `local` | `unforkable`, `yielding` |
| `stateless` | `portable` |
| `reading` | `shareable` |
| `writing` | `corruptible` |
| `stateful` | `nonportable` |
| `immutable` | `contended` |
| `read` | `shared` |
| `write` | `corrupted` |
| `read_write` | `uncontended` |

At **fixed sites** (types in signatures, externals, functor arguments) unwritten axes are pinned by implication or legacy default; at **flexible sites** (parameters, `let`, constraints) only written axes are constrained and the rest is inferred. So `val f : t @ local -> u` pins `yielding`, while `let f (x @ local) = …` leaves it open.

## Syntax

```ocaml
(* real, syntax page *)
a * b @ modes -> b @ modes                 (* arrow argument and result *)
let foo ~(x : int @ modes) = ..            (* parameter *)
let (foo @ modes) x y = ..                 (* the function itself *)
let foo x y @ modes = ..                   (* the body / result *)
(expression : ty @ modes)
type r = {x : string @@ modalities}        (* field modality *)
val foo : string @@ modalities             (* signature item modality *)
sig @@ portable  val foo : string  end     (* default modality for a signature *)
include S @@ portable
```

Modes live in their own namespace: `local` and `unique` remain usable as variable names. Keywords: `stack_` (force stack allocation), `exclave_` (end region, allocate in caller's), `borrow_` (temporary aliased local use of a unique value), `overwrite_ e with …` (Alpha, not compiled), `local_`/`global_` (older keyword spellings still recognised by editors).

## Modalities

A modality on a field is a function from the record's mode to the field's mode: for future axes it takes the minimum (the meet), for past axes the maximum (the join) **(real, modes reference)**:

```ocaml
type 'a t = { field : 'a @@ shareable }
let f : 'a t @ nonportable -> 'a @ shareable = fun t -> t.field
let h : 'a t @ portable -> 'a @ portable = fun t -> t.field

type 'a t = { field : 'a @@ write }
let f : 'a t @ read -> 'a @ immutable = fun t -> t.field
```

Mutable fields carry an implicit `@@ global many dynamic` (construction needs global, many contents; reads yield aliased values), and assignment always needs `global many`. `@@ global unique` is rejected because it "would make borrowing unsound".

## Kinds

A kind is `<layout> mod <bounds> with <types>` **(real, kinds intro)**:

```ocaml
type 'a list : immutable_data with 'a
type ('a : any) array : mutable_data with 'a
(* int : value mod global contended portable aliased many forkable unyielding
         immutable stateless non_float external_ *)
```

| Abbreviation | Meaning | Typical type |
| --- | --- | --- |
| `immediate` | `value non_pointer mod everything` | `int`, `bool` |
| `immutable_data` | `value non_float mod many contended portable forkable unyielding immutable stateless` | `string` |
| `sync_data` | like `immutable_data` minus `immutable`: "can be mutated only safely in parallel, similar to the `Sync` trait in Rust" | atomics |
| `mutable_data` | `value non_float mod many portable forkable unyielding stateless` | `int ref` |
| `value` | ordinary OCaml values | anything |
| `any` | unknown layout; values of it cannot be manipulated | signatures |

**With-bounds** (`with 'a`) make container kinds depend on element kinds, so `int list` crosses everything while `(int -> int) ref list` crosses nothing. Kinds are inferred within a declaration; abstract types default to `value`; past-axis bounds are "lower bounds on expectations", so `value mod contended` is *more* restrictive than `value mod shared`. User kind declarations (`kind_ k`) and abstract kinds exist (ox9 notes).

## Polymorphism over modes and kinds

| Mechanism | Status |
| --- | --- |
| `[@local_opt]` on `external` primitives | Stable, unchecked |
| `[@layout_poly]` on `%`-primitives (array get/set, identity) | Stable, specialised at each use |
| Mode variables in inference (`'a @ [< 'm] -> 'a @ [> 'm]`) | Alpha (`mode_polymorphism_alpha`), no surface syntax; the ox9 notes expect ergonomics "in early 2027" |
| `let poly_` layout-polymorphic functions, compiled by static evaluation ("slambda") | Alpha (`layout_poly_alpha`) |
| `ppx_template` (`[@mode m = (global, local)]`, `[@kind k = (value, float64)]`, `[@modality p = …]`, `[@alloc a = (heap, stack)]`) | Library: generates one copy per instance; "WE DO NOT GUARANTEE STABILITY OF THE MANGLING ALGORITHM" |

## Error messages (real)

```
Error: This value escapes its region                                       (locality)
Error: This local value escapes its region
  Hint: This argument cannot be local, because this is a tail call
Error: The value count is local, so cannot be used inside a closure that might escape
Error: This value is "aliased" but expected to be "unique".                (uniqueness)
  Hint: This identifier cannot be used uniquely,
  because it was defined outside of the for-loop.
Error: This value is used here,
       but it is defined as once and is also being used at:                (linearity)
Error: This value is contended but expected to be uncontended.             (contention)
Error: The value total is nonportable, so cannot be used inside a
function that is portable.                                                (portability)
Error: This value is "yielding" but is expected to be "unyielding".        (yielding)
Error: The expression is "dynamic" because it has branches.                (staticity)
Error: This value is used as "unique" here, but it is being borrowed.      (borrow_)
```

Sources: stack allocation reference, uniqueness pitfalls, `typing-unique/unique.ml`, parallelism tutorial 1, `typing-modes/{yielding,staticity}.ml`, borrowing page.

## Where Ship differs from OxCaml

Ship's book says its modes come from OxCaml ([ship type-system](../ship/type-system.md#modes)). Against OxCaml `main` (2026-12-19):

| Point | OxCaml | Ship (per [ship/memory.md](../ship/memory.md) and [ship/type-system.md](../ship/type-system.md)) |
| --- | --- | --- |
| Number of axes | 9 user axes + staticity (Alpha) + externality (kind) | 3: locality, linearity, uniqueness |
| Where sharing lives | Two axes: **portability** (future, on functions: may it run elsewhere?) and **contention** (past, on data: may another thread write it?), both diamonds with `shared`/`corrupted`, `shareable`/`corruptible` | One mode `@ shared` placed *below* `@ global` on the locality axis, meaning "deeply immutable, may cross domains" |
| Meaning of `shared` | A contention mode: *read-only access to mutable data* others may also only read | An immutable, cross-domain value |
| Shared mutable memory across domains | Allowed: atomics, `[@atomic]` fields, capsules with keys, passwords, accesses, mutexes | Not allowed at all |
| Mode crossing | Declared in kinds (`immutable_data`, `mod portable`, with-bounds), inferred for concrete types | `Std.Share` derived for immutable types; scalars cross for free |
| Uniqueness payoff | `free`-style APIs and capsule keys; in-place overwriting Alpha and **not compiled** | Drives in-place `Array.filter/map/reverse` today, silently falling back to copies |
| Fresh allocations | Inferred `aliased` unless a unique use appears in the module; return modes default to `aliased` | Fresh allocations start `@ unique` |
| Borrowing a unique value | Explicit `borrow_ x`; passing a unique value to an aliased parameter forfeits uniqueness | Passing a unique binding to an `@ local` parameter borrows implicitly |
| Returning stack values | Explicit `exclave_` ends the region; `stack_` forces placement | Inferred `@ placed` results, mechanism undocumented |
| Mode polymorphism | Alpha, inference only, no syntax; `ppx_template` duplicates code | `mode 'm` binders in surface syntax |
| Tail calls and regions | Tail calls end the region; `[@nontail]` needed | Not documented |
| GC-free guarantee | `[@zero_alloc]` attribute checked after optimisation; relaxed/strict/opt/assume | `forbid [Std.Effect.GC]` in the effect row |
| Allocation tests | Library `require_no_allocation` (dynamic) | `#expect.allocates(e, heap: n)` |
| Effects | `yielding` axis; `Handler.t @ local` token | No user continuations, so no axis |
| Purity | `statefulness` and `visibility` axes | None |
| Lattice order shown | Least = most capabilities on future axes (`global < local`) | Same orientation (`@ shared <: @ global <: @ local`) |

## Sources

- [OxCaml modes intro](https://oxcaml.org/documentation/modes/intro/), [reference](https://oxcaml.org/documentation/modes/reference/), [syntax](https://oxcaml.org/documentation/modes/syntax/); [kinds intro](https://oxcaml.org/documentation/kinds/intro/), [kinds syntax](https://oxcaml.org/documentation/kinds/syntax/), [non-modal bounds](https://oxcaml.org/documentation/kinds/non-modal/), kinds of types, kind declarations, implicit kinds; [templates](https://oxcaml.org/documentation/templates/intro/) intro and reference: axes, lattices, implications, abbreviations, templates. Read from `jane/doc/extensions/` at `87bed6c`.
- OxCaml source: `typing/typemode.ml` (axis names, gating of `static` and mode variables), `typing/jkind.ml` (layout maturity), `parsing/language_extension.ml`; tests `typing-modes/{yielding,staticity}.ml`, `typing-unique/unique.ml`.
- Madhavapeddy, ["OxCaml 5.4.0+ox9"](https://anil.recoil.org/notes/oxcaml-ox9-improvements): mode polymorphism and layout polymorphism status.
- Ship pages in this repo for the comparison.
