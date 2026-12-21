# Vale: assessment

The research assessment: status, what to take and leave, open questions, sources. For the code-first tour see [overview](overview.md); for the syntax see [syntax](syntax.md).

| | |
| --- | --- |
| What | Statically typed, ahead-of-time compiled (LLVM) imperative language whose memory safety comes from single ownership plus run-time-checked **generational references**, with `pure` region borrowing and linear types ("Higher RAII") to remove or complement the checks |
| Who | Evan Ovadia (`verdagon`), mostly alone, with sponsors; ex-Google (Earth, Chat), Mojo compiler team July 2024–December 2025 |
| Version read | Vale main branch (last code commits May 2024; README updated 23 Sep 2026); last release 0.2.0, 12 May 2022. Valen main branch, last commit 18 Oct 2026 |
| Status (2026-12-20) | **Vale: archived** by its author ("Vale is archived and no longer being worked on", README), though GitHub does not mark the repository archived. **Valen: pre-0.1 prototype**, public since September 2026 |
| Source / license | `github.com/ValeLang/Vale` (Apache-2.0 per LICENSE file, not re-checked); `github.com/valen-lang/Valen` |
| History | Started January 2013 as "VLang", then "GelLLVM" (after Gel, "the first language to offer constraint references"); memory model changed three times before being replaced |

