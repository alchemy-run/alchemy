# Vale: memory model

Back to [overview](overview.md).

Vale frees memory by **single ownership** (each mutable object has exactly one owning reference, and the object is destroyed when that owner goes away), and makes every *other* reference a **generational reference**: a pointer plus a number remembered from the object, compared against the object's current number on every dereference. A stale reference therefore stops the program instead of reading freed memory. Three compile-time tools were meant to remove those run-time checks: moving ownership instead of lending ("linear style"), `pure` functions that freeze all pre-existing data (**region borrowing**), and plain static analysis. The shipped compiler (0.2, 2022, plus an unreleased 2023 regions prototype) implements generational references, weak references, linear structs ("Higher RAII") and a first version of `pure` region borrowing; inline values, isolates, hybrid-generational memory, the check-override operator and every concurrency feature are design only. Vale is archived; its successor **Valen** (announced 17 September 2026) replaces all of this with **group borrowing**, a purely compile-time check, and has generational references "temporarily disabled" ([§20](#20-the-successor-valens-group-borrowing), [successor.md](successor.md)).

| | Vale (shipped compiler, default `resilient-v3` mode) | Valen (prototype, October 2026) |
| --- | --- | --- |
| Mechanism | Single ownership frees; generational references check non-owning dereferences | Single ownership frees; group borrowing checks references at compile time |
| Decided when | Freeing: compile time (owner's scope). Safety of a non-owning access: run time, unless elided | Compile time |
| GC? | No | No |
| RC? | Only for shared *immutable* objects larger than 32 bytes ("strategic nonatomic reference counting") | No today; `Rc` without `RefCell` is planned |
| Annotations | `&` (non-owning), `&&` (weak), `weakable`, `imm`, `#!DeriveStructDrop` / `linear`, optional `pure` and `r'` region markers | `&`, `mut` on functions, optional `in <path>` on references, `linear` |
| Can go wrong at run time | Dereferencing a freed object halts the process ("Tried dereferencing dangling reference! Exiting!"); undetected stale access with probability about 2^-32 per access in the default 32-bit mode; leaks via ownership cycles are impossible but logical leaks are not; OOM; stack overflow; no unwinding on panic | Panics, OOM, stack overflow, and whatever `unsafe` and Rust code do; use-after-free in safe code is a compile error |

Every snippet is labelled **(real)** (copied or lightly abridged from a cited source) or **(sketch)** (written for this page, not compiled). No Vale or Valen compiler was run for this page. Status labels: **Implemented** (in the compiler on the main branch), **Prototype** (built, on a branch or behind a flag, measured on toy programs), **Design only** (described in posts or docs, no working code found).

## 1. The model in one example

A borrowed reference, a weak reference, an implicit drop. **(real, guide [References](https://vale.dev/guide/references), abridged)**

```vale
weakable struct Base {
  name str;
}
struct Spaceship {
  name str;
  origin &&Base;            // weak reference: becomes "empty" when the Base dies
}
func printShipBase(ship &Spaceship) {   // &Spaceship: non-owning (generational) reference
  maybeOrigin = lock(ship.origin);      // weak -> Opt<&Base>
  if (not maybeOrigin.isEmpty()) {
    o = maybeOrigin.get();
    println("Ship base: " + o.name);
  } else {
    println("Ship base unknown!");
  }
}
exported func main() {
  base = Base("Zion");                  // owning reference, heap object
  ship = Spaceship("Neb", &&base);
  printShipBase(&ship);
  (base).drop();                        // destroys base now
  printShipBase(&ship);
}                                       // implicit (ship).drop()
```

```text
Ship base: Zion
Ship base unknown!
```

| Value | Lives | Who frees it, when |
| --- | --- | --- |
| `base`, `ship` | Heap: "In these early days of Vale, objects are always on the heap" (guide, *Planned Features*) | The owning local: explicitly at `(base).drop()`, implicitly at the end of `main` for `ship` |
| `"Zion"`, `"Neb"` (`str`) | Immutable; small ones copied, larger ones reference-counted (guide, Structs footnote) | The last owner, by a non-atomic count |
| `&ship` passed to `printShipBase` | A pointer plus a remembered generation, passed in registers | Nothing to free; dereferencing it costs a generation check unless elided |
| `ship.origin` (`&&Base`) | Same representation as a borrow | Never freed; `lock` compares generations and yields `None` after `base` dies |

What the compiler checked: `base` is not used after it is dropped, and every mutable object has one owner. What the run time checks: on each `o.name` or `ship.name`, that the target's generation still matches.

## 2. Where values live

| Place | What goes there | Status |
| --- | --- | --- |
| Registers / copied by value | `int` (32-bit), `i64`, `bool`, `float`, and immutable structs of 32 bytes or less | Implemented |
| Heap, single owner | Every mutable struct, interface and array, each with a header holding its generation | Implemented |
| Heap, reference-counted | Immutable structs over 32 bytes, immutable arrays, `str` ("SNRC", strategic nonatomic reference counting) | Implemented |
| Stack or inside another object ("inline data", `inl`) | Planned default for structs; `^` would mark heap | Design only: the parser knows `inl`/`heap` and the type AST has `InlineT`/`YonderT`, but the roadmap lists all four "Inlines" items as "later" |
| Bump-allocated region | `bump` on a region declaration | Design only (guide, Regions) |

The guide describes the planned switch. **(real, guide References, *Planned Features*)**

```vale
exported func main() {
  ship = ^Spaceship("Enterprise", 4);   // ^ = explicitly heap; plain = inline (planned)
  println(ship.name);
}
```

Inline data needs a reference into the middle of an allocation to find the allocation's generation. The design stores an offset in the pointer's unused top byte. **(real, generational-references 2023)**

```c
void __check(GenerationalReference genRef) {
  uint8_t offsetToGen = genRef.allocation >> 56;
  uint64_t currentGeneration = *(uint64_t*)((char*)genRef.allocation - offsetToGen);
  assert(genRef.rememberedGeneration == currentGeneration);
}
```

"This is only hypothetical, as Vale doesn't yet support inline data." A struct wider than 256 bytes would need a second generation inside it. The later **random generational references** design (an object gets a fresh pseudo-random generation whenever it is placed, and zero when it dies) was what made stack and inline objects possible on paper: "The object can live on the stack, inside other objects, directly inside arrays, or even inside custom allocators."

## 3. Who frees, and when

### The owner frees

The compiler inserts a call to `drop` wherever an owning reference goes out of scope; `drop` is derived for every struct unless suppressed. **(real, guide Structs)**

```vale
exported func main() {
  ship = Spaceship("Serenity", 2);
  println(ship.name);
  // implicit (ship).drop().
}
// Implicit:
// func drop(s Spaceship) {
//   destruct s; // frees
// }
```

A move transfers ownership, and the old local becomes unusable at compile time. **(real, guide Structs)**

```vale
func foo(b Spaceship) { println(b.name); }
exported func main() {
  a = Spaceship("Serenity", 2);
  foo(a);   // Move the Spaceship from a into foo's b
  // Can't use a now.
}
```

### What a non-owning dereference compiles to

The basic scheme, as the author explains it. **(real, generational-references 2023)**

```c
struct GenerationalReference {
  void* alloc;
  uint64_t rememberedGeneration;
};

void __check(GenerationalReference genRef) {
  uint64_t currentGeneration = *(uint64_t*)((char*)genRef.alloc - 8);
  assert(genRef.rememberedGeneration == currentGeneration);
}
```

Each dereference is a load of the header word, a compare and a branch the compiler marks as likely to succeed. The post counts it as "4 instructions" (5 or 6 with the inline-data offset). The author's analogy: "Hello! I'm looking for the 11th inhabitant of this house, are they still around?"

### What the shipped compiler actually does

The backend (C++ over LLVM) has one "region" module per memory strategy, chosen by `--region_override`. The default is `resilient-v3`. Reading its source gives a different picture from the blog's 64-bit scheme. **(real, `Backend/src/valeopts.h`)**

```cpp
int generationSize = 32;    // Size of generation integer, in bits.
bool elideChecksForKnownLive = true;    // Elide checks for static-analysis-known live
bool elideChecksForRegions = true;    // Elide checks for immutable regions
...
RegionOverride regionOverride = RegionOverride::RESILIENT_V3;
```

| Event | Code (`Backend/src/region/common/hgm/hgm.cpp`) | Effect |
| --- | --- | --- |
| Allocate | `malloc`, then the generation field is set from a global counter `__vale_nextGen` (starts at 25600), incremented per allocation | A new object gets a generation unrelated to whatever occupied that memory before. The comment: "it's very likely that someone else overwrote it with something else, such as a zero. We don't want to use that" |
| Free | Increment the object's generation by 1, then plain `free()` | A stale reference now mismatches, until `malloc` reuses the memory |
| Dereference a `&T` | Load the generation from the object's control block, compare with the reference's, branch | On mismatch: print `Tried dereferencing dangling reference! Exiting!` and `exit(14)`, or with `--fast_crash` write through a null pointer |
| Dereference an owning reference, or one statically known live | Nothing | `elideChecksForKnownLive` |

So the shipped mode is a simple form of the later "random generational references" idea (a fresh number per allocation, memory returned to `malloc`), but with **32-bit** generations and a deterministic counter, not the 64-bit pseudo-random numbers the 2023 post describes. A `--gen_size 64` flag exists. The 2021 post's allocator (`genHeap.c`, free lists per size class, never returning memory, retiring a slot whose generation maxes out) was the benchmarked one; the main-branch backend calls the system allocator.

### Generation overflow

| Design | Rule |
| --- | --- |
| 2021 generational malloc | "When an allocation's generation can't be incremented any more, it's not used again (at least until we can re-map the page)" |
| 2023 random generations | "we don't have to check for overflow when a generation number hits 2^64"; a false negative needs a random collision, odds 1/2^64 per invalid access |
| Shipped `resilient-v3` | The free path adds 1 to a 32-bit field and the allocation path takes the next value of a 32-bit global counter; I found no retirement or overflow handling, so both wrap (**unverified** that nothing elsewhere handles it). A stale access goes undetected only if the slot was reused *and* the new object's counter value equals the old one |

### Cost in memory

"It occasionally adds an 8-byte generation number to the top of allocations." In 32-bit mode the control block is a 32-bit generation plus 32 unused bits. Non-owning references are fat (pointer + generation); owning references are a bare pointer. References handed to C are "compressed into 32 bytes" (pointer, region reference, type metadata) and scrambled (see [§12](#12-escape-hatches)).

### What runs at run time, summarised

```text
alloc:   malloc + header write (gen = nextGen++)
move:    nothing (pointer copy; the old local is dead at compile time)
lend &:  copy pointer + read gen into the reference
deref &: load header gen, compare, branch           <- the only recurring cost
drop:    run drop/destructor, gen += 1, free
imm:     non-atomic refcount inc/dec on objects > 32 bytes
```

## 4. Static vs runtime: what is checked when

| Property | Compile time | Run time | Not at all |
| --- | --- | --- | --- |
| Use after move of a local | Yes: `Can't use local that was already moved: a` | | |
| Exactly one owner per mutable object | Yes (types `T` vs `&T`, move semantics) | | |
| A linear struct is eventually destroyed | Yes, by refusing to derive `drop` | | |
| Use of a freed object through `&T` | Only when elided (owned, known live, immutable region) | Generation check, halt | Probabilistically (2^-32 per stale access in 32-bit mode) |
| Weak reference to a dead object | | `lock` returns `None` | |
| Mutation of data a `pure` function received | Yes (Prototype): "Parameter `x` should be readonly, because it's in a pure function." | | |
| Bounds of array indexing | | Yes (`--include_bounds_checks`, default on) | |
| Data races | Designed via regions | | No threads exist in the language |
| Leaks | Not by ownership cycles (single owner) | | Logical leaks (an object kept in a list) |
| C code corrupting Vale objects | | Partly: copies for immutables, opaque scrambled handles for mutables | Raw memory writes by C through other means |

## 5. Aliasing, sharing and mutation

Vale has one kind of non-owning reference, `&T`, and it is **mutable and freely aliasable**: several `&Ship` may point at one ship and any of them may `set` its fields. This is the point of the design: the author's list of patterns borrow checking forbids, "observers, back-references, dependency references, callbacks, and delegates", are all legal. The **linear-aliasing model** names this combination: owned values that are linear, plus unrestricted aliasing through references that "can read and write to the target data without affecting its lifetime" ([vale.dev/linear-aliasing-model](https://vale.dev/linear-aliasing-model)).

**(real, linear-aliasing model page)**

```vale
struct Ship { fuel int; }
exported func main() {
  ship = Ship(42);          // owned value
  ship_ref = &ship;         // reference: read/write, no effect on lifetime
  println(ship_ref.fuel);
  destruct ship;
}
```

### Linear style: removing checks by moving instead of lending

**Own-lending** passes ownership into a function and back, so the callee accesses an owned value and needs no generation check. **(real, linear-types-borrowing)**

```vale
func RandInt(rand Random) (i64, Random) {
  x = rand.num;                     // field of an owned value: no check
  set x = x + (x / 200096i64);
  set x = x - (x * 33554432i64);
  set x = x + (x / 134217728i64);
  set rand.num = x;
  return (x, rand);
}
// caller:
[r, set rand] = RandInt(rand);
```

Applied to a whole program, `--print_mem_overhead true` reported zero generation checks. Taking a value out of a struct or array requires destroying and rebuilding the container (`[player_name, rand] = game; ... set game = GameState(player_name, rand);`) or `extract`/`insert` on arrays. A `borrow game.rand as rand` or `inout` sugar was discussed and never added.

### Immutable data is shared freely

`imm` structs cannot change after construction and may have many owners. **(real, guide Structs)**

```vale
struct Spaceship imm {
  name str;
  numWings int;
}
exported func main() {
  ship = Spaceship("Serenity", 2);
  ship2 = ship;             // both usable: shared, not moved
  println(ship.numWings);
  println(ship2.numWings);
}
```

### Freezing everything: `pure` and region borrowing

A **region** in Vale is a set of objects whose mutability can be switched as a unit; **region borrowing** means treating a region as immutable for a scope. A `pure` function promises not to modify any data that existed before the call, so everything reachable from its parameters is a temporarily immutable region and needs no generation checks. **(real, `CellularAutomata.vale` in the RegionsCellularAutomataBenchmark repository)**

```vale
pure func CellularAutomata<r' imm>(old_map &r'[][]bool) [][]bool {
  new_map = [][]bool(1000);            // new data: the function's own region, mutable
  ...
          if old_map[neighbor_row_i][neighbor_col_i] {   // read from r': no gen check
            set num_walkable_neighbors = num_walkable_neighbors + 1;
          }
  ...
  return new_map;
}
```

`r'` is a **region marker** (a region type parameter); `&r'[][]bool` reads "a reference to data in region `r`". Calls need no markers: `board_1 = CellularAutomata(&board_0);`. A function taking a read-only region is compiled twice: "one that receives a mutable region (and does generation checks), and a faster one that receives an immutable region." Under the hood the prototype "reduces regions to 'pure height' integers: negative for region generic parameters, zero for the default region, and increasing positive for every pure block". A `pure block { ... }` does the same inside a function. **(real, compiler test `programs/pure/pure_block_read_ssa.vale`)**

```vale
exported func main() int {
  s = [#]([#](10, 20), [#](30, 40));
  res =
    pure block {
      x = s[0];
      y = x[0];
      y
    };
  [[a1, a2], [a3, a4]] = s;
  res
}
```

**Pre-checking** (Implemented in the backend as `preCheckFatPtr`; how widely it is used is unverified): when data is known not to change, check a reference once and turn a failure into a pointer that faults on use, so "we turned 200 `__check`s into just 1 `__precheck`."

### Isolates, cells, mutexes (Design only)

**(real, zero-cost-borrowing-regions-overview, "a preview")**

```vale
exported func main() {
  cannon = 'Cannon(12, ...);     // ' = isolate: nothing outside points in
  ship = Ship(100);
  fire(cannon.imm, &ship);       // .imm: freeze the isolate for this call
  println("Ship's new hp: {ship.hp}");
}
```

An **isolate** is "a hierarchy of data where nothing inside points out, and nothing outside points in except for the owning reference"; `.open` gives read-write, `.read` gives read-only without the speedup, and a **cell** (`''Cannon`) moves the open-vs-frozen check to run time. None of this was implemented.

## 6. Linearity, affinity, uniqueness in the types

A **linear** type must be used (here: explicitly destroyed) exactly once; an **affine** type at most once, so it may be silently dropped. In Vale every mutable struct's owning reference is affine *with an automatic destructor* by default; opting out of the derived `drop` makes it linear. The author's working definition: "A linear struct must eventually be explicitly destroyed."

| Annotation | Meaning | Status |
| --- | --- | --- |
| (default) `struct S` | Owned, movable, auto-`drop` at scope end | Implemented |
| `#!DeriveStructDrop struct S` / `#!DeriveInterfaceDrop` | No derived `drop`: linear unless the user writes a `drop` | Implemented (0.2) |
| `linear struct S` | Sugar for the above ("The HEAD version does this, stable and older versions still use the `#!DeriveStructDrop` keyword") | Implemented on main, unreleased; the post-parser test checks it expands to `DontCallMacroP DeriveStructDrop` |
| `struct S imm` | Immutable, shared, no custom `drop` | Implemented |
| `weakable struct S` | May be targeted by `&&S` | Implemented |
| Ownership as a generic parameter | Generic parameters may be "Ownership (own, borrow, share, weak)", "Location (inl, heap)", "Mutability (imm vs mut)", "Variability (vary, final)" (const-generics post) | Implemented for some kinds in 0.2; extent unverified |

Linearity is "upwardly viral": "if a `Spaceship` is linear, then so is `List<Spaceship>`, and likely anything that contains it". Generic code may not assume `drop`: Vale's `pop` returns the element instead of destroying it. The compiler's type AST carries ownership on every reference (`ShareT`, `OwnT`, `BorrowT`, `WeakT`) and a placeholder `RegionT()` marked `TODO(regions)`; see [type-system.md](type-system.md#7-ownership-kinds-in-types).

Uniqueness (a guarantee that a reference is the only one) does not exist in Vale; the author mentions `uni` references or isolates as a way to drop the generation header "soon", never built.

## 7. Closures

A lambda can read and **write** the enclosing function's locals. **(real, compiler test `programs/lambdas/lambdamut.vale`)**

```vale
exported func main() int {
  x = 10;
  ({ set x = 42; })();
  return x;
}
```

Functions that take a closure take it as a generic `F` with a concept constraint, and by reference. **(real, `programs/lambdas/lambda.vale` and `stdlib/src/optutils/optutils.vale`)**

```vale
func do<F>(callable &F) int where func(&F)int {
  callable()
}
exported func main() int {
  do(&{ 42 })
}

func or<F, T>(self Opt<T>, func F) T
where func(&F)T, func drop(F)void { ... }   // consuming a closure needs a drop for it
```

The PostParsingPass "notes what variables are later modified or used from closures" (compiler overview), which suggests captured mutable locals are boxed or referenced. Whether a closure can escape the frame that made it, and whether captured owned values are moved in, is not documented (**unverified**). An interface can also be implemented inline by lambdas ("open interface constructors"): `x = IShip({ println("Launching!"); });`. There is no closure serialization.

## 8. Cyclic and shared data

Ownership forms a tree; any graph edge that is not ownership is a `&T` or `&&T`, so parent pointers, doubly linked lists and observers are ordinary code. The 2021 post's position: generational references "enable mutable aliasing which enables much better decoupling". A doubly linked list is a sketch below in [Rosetta 3](#3-tree-with-parent-pointers). Immutable data is built bottom-up and cannot form cycles, so reference counting it cannot leak. There is no shared *mutable* ownership anywhere in Vale ("there are no shared-ownership references ... except for immutable structs", guide References).

## 9. Resources that are not memory

A custom `drop` is ordinary RAII; **Higher RAII** is a linear struct whose only destroyers are named functions with arbitrary parameters and return values. **(real, guide Structs)**

```vale
#!DeriveStructDrop
struct Spaceship {
  name str;
  fuel int;
}
exported func main() {
  ship = Spaceship("Serenity", 2);
  println(ship.name);
  fuel = (ship).destroyShip(true);
  println("Fuel was {fuel}.")
}
func destroyShip(s Spaceship, print bool) int {
  [name, fuel] = s; // Deallocates ship
  if print { println("Destroyed {name}!"); }
  return fuel;
}
```

A transaction that must be committed or rolled back, never dropped. **(real, higher-raii-uses-linear-types, 2024)**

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

"`destruct` can only be used from the file defining the struct", so only those two functions can end a `Transaction`. Forgetting both is a compile error; the compiler test for it expects `CouldntFindFunctionToCallT(... "drop" ...)`, which the humanizer prints as `Couldn't find a suitable function drop(...)` (assembled from `CompilerErrorHumanizer.scala`; the blog's `ERROR: Undestructed linear 'x'` is illustrative, not the compiler's text).

The real 7DRL use: a `TokenedHashMap` whose `add` returns a linear `HashMapToken` that only `remove` consumes, keeping a location cache in sync with a unit list. **(real, higher-raii-7drl)**

```vale
#!DeriveStructDrop
struct HashMapToken { }

func Destroy(self UnitController, game &GameInstance) {
  [unit, locToUnitToken, view] = self;
  (view).Destroy(game.domino);
  // Compile error here, because we didn't do anything with locToUnitToken
}
```

**On panic, nothing is destroyed.** `panic` calls `__vbi_panic`, which prints `(panic)` and calls `exit(1)`; the compiler deliberately does not destroy locals after a panic (`docs/ret-vs-panic-locals.md`). Files and sockets are reclaimed by the OS, but no `drop` or Higher-RAII destroyer runs. The roadmap's "Continue on panic" is "later". For languages that do unwind, the author proposes a separate `onException` function per linear type, "we don't have to conflate exception handling with destructors" (Design only).

## 10. Effects, continuations and async

Vale has no effect system, no continuations and no async. A **virtual threads** design (segmented stacks without Go's per-call preamble cost, `docs/concurrency/VirtualThreads.md`) and coroutines were never built. The generational-reference model has one property relevant to suspension: a reference held across a suspension point stays memory safe (it is checked on use) where a compile-time borrow would have to be invalidated. See [effects.md](effects.md).

## 11. Concurrency

None implemented. The parser accepts `parallel foreach` and discards the keyword: **(real, `ExpressionParser.scala`)**

```scala
if (tentativeIter.trySkipWord(keywords.parallel).nonEmpty) {
  // do nothing for now
}
```

The design ("Seamless, Fearless, Structured Concurrency", 2022): inside `parallel`, everything created outside the block is a read-only region, so many threads can read it without locks or `Sync`-style markers. **(real, the post, "a theoretical feature")**

```vale
exported func main() {
  exponent = 3;
  results =
    parallel foreach i in range(0, 5) {
      pow(i, exponent)
    };
  println(results);
}
```

Restrictions: the block may only read outside data, and "all globals must be channels, mutexes, atomics, or immutable". Moving an object to another thread would require "seceding" (cutting references between it and outsiders, halting if a non-weak reference crosses) or bumping every generation in the moved graph by a random amount, so stale cross-thread references fail their checks (`docs/regions/Transmigration.md`). Immutable objects are reference-counted non-atomically today (`useAtomicRc = false`), so sharing them across threads would need atomic counts or regions; one benchmark measured regions removing 97% of atomic RC's overhead (see [§16](#16-performance-evidence)).

## 12. Escape hatches

| Hatch | What it does | Status |
| --- | --- | --- |
| `--region_override unsafe-fast` | Turn off every generation check in the whole program | Implemented |
| `--include_bounds_checks false` | Turn off bounds checks | Implemented |
| `--region_override naive-rc` | Replace generational references with reference counting (for comparison) | Implemented |
| Check override `x!!.field`, `arr!![i]`, `unsafe` functions | Skip one check; "completely ignored in any dependencies by default" | Design only |
| `unsafe block { }` | A region using plain `malloc` and a C stack, separated by the region checker | Design only |
| `extern func` / `exported func` | Call C / be called by C | Implemented |
| FFI copies of immutables, opaque handles to mutables | C never sees Vale's object memory | Implemented |
| Scrambled handles (xor + rotate by build-time constants) | Make an accidental C dereference fault | The 2022 blog says done; the guide footnote says "This scrambling is unimplemented, stay tuned!" (conflicting sources) |
| Separate stack for C (`--enable_side_calling true`) | A stack buffer overrun in C cannot reach Vale frames | Prototype (macOS) |
| Sandboxing C via subprocess or `wasm2c`, `--allow_ffi` whitelisting | Supply-chain protection | Design only |
| Custom allocators, arenas | | Design only (roadmap "Allocators: later") |

Mutable structs cross into C as handles C must hand back to Vale. **(real, guide Externs)**

```vale
exported struct Ship {
  fuel int;
}
exported func getFuel(s &Ship) int {
  s.fuel
}
exported func main() {
  s = Ship(42);
  h = halfFuel(&s);
  println(h);
}
extern func halfFuel(s &Ship) int;
```

```c
extern int mvtest_halfFuel(mvtest_ShipRef s) {
  return mvtest_getFuel(s) / 2;
}
```

Immutable structs are copied, and "The C code must remember to free() this copy."

## 13. What can still go wrong

| Failure | Possible? | Why |
| --- | --- | --- |
| Use-after-free read of garbage | Not normally; probabilistically in principle | Generation check halts; a 32-bit generation collision lets one through |
| Program halts on a dangling reference | Yes, by design | This is how safety is enforced; the author: "it always kind of irked me that a generational reference would still sometimes halt your program" |
| Undefined behaviour in the compiled code | Possible at the LLVM level | The author: "I'm pretty sure LLVM would treat generational references as undefined behavior, if it could figure out that we're intentionally accessing released memory" |
| Double free | No | Single owner, moves checked |
| Leak through ownership | No (tree), but forgetting a linear struct is a compile error, not a leak |
| Logical leak (stale entry in a collection) | Yes | Higher RAII can prevent specific ones |
| Leaks on panic | Yes | `exit` without destructors |
| OOM, stack overflow | Yes | No special handling documented |
| GC pauses | No | No GC |
| Fragmentation | Yes | Plain `malloc`; the generation-preserving allocators that would never reuse memory were the 2021 design |
| Data races | No (single-threaded) | |
| Bugs in C corrupting Vale objects | Reduced, not ruled out | Copies and opaque handles; C can still write anywhere it wants deliberately |

## 14. Proofs and erasure

Not applicable: Vale has no prover, no ghost values and no proofs about aliasing. Two properties do lean on the memory model as an argument rather than a proof. **Perfect replayability** requires "no undefined behavior", which the author bases on complete memory safety plus Fearless FFI; and Higher RAII is described as bringing "liveness" ("good things do happen") to a language. See [effects.md](effects.md#6-perfect-replayability-prototype).

## 15. Other targets

`valec` has a `--wasm` flag (target `wasm32-unknown-unknown-wasm`, help text commented out). The design notes that the pre-check trick depends on address 0 faulting: "On webassembly and specialized processors where 0 is a valid address, we would use e.g. INTPTR_MAX instead", and that without virtual memory "we can't give pages back to the OS". An early **ValeJS** "Vale-to-Javascript Compiler" repository (last pushed August 2020) holds only a README. No JS target exists. See [runtime.md](runtime.md#2-targets).

## 16. Performance evidence

| Claim | Number | How measured | Trust |
| --- | --- | --- | --- |
| Generational references vs RC vs unsafe (2021) | Unsafe 43.82 s, naive RC 54.90 s (+25.29%), generational 48.57 s (+10.84%) | BenchmarkRL terrain generator, Vale against itself (`unsafe-fast`, `naive-rc`, `resilient-v3`); all objects on the heap; the same `genHeap.c` allocator for all three | One program, self-reported, the allocator never returned memory; "beating reference counting is a pretty low bar" (author) |
| Why faster than RC | "4.7 million counter adjustments, but only 1.3 million liveness checks" in that program | Counters | Plausible, single program |
| Range | "between 2% and 10.84% speed overhead in our benchmarked program" (2022) | Not described; the 2% figure's source is not given | Unverified |
| Regions prototype (2023) | `unsafe_no_bounds` "1.18 ± 0.01 times faster" than both `unsafe_with_bounds` and `safe_fastest`: "no observable overhead" beyond bounds checking | hyperfine in a cset shield, Razer Blade 2018, Ubuntu 22.04; cellular automata over `[][]bool` | The benchmark "didn't use any structs"; checks were removed by linear style and `pure`, so this measures the elision, not the checks; author notes "optimizer noise" in larger programs; switching generation size gave "negative overhead (1.13 ± 0.01)" |
| Regions applied to RC (2023) | RC increments/decrements 358,287,712 without regions, 96,027,012 with (−73%); 148.0 ms unsafe, 158.5 ms with bounds, 171.4 ms RC+regions, 216.5 ms RC, 962.4 ms atomic RC | Same cellular automata program, `count-rc.sh` and `benchmark-run.sh`, M2 Mac | "the below results only reflect how regions affect this one program" (README) |
| Bounds checks | "My basic cellular automata program showed 18%. An interpreter ... 74%" | Myth-of-zero-overhead post | Anecdotal |
| Comparisons to other languages | "Java's 89% speed overhead, Go's 183%, and Swift's 320% measured in this article" | Cited from a third-party article | Not Vale measurements |

No benchmark compares Vale to C, C++ or Rust; the author wanted inline data first.

## 17. What it costs the programmer

The default path costs almost nothing in annotations: `&` for a reference, and the compiler stops you from using a moved local. **(real, `CompilerErrorHumanizer.scala`)**

```text
Can't use local that was already moved: a
Parameter `ship` should be readonly, because it's in a pure function.
Couldn't find a suitable function drop(Muta). No function with that name exists.
```

(The last line is the humanizer's template filled with the test's struct name `Muta`; the exact rendering of the type is unverified.)

The costs appear when optimizing. Linear style forces destructure-and-rebuild to touch an owned value inside a struct, and swap-to-end tricks for arrays. **(real, `tiny-roguelike/roguelike.vale`, regions branch)**

```vale
/// Remove, bring back tuples
#!DeriveStructDrop
struct ExtractGoblinResult {
  goblin Goblin;
  goblins []Goblin;
}
func ExtractGoblin(goblins []Goblin, index int) ExtractGoblinResult {
  /// Add a dedicated borrow-element operation for this, so it's less verbose.
  return ExtractGoblinResult(
    if index == goblins.len() - 1 {
      goblins.pop()
    } else {
      // Swap end goblin to this position
      set goblins[index] = goblins.pop()
    },
    goblins);
}
```

The regions prototype needed hand-written array teardown ("`// TODO: re-enable array drops`" followed by pop loops). The author's own verdict on making a whole program check-free: "that technique is even harder to use than borrow checking." The run-time cost of the easy path is a possible halt in production, which no compiler flag can rule out except by removing references.

## 18. Rosetta: six small tasks

### 1. In-place map

**(sketch)**

```vale
func doubleAll(arr []int) []int {        // take ownership, give it back
  i = 0;
  while i < arr.len() {
    set arr[i] = arr[i] * 2;             // owned array: no generation check, bounds check stays
    set i = i + 1;
  }
  return arr;
}
exported func main() {
  a = [](3, x => x + 1);                 // runtime-sized array [1, 2, 3]
  set a = doubleAll(a);
}
```

No allocation; `set arr[i] = ...` mutates in place and returns the old value (discarded). Writing `func doubleAll(arr &[]int)` instead also works, with one generation check per access unless the optimizer hoists it.

### 2. Call a closure twice

**(sketch, after the real `do<F>` test)**

```vale
func applyTwice<F>(f &F, x int) int where func(&F, int)int {
  f(f(x))
}
exported func main() {
  ship = Ship(10);                       // heap object, owned by main
  r = applyTwice(&(y) => { y + ship.fuel }, 1);   // lambda reads ship through main's frame
  println(r);                            // 21
}
```

Fine: the closure is borrowed (`&F`) and called twice; `ship` stays owned by `main`. Whether the lambda captures `ship` by reference or by a generational reference is not documented.

### 3. Tree with parent pointers

**(sketch)**

```vale
struct Node {
  label str;
  parent ?&Node;                         // non-owning back-pointer (Opt of a reference)
  children List<Node>;                   // owning, inline in the list
}
exported func main() {
  root = Node("root", None<&Node>(), List<Node>());
  root.children.add(Node("child", Some(&root), List<Node>()));
  println(root.children.get(0).parent.get().label);   // generation check on deref
}                                        // drop(root) frees the child, then the root
```

Freeing is the ownership tree: dropping `root` drops `children`. If anything kept a `&Node` to a freed child, the next dereference halts; a `weakable` node with `&&Node` would return `None` instead. (Whether `Opt<&Node>` and an element-borrowing `get` compile exactly like this is unverified.)

### 4. Open a file, use it, guarantee it is closed

**(sketch)**

```vale
linear struct OpenFile { handle int; }

extern func c_open(path str) int;
extern func c_close(handle int) int;

func open(path str) OpenFile { OpenFile(c_open(path)) }
func close(f OpenFile) Result<void, str> {
  [handle] = f;                          // only this file can destructure OpenFile
  if c_close(handle) == 0 { Ok<void, str>(void()) } else { Err<void, str>("close failed") }
}

exported func main() {
  f = open("data.txt");
  result = useFile(&f);                  // returns Result; does not consume f
  close(f);                              // must be called: dropping f is a compile error
}
```

If `useFile` returns an error, control still reaches `close` because errors are values. If anything panics, the process exits and `close` never runs; the OS reclaims the descriptor. There is no `try/finally`, `defer` or unwinding.

### 5. Share a large immutable value between two concurrent tasks

Not expressible: Vale has no threads or tasks. The designed form, **(real, seamless-concurrency post, "theoretical")**:

```vale
func blur(input &r'[][]int, x int, y int) int { ... }

exported func main() {
  input = [](10, x => [](10, y => x * 10 + y));
  results =
    parallel foreach x in range(0, 10) {
      parallel foreach y in range(0, 10) {
        blur(input, x, y)            // input is a read-only region inside the block
      }
    };
  println(results);
}
```

No copy and no reference counting: `input` is frozen for the block's duration. Today the compiler parses `parallel` and runs the loop sequentially.

### 6. Use after free / use after move

Use after move is a compile error: `Can't use local that was already moved: m`. Use after free through a reference compiles, and the outcome depends on the mode. **(real, compiler test `programs/invalidaccess.vale`)**

```vale
struct Marine { hp int; }

exported func main() int {
  m = Marine(7);
  b = &m;
  drop(m);
  return b.hp;
}
```

| Mode | Result |
| --- | --- |
| Default `resilient-v3` native build | The `b.hp` generation check fails: `Tried dereferencing dangling reference! Exiting!`, exit code 14 |
| `--fast_crash` | A write through a null pointer: segmentation fault |
| TestVM (the reference interpreter, constraint-reference semantics) | `ConstraintViolatedException` at `drop(m)`, because a reference still exists (`IntegrationTestsC.scala`, "Test catch deref after drop") |
| `unsafe-fast` | Reads freed memory (undefined behaviour) |

## 19. Takeaways as options

| Option | What it buys | What it costs |
| --- | --- | --- |
| Single ownership for freeing, plus checked non-owning references | Native code without GC or RC; graphs, observers, back-pointers as plain code | A per-dereference check and a header word; a possible production halt; the safety argument is probabilistic unless generations never repeat |
| Generation stored per allocation, never per object reuse (2021 design) vs fresh number per allocation (shipped, 2023 design) | Former: deterministic detection; latter: works with `malloc`, stack and inline objects | Former: memory never returned or remapped; latter: 2^-n false-negative chance, and LLVM may treat the stale read as UB |
| `pure` functions as a region boundary | One keyword freezes all pre-existing data; the same idea removes RC traffic (−73% in one program) or would enable lock-free parallel reads | Needs region parameters in types and functions compiled twice; only prototyped; `pure` must forbid every mutation path, including through closures and FFI |
| Opt-in linearity by withholding the destructor | Must-call protocols (commit/rollback, promise fulfilment, cache tokens) checked at compile time, with destructors that take arguments and return values | Viral through containers; collides with panics/unwinding and with generic code that assumes `drop`; needs a policy for globals |
| Linear style as an optimisation, not a requirement | Users start with references and remove checks only where profiling says so | The optimised code is harder to write than Rust's (author's words); no sugar was ever added |
| Fearless FFI (copy immutables, opaque handles for mutables, separate stack, sandbox) | C bugs cannot silently corrupt safe data; enables deterministic replay | Copies at the boundary; FFI-heavy programs pay serialization |
| Mutability as a property of regions rather than of references | One reference kind; a read-only view of mutable data without a second type | The region type system never stabilised in Vale; Valen moved mutability to function signatures instead |
| A cautionary data point | Ambitious memory research ships a usable core quickly (generational refs + ownership, 2021) | Each layer meant to remove its overhead (HGM, regions, inline data, isolates) took years, and HGM failed after 31–32 attempts; the project was archived before the optimised model was complete |

## 20. The successor: Valen's group borrowing

Valen (repository `valen-lang/Valen`, created August 2026, written in Rust, "still a prototype and barely past the proof-of-concept stage") keeps single ownership and linear types but replaces generational references and region borrowing with **group borrowing**, a compile-time check that allows several mutable references to one object. Full detail is in [successor.md](successor.md); the memory-relevant core:

**(real, valen-group-borrowing, 11 October 2026)**

```valen
struct Ship { fuel int; }
func main() int {
  let vec = Vec<Ship>.new();
  vec.push(Ship(42));

  let vec_ref = &vec;
  let elem_ref = &vec[0];

  // Mutate `vec`. Don't invalidate `vec_ref`. Invalidate `elem_ref`.
  vec.push(Ship(73));

  // Can still use `vec_ref`.
  vec_ref.push(Ship(81));

  // Compile error: Used a borrow after invalidated
  return elem_ref.fuel;
}
```

| Rule (author's TL;DR) | Consequence |
| --- | --- |
| "Every object is described by a path, according to single ownership" (`world.entities[].hp`) | A reference's type records where it points: `&Entity in world.entities[]` |
| "Every reference remembers the path of the object it's pointing to" | The author: "group borrowing is a sort of compile-time generational reference" |
| "When we destroy an object, everything pointing at its path is no longer usable" | Mutation invalidates references *inside* an object, never references *to* it |
| "A function signature describes the paths it modifies" (`mut(self)`) | Callers know what a call can invalidate |
| Type-stable data (fields that are not inside an enum payload or behind a pointer) is never invalidated | Appendix: "This part isn't implemented in Valen yet" |

The real compiler error, from the repository's `borrow_check_over_rust_boundary` example. **(real)**

```text
valenc-rs: At main:main.valen:19:10:
  return gem.get();
         ^^^
Used a borrow after invalidated.
Invalidated at main:main.valen:18:8:
  chest.replace(8i64);
       ^^^^^^^^^^^^^^
```

Status, quoted from the Golden Spike post: "Valen has group borrowing (except for closures), and it borrow checks across the boundary"; "Generational references are temporarily disabled, hopefully coming back soon." The author: "Valen will have normal generational references, Vale had probabilistic generational references." Reference counting without `Cell`/`RefCell`, multi-typed groups and a "run-time group" whose references are never invalidated are design only.

## Corrections applied to other pages

<a id="corrections-to-other-pages"></a>Applied on 2026-12-20, except those aimed at `perspectives/`, which are handled in the perspective documents.

| Statement | Where | Correction |
| --- | --- | --- |
| "Each allocation slot stores a current generation, changed on every free" | [memory-concepts.md §9.1](../../memory-concepts.md#91-vale-generational-references) | True of the 2021 design. The shipped default backend uses `malloc`/`free`, increments the generation on free, but gives each *new* allocation the next value of a global counter, with **32-bit** generations by default (`generationSize = 32`) |
| "Vale raises a segfault instead, 'because it's faster'" | memory-concepts.md §9.1 | Only with `--fast_crash`. The default prints "Tried dereferencing dangling reference! Exiting!" and exits with status 14 |
| "single ownership, linear style by default, and generational references wherever you want aliasing" | memory-concepts.md §9.1 | Structs get an automatic `drop` by default (affine with RAII); linearity is opt-in per struct (`#!DeriveStructDrop`, later `linear`). "Linear style" is an optimisation technique, not the default |
| The 10.84% benchmark as Vale's overhead | memory-concepts.md §9.1, perspectives/memory.md | It compared Vale modes against each other on one program, 2021, all objects on the heap, an allocator that never released memory |
| "Vale is no longer developed; its last release was 0.2 (2022)" | memory-concepts.md §9.1 | Correct (v0.2.0, 12 May 2022; last code commits May 2024; README archived note September 2026). GitHub does not mark the repository archived |
| Group borrowing "is not stable in any released language" | memory-concepts.md §9.1 | Correct; but it *is* implemented, unreleased, in the Valen prototype (except closures), with a backwards-walking checker (October 2026) |
| "Valen ... 'uses group borrowing ... instead of generational references'" | perspectives/memory.md §7.7 | Correct as of today, but the stated plan is to add (non-probabilistic) generational references and RC back on top of group borrowing |

## Sources

All fetched 2026-12-20.

- Vale compiler, `github.com/ValeLang/Vale` (shallow clone of main, last commit 2026-09-23 README): `Backend/src/valeopts.h`/`.cpp` (defaults, region modes, `--gen_size`), `Backend/src/region/common/hgm/hgm.cpp` (generation fill, free, check), `region/common/common.cpp` (`fastPanic`, `malloc`/`free`), `region/resilientv3/resilientv3.cpp`, `region/safe/safe.cpp`, `function/expressions/externs.cpp` (`__vbi_panic`), `Frontend/.../CompilerErrorHumanizer.scala`, `CompilerOwnershipTests.scala`, `IntegrationTestsC.scala`, `PostParserTests.scala`, `ExpressionParser.scala`, `types.scala`, test programs under `Frontend/Tests/test/main/resources/programs/`, `docs/GenerationalReferences.md`, `docs/regions/*.md`, `docs/ret-vs-panic-locals.md`, `docs/concurrency/VirtualThreads.md`, `README.md`, `compiler-overview.md`, `architectural-direction.md`, `stdlib/src/optutils/optutils.vale`.
- vale.dev site source (`github.com/Verdagon/Site`, matches live vale.dev): guide pages Introduction, Structs, References, Functions, Interfaces, Generics, Patterns, Regions, Externs, Unsafe, Collections, Modules; `linear-aliasing-model`, `memory-safe`, `roadmap`.
- verdagon.dev posts: [generational-references](https://verdagon.dev/blog/generational-references) (2023 update) and [generational-references-v1](https://verdagon.dev/blog/generational-references-v1) (2021, benchmark, 4.7M vs 1.3M), [hybrid-generational-memory](https://verdagon.dev/blog/hybrid-generational-memory), [zero-cost-borrowing-regions-overview](https://verdagon.dev/blog/zero-cost-borrowing-regions-overview) and parts 1–4, [first-regions-prototype](https://verdagon.dev/blog/first-regions-prototype), [linear-types-borrowing](https://verdagon.dev/blog/linear-types-borrowing), [higher-raii-uses-linear-types](https://verdagon.dev/blog/higher-raii-uses-linear-types), [higher-raii-7drl](https://verdagon.dev/blog/higher-raii-7drl), [single-ownership-without-borrow-checking-rc-gc](https://verdagon.dev/blog/single-ownership-without-borrow-checking-rc-gc), [surprising-weak-refs](https://verdagon.dev/blog/surprising-weak-refs), [seamless-fearless-structured-concurrency](https://verdagon.dev/blog/seamless-fearless-structured-concurrency), [fearless-ffi](https://verdagon.dev/blog/fearless-ffi), [perfect-replayability-prototyped](https://verdagon.dev/blog/perfect-replayability-prototyped), [myth-zero-overhead-memory-safety](https://verdagon.dev/blog/myth-zero-overhead-memory-safety), [grimoire](https://verdagon.dev/grimoire/grimoire), [raii-next-steps](https://verdagon.dev/blog/raii-next-steps) and [zero-cost-refs-regions](https://verdagon.dev/blog/zero-cost-refs-regions) (2020, constraint-reference era), [on-joining-mojo-compiler-team](https://verdagon.dev/blog/on-joining-mojo-compiler-team).
- Benchmarks: `github.com/Verdagon/RegionsCellularAutomataBenchmark` (source, build flags), `github.com/Verdagon/RegionsRCCellularAutomataBenchmark` (README numbers), `github.com/Verdagon/RegionsBenchmarks` (`tiny-roguelike/roguelike.vale`).
- Valen: [golden-spike-reviving-vale-valen](https://verdagon.dev/blog/golden-spike-reviving-vale-valen), [boundary-memory-safety](https://verdagon.dev/blog/boundary-memory-safety), [valen-group-borrowing](https://verdagon.dev/blog/valen-group-borrowing), [reverse-borrow-checking](https://verdagon.dev/blog/reverse-borrow-checking), [group-borrowing](https://verdagon.dev/blog/group-borrowing); `github.com/valen-lang/Valen` (README, `examples/`, `src/typing/borrow_checker/`).
- GitHub API for release dates (v0.2.0 2022-05-12) and repository metadata.
