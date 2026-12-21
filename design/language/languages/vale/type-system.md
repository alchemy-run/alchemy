# Vale: type system

Back to [overview](overview.md).

Vale is a statically typed, imperative language with local type inference, nominal structs and interfaces, generics with "concept function" constraints instead of traits, and const generics. Its distinctive part is that every reference type carries an **ownership** (owning, borrow, weak, shared), a **location** (inline or heap, design only), and a **region** (a type parameter saying which group of memory the data lives in, prototype only). There are no dependent or refinement types, no unions beyond sealed interfaces, and no literal types. The type system was rebuilt once (templates to generics, 2022), which broke variadic tuples and delayed regions. Valen, the successor, keeps the same surface types and adds **paths** to reference types ([§10](#10-valen-paths-in-reference-types), [successor.md](successor.md)).

All snippets are labelled **(real)** (copied or lightly abridged from a cited source) or **(sketch)**. Nothing was compiled for this page.

## 1. Values and data

A **struct** is mutable by default, nominal, and gets a generated constructor with the same name. **(real, guide Structs)**

```vale
struct Spaceship {
  name str;
  numWings int;
}
exported func main() {
  ship = Spaceship("Serenity", 2);
  set ship.name = "Raza";        // `set` mutates; `=` alone declares
  println(ship.name);
}
```

`imm` makes it deeply immutable; immutable structs may only contain immutable members, and get derived `println`, `str`, `hash`, `==`. **(real, compiler error humanizer)**

```text
Immutable struct ("Vec3") cannot have mutable member ("ship").
Immutable struct ("Vec3") cannot have varying member ("x").
```

(The template is real; the names are filled in by me.) A member may be `final` or `vary` (whether it can be reassigned), and the type AST tracks this as `VariabilityT`.

Tuples are structs with members named `0`, `1`, …: `tup = (5, true, 42); tup.0`. Variables are declared by `x = …` and reassigned by `set x = …`; 0.2 removed `let` and `let mut` ([on-removing-let-let-mut](https://verdagon.dev/blog/on-removing-let-let-mut)).

## 2. Numbers and text

| Type | Meaning | Source |
| --- | --- | --- |
| `int` | 32-bit signed ("Vale's `int` is 32 bits for compatibility and performance reasons") | guide Externs |
| `i64` | 64-bit signed, literal suffix `42i64` | guide Externs, blog code |
| `float` | Floating point (width not documented in the guide) | compiler tests (`printfloat.vale`) |
| `bool` | `int8_t` in C | guide Externs |
| `str` | Immutable string; in C `ValeStr` with `length` and null-terminated `chars` | guide Externs |

There is no decimal, big-integer or unsigned type in the guide. Overflow behaviour is not documented.

## 3. Algebraic data types: interfaces and sealed interfaces

Sum types are **sealed interfaces** with struct implementations. `Opt` and `Result` are defined this way in the builtins. **(real, `Frontend/Builtins/.../opt.vale`, abridged)**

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

Methods are free functions; `virtual` marks the dispatching parameter and `abstract func` declares the interface method; each implementation is an overload on the concrete struct. Note the `#!DeriveStructDrop` and hand-written `drop`s: an `Opt<T>` can be dropped only `where func drop(T)void`, so linear contents propagate.

**Open interfaces** (the default) can be implemented by any struct; the compiler also generates an **open interface constructor** that builds an anonymous implementation from lambdas. **(real, guide Interfaces)**

```vale
interface IShip {
  func launch(virtual ship &IShip);
}
exported func main() {
  x = IShip({ println("Launching!"); });
  x.launch();
}
```

Downcasting returns a `Result`. **(real, guide Interfaces)**

```vale
ship Ship = FireflyShip("Serenity");          // implicit upcast
fireflyShip = ship.as<FireflyShip>().expect();
```

| Feature | Status |
| --- | --- |
| `sealed interface` | Implemented and used by the builtins; the guide still lists it under "Planned Features" |
| Exhaustive `match` over a sealed interface, destructuring patterns in `match` | Planned (guide Patterns); roadmap "Match: in progress" |
| Sealed interface constructors, shortcalling (`foo((7))`) | Planned |
| Inline storage of a sealed interface (size of the largest case, like a Rust enum) | Planned |
| Variants (`(str|int)` produced by an `if`) and variant indexing `tup[1 + 1]` | Planned |

So in shipped Vale, every interface value is a heap object behind a pointer plus vtable, and the only case analysis is overloading on `virtual` parameters or `as<T>()`.

## 4. Unions and literals

There are no union types, no literal types, no structural record types. The planned "variants" would have been anonymous unions inferred from branches; the guide's example: **(real, guide Structs, Planned Features)**

```vale
exported func main() {
  a =
    if true { "hello" }
    else { 42 };        // a's type would be (str|int)
}
```

## 5. Generics, concept functions and const generics

Generic functions and structs are monomorphized. **(real, guide Generics)**

```vale
func longerShip<T>(a &T, b &T) &T {
  if (a.length() > b.length()) { return a; } else { return b; }
}
struct Flock<T> {
  ships List<T>;
}
```

Constraints are **concept functions**: the generic declares which functions must exist for its parameters, without any trait or `impl`. **(real, version-0.2 release notes)**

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
```

The same mechanism types closures: `func do<F>(callable &F) int where func(&F)int`. The author compares it to C++20 `requires requires`.

**Const generics** allow integers, booleans, strings, functions, mutability, ownership, location, variability and type lists as generic parameters. **(real, version-0.2 release notes)**

```vale
struct Vec<N Int, T> {
  elements [#N]T;
}
exported func main() {
  v = Vec<3, int>([#](3, 4, 5));
}
```

The **compile-time spread operator** `..` over a type list implemented tuples in the 0.2 standard library: **(real, const-generics-spread)**

```vale
struct Tup<T RefList> {
  _ ..T;
}
```

It no longer works on main. **(real, `Frontend/Builtins/.../tupN.vale`)**

```vale
// See TAVWG for what it would take to re-enable variadic tuples.
// struct Tup<T RefList> {
//  _ ..T;
// }
```

The 2022 move from C++-style templates (checked after substitution) to generics (checked before) was required by regions ("Generics are a Nightmare", making-regions-part-2) and cost these features. Tuples are now fixed builtins `tup0`…`tup2`.

## 6. Dependent and refinement types

None. There are no type-level computations beyond generic substitution and spread, no refinements, no contracts in the type system. Bounds checks are run-time.

## 7. Ownership kinds in types

Every reference in Vale's typed AST is a **coord**: ownership × region × kind. **(real, `TypingPass/.../types/types.scala`, abridged)**

```scala
sealed trait OwnershipT
case object ShareT extends OwnershipT   // shared immutable, refcounted or copied
case object OwnT extends OwnershipT     // the owning reference
case object BorrowT extends OwnershipT  // non-owning, generation-checked
case object WeakT extends OwnershipT    // weak, `&&`

sealed trait LocationT
case object InlineT extends LocationT   // "inl"
case object YonderT extends LocationT   // printed "heap"

case class RegionT()

case class CoordT(
  ownership: OwnershipT,
  // TODO(regions): Replace with an actual region.
  region: RegionT,
  kind: KindT)
```

| Surface | Coord | Notes |
| --- | --- | --- |
| `Spaceship` (mutable struct) | `OwnT` | Moves on assignment and argument passing |
| `&Spaceship` | `BorrowT` | Copyable, mutable, aliasable |
| `&&Spaceship` | `WeakT` | Only to `weakable` structs; `lock` gives `Opt<&T>` |
| `int`, `str`, `imm` structs | `ShareT` | The compiler asserts primitives are always `ShareT` |
| `^Spaceship` | heap location | Design only |
| `#!DeriveStructDrop` / `linear struct` | No automatic `drop` | Linearity is a property of the struct, not of a type constructor |

Release 0.2 simplified the surface: "There is no longer a readwrite-vs-readonly reference distinction. There is no longer a borrow-vs-pointer reference distinction" (download page), so `&T` is the only borrow form. The backend's own enum is finer: `OWN`, `MUTABLE_BORROW`, `IMMUTABLE_BORROW`, `MUTABLE_SHARE`, `IMMUTABLE_SHARE`, `WEAK` (`Backend/src/metal/types.h`); the immutable variants are what region borrowing turns references into. Generic parameters can range over ownership, so one function can be written for both `T` and `&T` (const-generics post). See [memory.md §6](memory.md#6-linearity-affinity-uniqueness-in-the-types).

## 8. Regions as type parameters

A **region marker** `r'` is a generic parameter naming a region; `&r'List<Ship>` is a reference into region `r`. A `pure` function is shorthand for region parameters. **(real, making-regions-part-2-generics)**

```vale
pure func SumList(list &List<int>) int { ... }
// the compiler sees:
func SumList<r' imm, x' rw>(list &r'List<r'int>) 'int {
  sum x'int = 0;
  ...
  return iso(sum);
}
```

`r' imm` is the frozen region of everything passed in; `x' rw` is the function's own mutable region; `'int` marks an **isolated** return (nothing inside points out, nothing outside points in), so the result can join the caller's region. A region may be named `ro` (read-only view) or `imm` (known immutable); a function taking `ro` is compiled twice, once for each case. Generic type parameters carry an implicit region: "The compiler assumes that the T in List<T> is in a different region." Structs can take region parameters: `struct Ship<x'> { dock &x'Dock; }` (design).

**Status:** the frontend parses region markers and the typing pass reduces them to "pure height" integers; the prototype compiled real programs (cellular automata, a tiny roguelike) in 2023. The roadmap's last entry says only "one [stage] left" to merge (July 2023). On main, `RegionT` is still a placeholder and several region tests are commented out. **(real, `PostParsingParametersTests.scala`)**

```scala
// test("Regioned pure function") {
//   val bork = compile("pure func main<r', t'>(ship &r'Spaceship) t'{ }")
```

Isolates (`'Cannon`), cells (`''Cannon`), one-way isolation, multi-region data (`List<x'Ship>`) and region-scoped data are design only.

## 9. Soundness and known holes

| Property | Status |
| --- | --- |
| Memory safety | By run-time generation checks, not by types; probabilistic in the shipped 32-bit mode ([memory.md §3](memory.md#generation-overflow)) |
| Purity of `pure` | Checked for parameters ("Parameter `x` should be readonly, because it's in a pure function."); whether closures, globals and externs are covered is unverified |
| Linearity | Enforced by the absence of a `drop`; a panic exits without destroying linear values; the author: "A determined programmer can get around this if they tried hard enough" |
| Exhaustiveness | No `match` yet, so not applicable |
| Formal semantics | None published |

## 10. Valen: paths in reference types

Valen's references carry a **path** saying where they point, and mutability moves from reference types to function signatures. **(real, valen-group-borrowing)**

```valen
func push<T>(self &Vec<T>) mut(self) { ... }          // mut is an effect of the function
func step(world &World, entity in world.entities[] mut) { ... }
// entity's type: &Entity in world.entities[]
```

Path segments are `.field`, `[]` (collection elements) and `.Variant` (enum case); `in self...` is a **wildcard descendant path**. Valen also adds `class` for reference-counted types (design) and imports Rust types and traits directly (`import rust.std.vec.Vec;`), letting a Valen struct `impl` a Rust trait. See [successor.md](successor.md).

## Sources

All fetched 2026-12-20.

- vale.dev guide (site source `github.com/Verdagon/Site`): Structs, References, Functions, Interfaces, Generics, Patterns, Regions, Externs, Collections; roadmap.
- Vale compiler (`github.com/ValeLang/Vale`, main): `Frontend/Builtins/src/dev/vale/resources/{opt,result,tupN}.vale`, `TypingPass/src/dev/vale/typing/types/types.scala`, `CompilerErrorHumanizer.scala`, `PostParsingPass/test/.../PostParsingParametersTests.scala`, `Backend/src/metal/types.h`, `Utils/src/dev/vale/Keywords.scala`.
- verdagon.dev: [version-0.2-released](https://verdagon.dev/blog/version-0.2-released) (concept functions, const generics, Higher RAII syntax), [const-generics-spread](https://verdagon.dev/blog/const-generics-spread), [concept-functions](https://verdagon.dev/blog/concept-functions), [making-regions-part-1-human-factor](https://verdagon.dev/blog/making-regions-part-1-human-factor), [making-regions-part-2-generics](https://verdagon.dev/blog/making-regions-part-2-generics), [zero-cost-borrowing-regions-overview](https://verdagon.dev/blog/zero-cost-borrowing-regions-overview), [on-removing-let-let-mut](https://verdagon.dev/blog/on-removing-let-let-mut), [valen-group-borrowing](https://verdagon.dev/blog/valen-group-borrowing).