Vale set out to be "fast, safe, and easy": a native language where you can write C++-style object graphs (back-pointers, observers, callbacks) without a borrow checker, a GC or reference counting, and still be memory-safe. Its answer was to let the owner free objects as in C++ and to check every other reference at run time with a generation number, then claw back the cost with compile-time tools. It shipped the first half and prototyped the second. In September 2026 the author started over with **Valen**, which keeps Vale's syntax, generics and linear types, replaces the memory model with a compile-time **group borrowing** checker, and calls Rust libraries directly through a patched `rustc`. Our primer's facts about this are correct ([memory.md, Corrections](memory.md#corrections-to-other-pages)).

## One representative program

**(real, guide Structs, "Higher RAII")**

```vale
#!DeriveStructDrop
struct Spaceship {
  name str;
  fuel int;
}

exported func main() {
  ship = Spaceship("Serenity", 2);     // owning reference
  println(ship.name);
  fuel = (ship).destroyShip(true);     // must be called: no automatic drop exists
  println("Fuel was {fuel}.")
}

func destroyShip(s Spaceship, print bool) int {
  [name, fuel] = s;                    // move-destructure frees ship
  if print {
    println("Destroyed {name}!");
  }
  return fuel;
}
```

```text
Destroyed Serenity!
Fuel was 2.
```

## Core ideas

### Generational references

Every heap object carries a generation number; every non-owning reference carries the number it saw. A dereference compares them and halts the program on mismatch. Owned values need no check. Details, generated checks and the shipped 32-bit variant: [memory.md §3](memory.md#3-who-frees-and-when).

```c
// (real, the author's explanation)
void __check(GenerationalReference genRef) {
  uint64_t currentGeneration = *(uint64_t*)((char*)genRef.alloc - 8);
  assert(genRef.rememberedGeneration == currentGeneration);
}
```

### Region borrowing with `pure`

A `pure` function cannot modify anything that existed before it was called, so the compiler treats its inputs as a frozen region and drops their checks. One keyword, no lifetime annotations. Prototype only: [memory.md §5](memory.md#5-aliasing-sharing-and-mutation).

```vale
// (real, regions benchmark)
pure func CellularAutomata<r' imm>(old_map &r'[][]bool) [][]bool { ... }
```

### Higher RAII

Withholding a struct's `drop` makes it linear: it must be passed to one of the functions allowed to destroy it, which may take arguments and return values. Used for transactions, promises, cache tokens: [memory.md §9](memory.md#9-resources-that-are-not-memory), [effects.md §4](effects.md#4-resources-and-must-call-protocols).

### Group borrowing (Valen)

References record the path of what they point at; a mutation invalidates references *into* what could have been destroyed, never references *to* the mutated object, so many mutable aliases are allowed and checked at compile time: [successor.md](successor.md).

```valen
// (real, Valen post)
func step(world &World, entity in world.entities[] mut) {
  entity.advance();
  let collision = world.get_collision_for_entity(entity);
  entity.resolve(collision);
}
```

## Trajectory, and why it stopped

| Year | Event (from the author's posts and README) |
| --- | --- |
| 2013 | Started as VLang / GelLLVM |
| 2020 | Announced with **constraint references**: each object counts references to it, and destroying an object with outstanding references halts ("Next Steps for Single Ownership and RAII", July 2020). Regions first sketched, for RC |
| Jan 2021 | **Generational references** replace constraint references; benchmark vs RC. **Hybrid-generational memory** (scope tethering + static analysis) published as a design |
| 2021–2022 | HGM abandoned: "I went through thirty two versions of it before giving up" (2026); in 2024 "thirty one (!) times without success" |
| 2022 | 0.2 released (May): Higher RAII, const generics, FFI, replayability prototype. Templates rebuilt as generics so regions could be added (July–September) |
| Nov 2022 | Five-part regions design published as "a preview" |
| 2023 | Regions prototype; "no observable overhead" on one program (July). 100,000 lines. Random generational references in the updated post |
| 2024 | Linear types essays; Rust interop experiments; the author notes he cannot promise timelines; sponsorships paused; last code commits May 2024 |
| Jul 2024–Dec 2025 | Works on Mojo; "Vale development had already slowed down long before this happened, largely because I felt Vale's design was more or less complete" |
| Aug 2025 | Publishes Nick Smith's group borrowing (designed for Mojo, not adopted there) |
| Sep–Oct 2026 | Valen announced: "switching Vale's memory safety model for the third time would really confuse people. First it was constraint references, then it was normal generational references, then it was probabilistic generational references + region borrowing" |

As a cautionary data point for ambitious memory-model research:

- **The run-time core shipped fast; every layer meant to remove its cost took years or failed.** Generational references worked in 2021. Hybrid-generational memory failed after more than thirty attempts; regions took three years to reach a prototype and required rewriting the type checker (templates to generics), which broke variadic tuples; inline data, isolates and concurrency were never built. The roadmap promised regions by summer 2023, inline data late 2023, concurrency early 2024, benchmarks early 2025.
- **The headline performance claims were never tested against other languages.** Every benchmark compares Vale's own modes on one or two programs, because inline data (needed for a fair comparison) never landed.
- **The safety story shifted.** The 2021 design never reused memory (deterministic detection); the 2023 design uses random 64-bit generations (probabilistic); the shipped default uses a 32-bit counter. The author's own discomfort: "it always kind of irked me that a generational reference would still sometimes halt your program."
- **Ecosystem, not memory safety, drove the restart.** Valen's first goal is calling Rust crates with generics; "Anyone trying to make a new mainstream language is completely insane, unless they're backed by a large corporation" (2024).
- **What survived** across all three models: single ownership, linear types/Higher RAII, and "a reference remembers what it points at" (first as a run-time generation, now as a compile-time path).

## What to take, as options

| Option | Cost |
| --- | --- |
| Single ownership + checked non-owning references for a native target without GC | A header word per allocation, a check per dereference, run-time halts, a probabilistic or memory-hungry guarantee |
| `pure` as one keyword that freezes all pre-existing data (also usable to cut RC traffic: −73% in one benchmark) | Region parameters in the type system, functions compiled twice; only prototyped |
| Linear structs by withholding `drop`; destroyers with parameters and results | Viral through containers and generics; needs an answer for panics |
| Group borrowing's "invalidate what could be destroyed, not what was touched" rule | Unpublished formally, unbenchmarked, closures unsupported, needs isolation of groups |
| Record-and-replay of FFI inputs for deterministic debugging | Requires no UB and no nondeterminism anywhere in the language |
| Mutability on the function signature (`mut(self)`) rather than on reference types | Callers must see every callee's mutation set; Valen's approach |

## What to leave, as options

| Vale choice | Why it may not fit a pure, verified language |
| --- | --- |
| Mutable aliasing as the default | Observable identity and mutation are what a pure semantics avoids; generational checks guard a model the new language may not have |
| Halting on a dangling reference | A verifier would rather prove absence than detect presence |
| Regions as an opt-in optimisation that "don't change the semantics" | Good for adoption; but it means the types promise nothing the prover could use |
| A whole-program `--region_override unsafe-fast` | Global switch, no per-site justification |

## Questions it raises

1. If the new language is pure, does it need any of Vale's machinery? Higher RAII (must-call linear values) and `pure`-style freezing apply to resources and to an in-place-update optimiser even without mutable aliasing.
2. Could generation checks serve as the *runtime* half of a proof: proved-live accesses compile to raw loads, unproved ones keep the check? Vale's elision by "known live" is a weak version of this.
3. Group borrowing tracks paths; dependent types can express paths directly. Is a path-indexed reference type a better fit for a dependently typed language than Rust lifetimes?
4. Linear types and unwinding: Vale exits on panic; the new language's effect handlers will abort and resume computations. What happens to a linear value in an aborted continuation?
5. Vale's restart was driven by ecosystem access. What is the new language's equivalent of "call Rust crates directly" (TypeScript/effect for Alchemy)?

## Pages

- [type-system.md](type-system.md): structs, sealed interfaces, concept functions, const generics, ownership kinds, regions as type parameters, Valen paths
- [metaprogramming.md](metaprogramming.md): const generics, spread, derived members, no reflection, Valen's `comptime` plan, scorecard
- [effects.md](effects.md): `pure`, `Result`, panics, Higher RAII for futures and messages, designed concurrency, perfect replayability
- [runtime.md](runtime.md): pipeline, targets, FFI, Valen's rustc integration
- [tooling.md](tooling.md): `valec`, modules, flags, releases, `Valen.toml`
- [memory.md](memory.md): the full memory model, with the six Rosetta tasks
- [successor.md](successor.md): Valen and group borrowing (extra page)

No `verification.md`: Vale has no proofs, contracts or verifier; [memory.md §14](memory.md#14-proofs-and-erasure) covers the little there is.

## Sources

All fetched 2026-12-20.

- [vale.dev](https://vale.dev/) and its source `github.com/Verdagon/Site` (guide, roadmap, linear-aliasing-model, memory-safe, download, comparisons).
- `github.com/ValeLang/Vale` README (archive note, history), compiler source; GitHub API (releases, commit dates).
- [verdagon.dev](https://verdagon.dev/) home page (biography, Mojo dates, Valen summary) and posts: [golden-spike-reviving-vale-valen](https://verdagon.dev/blog/golden-spike-reviving-vale-valen), [valen-group-borrowing](https://verdagon.dev/blog/valen-group-borrowing), [on-joining-mojo-compiler-team](https://verdagon.dev/blog/on-joining-mojo-compiler-team), [grimoire](https://verdagon.dev/grimoire/grimoire), [raii-next-steps](https://verdagon.dev/blog/raii-next-steps), [hybrid-generational-memory](https://verdagon.dev/blog/hybrid-generational-memory), [first-regions-prototype](https://verdagon.dev/blog/first-regions-prototype), [exploring-seamless-rust-interop-part-2](https://verdagon.dev/blog/exploring-seamless-rust-interop-part-2), [higher-raii-uses-linear-types](https://verdagon.dev/blog/higher-raii-uses-linear-types), and the rest listed on each page.
- `github.com/valen-lang/Valen` README and examples.
- Not watched: the author's talks (Developer Voices interview on linear types, 2019 Roguelike Celebration talk, 2024 LLVM conference talk on linear types); I relied on the written posts.
