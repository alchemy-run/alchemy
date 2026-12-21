# Vale

> A native, LLVM-compiled language that is memory-safe without a garbage collector, reference counting or a borrow checker: one owner frees each object, and every other reference is a **generational reference** checked at run time. Its successor, **Valen**, keeps the language and replaces the run-time check with a compile-time one.

Made by Evan Ovadia (`verdagon`) · Vale started 2013, releases 0.1.x (2021) and 0.2.0 (12 May 2022, the last); Valen announced 17 September 2026, no release · native code via LLVM (Mac, Linux, Windows) · **Vale is archived** ("no longer being worked on"); **Valen is a pre-0.1 prototype**.

Every snippet is labelled **(real)** (copied or lightly abridged from the cited source) or **(sketch)** (written for this page from documented forms, not compiled). Features carry this folder's status labels: **Implemented** (on Vale's main branch), **Prototype** (built, on a branch or behind a flag, tried on toy programs), **Design only** (posts and docs, no working code). For the research verdict see [assessment](assessment.md); for every construct see [syntax](syntax.md).

## The pitch in one program

**(sketch, from forms in the guide's Structs and References pages; Implemented)**

```vale
import stdlib.*;

weakable struct Base { name str; }       // weakable: may be targeted by && references

struct Ship {
  name str;
  home &&Base;                            // weak reference: turns empty when the Base dies
  fuel! int;                              // `!` = this member may be reassigned with `set`
}

#!DeriveStructDrop                        // no automatic drop: a Docking must be ended explicitly
struct Docking { ship &Ship; }

func dock(ship &Ship) Docking { Docking(ship) }
func undock(d Docking, burned int) {
  [ship] = d;                             // move-destructure ends the Docking; only this file may
  set ship.fuel = ship.fuel - burned;     // write through a non-owning reference
}

exported func main() {
  zion = Base("Zion");                    // `=` declares; zion owns the Base
  neb = Ship("Neb", &&zion, 10);          // neb owns the Ship
  alias = &neb;                           // a second, writable, non-owning reference
  d = dock(&neb);                         // and a third, stored inside the Docking
  set alias.fuel = 12;                    // aliasing + mutation: legal
  undock(d, 3);                           // delete this line and the program does not compile
  println("{neb.name} has {neb.fuel} fuel");
  (zion).drop();                          // free the Base now
  if lock(neb.home).isEmpty() { println("home is gone"); }
}                                         // neb dropped here
```

Three references point at one mutable `Ship` and two of them write to it, which a borrow checker would refuse; Vale accepts it because each non-owning dereference compares a generation number stored in the object's header, so touching a freed object halts instead of reading garbage. The `Docking` has no `drop`, so the compiler insists on a call to `undock` on every path: a must-call protocol with arguments, checked statically. The weak `home` reference observes the Base's death safely. No annotation in the program mentions a lifetime.

## What makes it different

### One owner frees; every other reference is checked at run time

A **generational reference** is a pointer plus the generation number the object had when the reference was made; each heap object stores its current generation in a header word, which changes when it is freed. Owned values need no check. **(real, compiler test `programs/invalidaccess.vale`; Implemented)**

```vale
struct Marine { hp int; }

exported func main() int {
  m = Marine(7);
  b = &m;          // non-owning reference: pointer + remembered generation
  drop(m);         // the owner frees the Marine now
  return b.hp;     // generation mismatch
}
```

```text
Tried dereferencing dangling reference! Exiting!      (exit code 14)
```

The compiler accepted this; the run time stopped it. Using `m` after the drop would have been a compile error (`Can't use local that was already moved: m`). The shipped default uses 32-bit generations, so a stale access slips through with probability about 2^-32 ([memory.md](memory.md#generation-overflow)).

### Mutable aliasing is ordinary code

Observers, back-pointers and callbacks need no `Rc<RefCell<…>>` and no indices: `&T` is copyable, aliasable and writable. **(real, vale.dev linear-aliasing-model page; Implemented)**

```vale
struct Ship { fuel int; }
exported func main() {
  ship = Ship(42);          // owned value
  ship_ref = &ship;         // reference: read/write, no effect on lifetime
  println(ship_ref.fuel);
  destruct ship;            // explicit move-destructure: frees it
}
```

Nothing was rejected. The price is paid per dereference instead of in the type system ([memory.md §5](memory.md#5-aliasing-sharing-and-mutation)).

### Higher RAII: destructors that must be called, with arguments and results

Withholding a struct's derived `drop` makes it **linear** (must be used exactly once); its "destructors" are ordinary functions, so they can take parameters and return values. **(real, verdagon.dev "Higher RAII uses linear types", 2024; `linear` keyword is on main, unreleased; 0.2 spells it `#!DeriveStructDrop`)**

```vale
linear struct Transaction { ... }

func commit(txn Transaction, db &DB) {
  ... // code to commit the transaction
  destruct txn; // Explicitly destroy
}
func rollback(txn Transaction, db &DB) {
  ... // code to rollback the transaction
  destruct txn;
}
```

`destruct` is only allowed in the struct's own file, so only these two functions can end a `Transaction`. Forgetting both is a compile error: `Couldn't find a suitable function drop(Transaction)` (the humanizer's template; [memory.md §9](memory.md#9-resources-that-are-not-memory)). The catch: a `panic` exits the process and runs no destroyer.

### `pure` freezes everything that existed before the call

A `pure` function may not modify any data that existed before it began, so the compiler treats all of it as an immutable **region** (a group of objects whose mutability switches as a unit) and drops the generation checks on reads from it. **(real, `CellularAutomata.vale` in the regions benchmark repository; Prototype)**

```vale
pure func CellularAutomata<r' imm>(old_map &r'[][]bool) [][]bool {
  new_map = [][]bool(1000);            // data made here: the function's own, mutable
  ...
          if old_map[neighbor_row_i][neighbor_col_i] {   // read from region r': no check
            set num_walkable_neighbors = num_walkable_neighbors + 1;
          }
  ...
  return new_map;
}
board_1 = CellularAutomata(&board_0);   // the caller writes no region syntax
```

Writing to a parameter is rejected with the compiler's message "Parameter `old_map` should be readonly, because it's in a pure function." The 2023 benchmark showed no overhead beyond bounds checks on this one program; the prototype never merged into a release ([memory.md §16](memory.md#16-performance-evidence)).

### Generics are constrained by functions that must exist, not by traits

A **concept function** constraint names a function that must be callable for the substituted types; nothing declares that it "implements" anything. **(real, version-0.2 release notes; Implemented)**

```vale
func clone<T>(self &List<T>) List<T>
    where func clone(&T)T
{
  result = List<T>();
  foreach x in self {
    result.add(clone(x));
  }
  return result;
}

struct Vec<N Int, T> {      // const generic: N is an integer parameter
  elements [#N]T;           // a static-sized array of N elements
}
```

The same `where func …` form types closures (`where func(&F)int`) and droppability (`where func drop(T)void`), which is how linearity propagates through generic code ([type-system.md §5](type-system.md#5-generics-concept-functions-and-const-generics)).

### Functions are methods, and any function is an operator

**Universal function call syntax** (UFCS: `a.f(b)` means `f(a, b)`) plus infix calls by name: any identifier between two operands is a two-argument call. **(real, stdlib `collections/hashmap/test/test.vale`; Implemented)**

```vale
suite.test("Hash map len", {             // a bare `{ ... }` is a zero-argument lambda
  map = HashMap<int, int, IntHasher, IntEquator>(IntHasher(), IntEquator());
  map.add(39, 1);
  map.add(42, 2);
  map.len() should_equal 5;              // should_equal(map.len(), 5)
});
```

Arithmetic is the same mechanism: `func +(a int, b int) int` is an ordinary overload, and `3 mod 2` is a call to `mod`. Binary operators need whitespace on both sides, or the parser rejects the expression.

### `=` declares, `set` mutates, parentheses move

The surprise for newcomers is in three small marks. **(sketch, from guide Introduction and Structs; Implemented)**

```vale
x = "world";               // declare (there is no let; 0.2 removed let / let mut)
set x = "Antarctica";      // reassign
fuel = ship.fuel;          // read a member
ship.refuel(5);            // a method call lends the local (an implicit &): refuel(&ship, 5)
(ship).scrap();            // parenthesised: moves ship into scrap(ship); ship is gone
[name, f] = other_ship;    // destructure an owned struct: moves out its members, frees it
```

The compiler tracks the moves: using `ship` after `(ship).scrap()` is `Can't use local that was already moved: ship`.

### Sum types are sealed interfaces, and dispatch is overloading

There is no `enum` and no shipped `match`; a **sealed interface** lists its implementing structs, and a `virtual` parameter dispatches to per-struct overloads. **(real, builtins `opt.vale`, abridged; Implemented)**

```vale
#!DeriveInterfaceDrop
sealed interface Opt<T> where T Ref { }
#!DeriveStructDrop
struct Some<T> where T Ref { value T; }
impl<T> Opt<T> for Some<T>;
#!DeriveStructDrop
struct None<T> where T Ref { }
impl<T> Opt<T> for None<T>;
abstract func get<T>(virtual opt &Opt<T>) &T;
func get<T>(opt &None<T>) &T { panic("Called get() on a None!"); }
func get<T>(opt &Some<T>) &T { return &opt.value; }
```

Exhaustive `match` with destructuring patterns is in the guide's "Planned Features" ([type-system.md §3](type-system.md#3-algebraic-data-types-interfaces-and-sealed-interfaces)).

### C sees copies and handles, so runs can be replayed

**Fearless FFI**: immutable data crosses into C as a copy, mutable objects as opaque handles C must hand back to Vale. With no undefined behaviour left in safe code, a run's FFI inputs can be recorded and replayed exactly (**perfect replayability**). **(real, guide Externs; Implemented, replay Prototype)**

```vale
exported struct Ship { fuel int; }
exported func getFuel(s &Ship) int { s.fuel }
exported func main() {
  s = Ship(42);
  h = halfFuel(&s);          // C receives mvtest_ShipRef, not a pointer into the Ship
  println(h);
}
extern func halfFuel(s &Ship) int;
```

Replay is a build flag plus `./main --vale_record recording.bin` and `./main --vale_replay recording.bin`. The handle scrambling meant to make an accidental C dereference fault is described as done in a 2022 post and as "unimplemented" in the guide ([memory.md §12](memory.md#12-escape-hatches)).

## Valen, the successor

Valen keeps Vale's syntax, generics, interfaces and linear types, drops generational references ("temporarily disabled") and `pure` regions, and checks references at compile time with **group borrowing**: a reference's type records the **path** of what it points at, and a mutation invalidates references *into* what could have been destroyed, never references *to* the mutated object. **(real, `valen-lang/Valen` `examples/mutable_aliases_pure_valen`; Prototype)**

```valen
struct Slot { value int; }

func mutate(self &Slot mut, v int) { set self.value = v; }   // `mut` marks what the call may change
func get(self &Slot) int { return self.value; }

exported func main() int {
  slot = Slot(0);
  ref_a = &slot;
  ref_b = &slot;
  ref_a.mutate(42);          // two mutable aliases, accepted
  ref_b.mutate(73);
  return ref_a.get();
}
```

And it calls Rust crates directly, borrow-checking across the boundary. **(real, `examples/borrow_check_over_rust_boundary`; Prototype, needs a patched rustc)**

```valen
import chest.Chest;          // a Rust crate: Chest { gem: Box<Gem> }
import chest.Gem;

exported func main() i64 {
  chest = Chest.new();
  gem = chest.gem();         // Rust `fn gem(&self) -> &Gem`: a path "somewhere inside chest"
  chest.replace(8i64);       // Rust `&mut self`: replaces the Box
  return gem.get();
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

Group borrowing has no formal description, no benchmark, and does not yet cover closures ([successor.md](successor.md)).

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| C++-style object graphs (observers, back-pointers, callbacks) that are memory-safe | One owner frees; non-owning references check a generation on use | A header word per allocation, a compare-and-branch per dereference, and a production halt on a dangling access |
| No lifetime annotations, no GC pauses, no RC traffic on mutable data | Freeing is decided by scope and moves; liveness by run-time checks | Safety is probabilistic in the shipped 32-bit mode (about 2^-32 per stale access) |
| Must-call protocols checked at compile time (commit or rollback, fulfil a promise) | Linear structs with named destroyers that take arguments | Linearity spreads to every container and generic; panics skip all destroyers |
| A way to remove the checks where it matters | Owned values need none; `pure` freezes pre-existing data; `unsafe-fast` turns them all off | `pure` is a prototype; check-free "linear style" code is, in the author's words, "even harder to use than borrow checking" |
| Generic code without trait declarations | Concept functions: `where func clone(&T)T` | No associated types, no coherence rules; variadic tuples broke in the 2022 generics rewrite |
| Deterministic replay of a run | All nondeterminism enters through FFI, which can be recorded | Single-threaded only; mutable references across FFI unsupported |
| (Valen) compile-time safety with mutable aliasing, and Rust's crates | Group borrowing over paths; a patched rustc | A prototype with one humanized error message and an unreleased toolchain |

## Where it falls short

- Vale is archived; the last release is 0.2 from May 2022 ([assessment.md](assessment.md#trajectory-and-why-it-stopped)).
- Every performance number compares Vale with itself on one or two small programs; none compares it with C, C++ or Rust ([memory.md §16](memory.md#16-performance-evidence)).
- A dangling reference halts the program at run time, and in the default mode can go undetected with probability about 2^-32 ([memory.md §13](memory.md#13-what-can-still-go-wrong)).
- No threads, tasks or async exist; `parallel foreach` parses and runs sequentially ([effects.md §5](effects.md#5-concurrency-design-only)).
- No `match`, no exhaustiveness check, no `?` for errors; case analysis is overloading or `as<T>()` ([effects.md §3](effects.md#3-errors), [type-system.md §3](type-system.md#3-algebraic-data-types-interfaces-and-sealed-interfaces)).
- Regions, inline (stack) data, isolates and hybrid-generational memory never shipped; all objects live on the heap ([memory.md §2](memory.md#2-where-values-live)).
- No package manager, LSP or formatter; libraries are cloned by hand ([tooling.md §2](tooling.md#2-packages)).
- Valen's group borrowing is unformalised and unbenchmarked, and generational references are disabled in it for now ([successor.md](successor.md#assessment-as-a-data-point)).

## Try reading this

**(sketch, composed from forms in the stdlib's `List.vale`, `result.vale` and `testsuite.vale`; not compiled)**

```vale
import stdlib.*;
import stdlib.collections.list.*;
import stdlib.testsuite.*;

sealed interface Cargo { }                     // a closed set of cases
struct Fuel { units int; }
impl Cargo for Fuel;
struct Crew { name str; }
impl Cargo for Crew;

abstract func weight(virtual c &Cargo) int;    // dispatches on the runtime struct
func weight(f &Fuel) int { f.units * 2 }       // last expression is the result
func weight(c &Crew) int { 80 }

struct Ship {
  name str;
  capacity int;
  hold List<Cargo>;                            // the Ship owns its cargo
  load! int;                                   // varying member
}

func Ship(name str, capacity int) Ship {       // a custom constructor overload
  Ship(name, capacity, List<Cargo>(), 0)
}

func board(ship &Ship, cargo Cargo) Result<int, str> {
  w = cargo.weight();                          // lends cargo: weight(&cargo)
  if ship.load + w > ship.capacity {
    return Err<int, str>("{ship.name} is full");   // cargo is dropped here
  }
  ship.hold.add(cargo);                        // cargo moves into the list
  set ship.load = ship.load + w;
  return Ok<int, str>(ship.load);
}

exported func main() {
  suite = TestSuite();
  suite.test("boarding adds weight", {
    ship = Ship("Neb", 100);
    expect(board(&ship, Fuel(10)), "room") should_equal 20;
  });
  suite.test("a full ship refuses", {
    ship = Ship("Neb", 50);
    board(&ship, Crew("Trinity")).is_ok() should_equal false;
  });
  (suite).finish();                            // finish consumes the suite
}
```

## Where to go next

| Page | What it answers |
| --- | --- |
| [syntax](syntax.md) | Every construct of Vale (and what is public of Valen), checked against the compiler's lexer and parser |
| [assessment](assessment.md) | The research verdict: status, history of the three memory models, what to take and leave, open questions, sources |
| [type-system](type-system.md) | Structs, sealed interfaces, concept functions, const generics, ownership kinds in types, regions as type parameters, Valen paths |
| [metaprogramming](metaprogramming.md) | Const generics, the spread operator, derived members, the absence of macros and reflection, Valen's `comptime` plan |
| [effects](effects.md) | `pure`, `Result`, panics, Higher RAII for futures and messages, the designed concurrency, perfect replayability |
| [runtime](runtime.md) | The compiler pipeline, targets, calling convention, FFI, Valen's rustc integration |
| [memory](memory.md) | The full memory model, what is checked when, escape hatches, performance evidence, six Rosetta tasks |
| [tooling](tooling.md) | `valec`, modules, build flags, releases, `Valen.toml` |
| [successor](successor.md) | Valen and group borrowing in depth: paths, `mut` effects, the backward checker, Rust interop |
| (no verification page) | Vale has no contracts, proofs or verifier; [memory.md §14](memory.md#14-proofs-and-erasure) covers the little there is |
