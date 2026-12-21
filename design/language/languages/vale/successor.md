# Valen: Vale's successor

Back to [overview](overview.md).

On 17 September 2026 Evan Ovadia announced **Valen** ("Valence", compiler `valenc`), "a language with true Rust interop" that keeps Vale's syntax, generics, interfaces and linear types but replaces its memory model: "It uses group borrowing (purely compile-time memory safety) instead of generational references + region borrowing", and "It's a systems programming language ... though it wouldn't be as safe (because it'll have unsafe like Rust)." The name in our primer is correct. Valen's compiler frontend is a Rust port of Vale's Scala frontend (about 129,000 lines of Rust in `src/`), it reuses a trimmed copy of Vale's C++ LLVM backend, and it drives a **patched rustc** (about 100 lines of patches, "definitely not upstreamable") so that Valen and Rust monomorphize each other's generics. As of 18 October 2026 (last commit) the README says "still a prototype and barely past the proof-of-concept stage"; a v0.1 is promised for "February". This page records what is public; every Valen snippet comes from the author's posts or the `valen-lang/Valen` repository.

## Status, quoted

From the Golden Spike post (17 September 2026), side note 7. **(real)**

> - Valen has linear types, but we can't yet declare that an existing Rust type is linear.
> - Valen has group borrowing (except for closures), and it borrow checks across the boundary.
> - Structs work across the boundary, even Valen structs that implement Rust traits. But they must be zero-sized (filled structs work in my separate prototype, not yet in Valen).
> - Generational references are temporarily disabled, hopefully coming back soon.

From the group-borrowing post (11 October 2026): "auto-deref, directly indexing a struct (`my_vec[0]`), and inferring types from groups (`entity in world.entities[]`) are coming in November. Aside from those syntactic adjustments, the borrow checker works for everything we talk about." Today one must write `my_vec.data[0]` and give every parameter a type.

| Feature | Vale | Valen (author's comparison, side note 12, plus repo) | Status in Valen |
| --- | --- | --- | --- |
| Memory safety | Generational references + region borrowing | Group borrowing | Implemented (no closures) |
| Generational references | "probabilistic" | "normal generational references" (non-random) | Planned; "temporarily disabled" |
| Reference counting | Immutables only | `Rc` holding mutable data "without RefCell or Cell" | Design only |
| Linear types / Higher RAII | Yes | Yes | Implemented, Valen types only |
| Rust interop | No (a 2024 C prototype only) | Calls generic Rust directly; Valen structs implement Rust traits | Prototype; patched rustc required |
| `comptime` | No | Zig-style, planned | Design only |
| Perfect replayability, Fearless FFI | Prototyped | Dropped: "Valen won't have" them | Not planned |
| `unsafe` | No `unsafe` blocks (only whole-program override) | Yes, "like Rust" | |

## Group borrowing in one paragraph

**Group borrowing** is a compile-time memory-safety check designed by Nick Smith for Mojo, which Mojo did not adopt ("despite my best efforts I couldn't convince the higher-ups"). Instead of Rust's rule "shared xor mutable" (many readers or one writer), it enforces only "no use-after-free": any number of references may read and write one object, and what the compiler tracks is *which memory a mutation could destroy*. A mutation through a reference never invalidates other references *to* that object (the object cannot be destroyed by its contents changing); it invalidates references *into* the parts that could have been freed or moved: elements of a collection, the payload of an enum, anything behind an owning pointer. Those parts are **child groups**.

**(real, group-borrowing, 2025, Mojo-like syntax)**

```mojo
fn attack[mut r: group Entity](
    ref[r] a: Entity,
    ref[r] d: Entity):
  ref hp_ref = d.hp                              # Group r
  ref rings_list_ref = d.rings                   # Group r
  ref ring_ref = d.rings[rand() % len(d.rings)]  # Group r.rings.items[*]
  ref armor_ref = d.armor[]                      # Group r.armor[]
  match ref d.hand:
    case Shield as ref s:                        # Group r.hand.Shield
      ...
      d.damage(10)  # Invalidates refs to r's child groups
      print(hp_ref)               # Okay
      print(len(rings_list_ref))  # Okay
      print(ring_ref.power)       # Error, used invalidated group
      print(s.durability)         # Error, used invalidated group
      print(armor_ref)            # Error, used invalidated group
```

The rule in the author's words: "When you might have used a reference to mutate an object, don't invalidate any other references to the object's group, but do invalidate any references to its 'child groups'." And "if an object (even indirectly) owns something that could be independently destroyed, it must be in a child group."

Nick Smith's original model also requires that "all items in a group must be mutually isolated ... an `Entity` cannot contain a reference to another `Entity`", so a function holding references into a group cannot use them to delete an item of the same group.

## Valen's version: paths

Valen renames groups toward **paths**: a reference's type records the path of what it points at, and a function's signature lists the paths it mutates. The author's five-rule summary: **(real, valen-group-borrowing, 2026)**

> - Every object is described by a path, according to single ownership.
> - Every reference remembers the path of the object it's pointing to.
> - When we destroy an object, everything pointing at its path is no longer usable.
> - A function signature describes the paths it modifies.
> - When we call a function, everything pointing inside its modified paths are no longer usable.

Paths start at a local, a parameter or a group parameter, and continue with `.field`, `[]` (elements of a collection) or `.Variant` (an enum case). `&world.entities[0]` has the type `&Entity in world.entities[]`.

### One kind of reference; mutability lives on the function

**(real, valen-group-borrowing)**

```valen
func push<T>(self &Vec<T> mut) { ... }
// is sugar for
func push<T>(self &Vec<T>) mut(self) { ... }
```

"In Valen, the mutability of something isn't part of its type, the surrounding function determines it." The call `vec.push(x)` is known to mutate `vec`, so references pointing *inside* `vec` are invalidated and `&vec` itself is not.

### Mutable-in-immutable parameters

**(real, valen-group-borrowing)**

```valen
struct World {
  entities Vec<Entity>;
}
func step(world &World, entity in world.entities[] mut) {
  entity.advance();
  let collision = world.get_collision_for_entity(entity);
  entity.resolve(collision);
}
```

`entity` points at one element of `world.entities` and may be written; `world` may only be read. In Rust the author's equivalent re-fetches `&mut world.entities[entity_id]` three times, each with a bounds check. A callee that mutates only `entity` does not invalidate the caller's other references into `world`:

```valen
func step_and_read(world &World, entity in world.entities[] mut) {
  step(world, entity);       // only modifies an entity's contents
  entity.read_book();        // still valid
}
```

### Aliased mutation, accepted

**(real, repository `examples/mutable_aliases_pure_valen/src/main.vale`)**

```valen
struct Slot { value int; }

func mutate(self &Slot mut, v int) { set self.value = v; }

func get(self &Slot) int { return self.value; }

exported func main() int {
  slot = Slot(0);
  ref_a = &slot;
  ref_b = &slot;
  ref_a.mutate(42);
  ref_b.mutate(73);
  return ref_a.get();
}
```

### Rejected: a reference into replaced memory

**(real, repository `examples/borrow_check_over_rust_boundary`, with the expected compiler output from its comment)**

```valen
import chest.Chest;
import chest.Gem;

exported func main() i64 {
  chest = Chest.new();
  gem = chest.gem();
  chest.replace(8i64);
  return gem.get();
}
```

```rust
pub struct Chest { gem: Box<Gem> }
impl Chest {
    pub fn replace(&mut self, value: i64) { self.gem = Box::new(Gem { value }); }
    pub fn gem(&self) -> &Gem { &self.gem }
}
```

```text
valenc-rs: At main:main.valen:19:10:
  return gem.get();
         ^^^
Used a borrow after invalidated.
Invalidated at main:main.valen:18:8:
  chest.replace(8i64);
       ^^^^^^^^^^^^^^
```

Valen reads Rust's `fn gem(&self) -> &Gem` as returning a reference `in self...`, a **wildcard descendant path** ("points somewhere inside self"), because it cannot know the exact field. A Rust `&mut self` call mutates `self`, so `gem` is invalidated.

The compiler's error type lists the cases it models; only one has a message yet. **(real, `src/typing/borrow_checker/symphony/errors.rs`)**

```rust
BorrowErrorKind::UseAfterChurn { .. } | BorrowErrorKind::UseAfterChurnTemporary { .. } => {
  format!("Used a borrow after invalidated.")
}
BorrowErrorKind::UndeclaredChurn => {
  "this call changes an outside group, but function does not declare a mut effect for it.".to_string()
}
// AliasingIntoDisjointMutGroups, BorrowIntoMovedArgument, GrouplessReturnBorrow,
// UnderivableBorrowGroup: unimplemented!()
```

## Calling Rust: temporary uniqueness and `noalias`

Rust requires that a `&mut` be the only usable reference. Valen hands an aliased reference to a Rust `&mut self` method when, for the duration of the call, no other argument can reach the same data: "We can hand a Valen reference into a Rust `&mut` if it's the only reference that can reach that data during that call. If we have multiple Valen references that can point to the same object, they can only be handed into Rust `&` references."

**(real, boundary-memory-safety, 1 October 2026)**

```valen
import slotlib.Slot;
exported func main() int {
  let slot = Slot.new();
  let ref_a = &slot;
  let ref_b = &slot;
  ref_a.mutate(42);          // Rust: pub fn mutate(&mut self, x: i32)
  ref_b.mutate(73);
  return ref_a.get();
}
```

The same rule gives LLVM `noalias` (no other pointer accesses this memory during the call): "When a reference is the only reference into its group, Valen makes it into an LLVM noalias pointer." In `func attack(a &Entity in g, d &Entity in g) mut(g)`, `a` and `d` are not `noalias`; in `func damage(entity &Entity mut, amount int)` (sugar for `func damage<eg'>(entity &Entity in eg, amount int) mut(eg)`), `entity` is. The repository computes this per parameter (`param_noalias` in `src/typing/hinputs_t.rs`, tested in `src/typing/test/borrow_checker/`). The author's larger claim, that path information could beat Rust by telling LLVM which calls only *read* overlapping data, is explicitly unproven: "I haven't yet implemented and benchmarked it, so take it with a grain of salt", and LLVM "tends to think in terms of noalias, not in terms of 'read-only'".

## How the checker works: a backward walk

The October 2026 post describes the second version of the checker. Static typing and **static grouping** (compute each reference's path) are forward passes; safety checking walks each function **backwards**. **(real, reverse-borrow-checking, desugared form)**

```valen
struct Entity { hp int; buffs []int; }
func add_buff<g'>(self &Entity in g) mut(g) { ... }
func foo<g'>(
  e &Entity in g          // DECLARE e (group g)
) mut(g) {
  let buff = &e.buffs[0]; // DECLARE buff (group g.buffs[])
  e.add_buff();           // USE e (group g)
                          // MUTATE group g
  print_int(buff);        // USE buff (group g.buffs[])
}
```

Walking up from the last line: a USE adds the variable to a `pending` set; a MUTATE of path `p` is an error if anything pending points under `p`; a DECLARE removes the variable. Here `buff` is pending when `MUTATE group g` is reached, and `g.buffs[]` is under `g`, so this is a use-after-free. The author's reasons: finding last uses is natural in reverse, loops need no forward fixpoint, and each node is visited once per pass. Loop handling adds rules at `LOOP START`; the post asks readers to "break it", and the version-1 checker "never had full loop support".

The author draws the link to Vale explicitly: "It could be said that group borrowing is a sort of compile-time generational reference", "in fact, that's close to how it's implemented in the compiler!" Version 1 even recorded the line where each reference was made, "smuggling time and space information into a variable's type".

## What the rest of the plan needs (Design only)

The goal is to let users skip paths by using reference-counted classes. **(real, valen-group-borrowing, "Nobody should try to understand it")**

```valen
class World {
  entities Vec<Entity>;
}
func step(world World, entity Entity) mut {
  ...
}
```

The idea ("Arrrlang", a 2023 thought experiment): describe the RC heap to the borrow checker as if it were one array per type, so borrows into RC objects become borrows into arrays, which group borrowing already understands. It needs two new building blocks: a "multi-typed group, similar to a Vale region" and a "run-time group" whose references are never invalidated. Also planned: a `unique(world.ships[])` annotation for Rust-style `Vec<&mut Ship>`, "associated groups" to hide private paths, and the **type-stability exception** (mutating a `Vec` never invalidates a reference to its `size` field), "This part isn't implemented in Valen yet".

## Other languages adopting group borrowing

The author lists, without links I could check in every case: Carbon ("pivoted completely to group borrowing"), Ante ("Shared Mutability and Stability"), Plecra's "exclusion typing", Zeta (group borrowing plus proofs of disjointness such as `i != j`), Fang. These are the author's claims in an October 2026 post; I did not verify each language's documents.

## Assessment as a data point

| Question | Answer from the sources |
| --- | --- |
| Is group borrowing implemented anywhere? | In Valen's prototype, without closures, with one humanized error message; not in a release |
| Is it measured? | No benchmarks of any kind |
| Is it formalised? | No paper or proof; the 2025 post: "This model hasn't been implemented yet and therefore hasn't been proven to work"; the 2026 post asks readers to find holes |
| Does it subsume Rust's checker? | Claimed "with careful enough language design ... a superset", needed for checking across the Rust boundary; partially demonstrated by the two examples |
| What did Vale's run-time half become? | Removed for now, to come back as "normal" generational references layered on borrowing |

## Sources

All fetched 2026-12-20.

- [The Golden Spike, and Resurrecting the Vale(n) Programming Language](https://verdagon.dev/blog/golden-spike-reviving-vale-valen) (17 Sep 2026): announcement, status list, rustc integration, Vale vs Valen, model history.
- [The Second Golden Spike: Memory Safety Across the Valen/Rust Boundary](https://verdagon.dev/blog/boundary-memory-safety) (1 Oct 2026): temporary uniqueness, `noalias`, Rust interop examples.
- [Valen's Memory Safety: A New Kind of Borrow Checking](https://verdagon.dev/blog/valen-group-borrowing) (11 Oct 2026): paths, five rules, mutable-in-immutable, wildcard descendant paths, RC plan, type-stability appendix, Vale/Valen differences.
- [A New Way to Think About Borrow Checking (In Reverse)](https://verdagon.dev/blog/reverse-borrow-checking) (18 Oct 2026): checker phases and backward walk.
- [Group Borrowing: Zero-Cost Memory Safety with Fewer Restrictions](https://verdagon.dev/blog/group-borrowing) (28 Aug 2025, with Nick Smith): the original model, child groups, isolation, group annotations, comparison with borrow checking.
- [On Joining the Mojo Compiler Team](https://verdagon.dev/blog/on-joining-mojo-compiler-team) (Aug 2025) and the verdagon.dev home page (Mojo dates July 2024–December 2025).
- `github.com/valen-lang/Valen` (shallow clone, last commit 2026-10-18): `README.md`, `Cargo.toml`, `examples/` (four programs), `src/typing/borrow_checker/`, `src/typing/hinputs_t.rs`, `Backend/src/region/` (only `common` and `rcimm` remain; Vale's `resilientv3`, `safe`, `hgm` modules are gone).
