# Flix: type system

Flix's type system is Hindley–Milner (the inference-complete core of ML and Haskell) extended in several directions at once: traits (type classes) with higher kinds, associated types and associated effects; row-polymorphic extensible records; row-typed Datalog programs; and **type-level Boolean formulas**, which carry effects, region read/write sets, experimental phantom Booleans, and the index of **restrictable variants** (enums indexed by the set of cases that may be present). Top-level definitions must have signatures; everything inside a function is inferred. It deliberately has no null, no subtyping, no implicit coercions and no overloading outside traits. It has no dependent types, no refinement types, no literal or union types, and nothing about ownership or linearity. Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from the cited source, **(sketch)** when written for this page and not compiled.

---

## 1. Values and data

### Primitives

**(real, book `primitive-types.md`)**

| Type         | Syntax                                   | Description                       |
|--------------|------------------------------------------|-----------------------------------|
| Unit         | `()`                                     | The unit value.                   |
| Bool         | `true`, `false`                          | A boolean value.                  |
| Char         | `'a'`, `'b'`, `'c'`                      | A character value.                |
| Float32      | `0.0f32`, `21.42f32`, `-21.42f32`        | A 32-bit floating point integer.  |
| Float64      | `0.0f64`, `21.42f64`, `-21.42f64`        | A 64-bit floating point integer.  |
| Int8         | `0i8`, `1i8`, `-1i8`, `127i8`, `-128i8`  | A signed 8-bit integer.           |
| Int16        | `0i16`, `123i16`, `-123i16`              | A signed 16-bit integer.          |
| Int32        | `0i32`, `123i32`, `-123i32`              | A signed 32-bit integer.          |
| Int64        | `0i64`, `123i64`, `-123i64`              | A signed 64-bit integer.          |
| String       | `"hello"`, `"world"`                     | A string value.                   |
| BigInt       | `0ii`, `123ii`, `-123ii`                 | An arbitrary precision integer.   |
| BigDecimal   | `0.0ff`, `123.45ff`, `-123.45ff`         | An arbitrary precision decimal.   |

Numbers are JVM numbers: signed only (no unsigned types), IEEE floats, and `BigInt`/`BigDecimal` from `java.math`. Integer literals default to `Int32` and float literals to `Float64`. Two choices stand out. "Controversial: Flix defines division by zero to equal zero" (`docs/DIDYOUKNOW.md`), which the FAQ defends with Pony's precedent. And "Integers and floating-point are never truncated or promoted" (principle 22): there are no implicit numeric conversions, not even widening. Overflow behavior is not documented in the book; since `Int32` compiles to a JVM `int`, it presumably wraps (unverified).

### Text

`Char` is "a single UTF-16 code unit" (book `primitive-types.md`, footnote), and Flix and Java "strings are the same" (`java.lang.String`). String interpolation `"${e}"` calls the `ToString` trait. A `regex"…"` literal builds a `Regex`. There is no string-literal type.

### Collections

Immutable `List`, `Chain` (O(1) append), `Vector` (contiguous, O(1) index), `Set` and `Map` (balanced trees; keys need `Order`), `Nel`, `Nec`, `MultiMap`; mutable, region-scoped `Array`, `MutList`, `MutSet`, `MutMap`, `MutDeque`, `MutHashMap`, `MutHashSet` ([effects](effects.md#9-regions-and-heap-effects)). Literals are syntactic sugar: `Set#{1, 2, 3}` is `Set.insert(3, Set.insert(2, Set.insert(1, Set.empty())))`.

## 2. Algebraic data types

`enum` declares sums of products; matches must be exhaustive ("It is a compile-time error if a pattern match is non-exhaustive"). **(real, book `enums.md`)**

```flix
enum Shape {
    case Circle(Int32),
    case Square(Int32),
    case Rectangle(Int32, Int32)
}

enum Result[e, t] {
    case Ok(t),
    case Err(e)
}

enum USD(Int32)          // singleton enum shorthand
```

`let` patterns must also be exhaustive (`let Some(x) = …` is rejected). Shadowing and unused variables are compile errors (book `redundancy.md`). Derivation with `with Eq, Order, ToString, Hash, Coerce` is built in ([metaprogramming](metaprogramming.md#derivation)).

## 3. Records and row polymorphism

Records are structural, immutable, and **row-polymorphic**: a type variable of kind `RecordRow` stands for "any other labels". **(real, book `records.md`)**

```flix
def f(r: {x = Int32, y = Int32}): Int32 = r#x + r#y          // closed: exactly x and y
def g(r: {x = Int32, y = Int32 | s}): Int32 = r#x + r#y      // open: at least x and y

let p1 = { x = 1, y = 2 };
let p2 = { x = 3 | p1 };        // update an existing label
let p3 = { +z = 3 | p1 };       // extend with a new label
let p4 = { -y | p1 };           // restrict: remove a label
```

Named arguments are records: every argument except the subject (the last) is a singleton record, so `String.contains(substr = "foo", "bar")` cannot be called with swapped arguments (principle 36, "Non-Commutative Functions"; 66 of 2,600 stdlib functions used it in 2022).

Records cannot have trait instances: `instance Eq[{fstName = String, lstName = String}]` is "Complex type … in instance declaration" (E1952, book `common-problems.md`); the advice is to wrap the record in an enum. There are no mapped types over records: a function cannot compute `{x = Option[Int32], …}` from `{x = Int32, …}` ([metaprogramming](metaprogramming.md#scorecard)).

## 4. Unions, literals, and restrictable variants

Flix has no union types (`A | B`), no literal or singleton types (`"GET"`, `42`), and no subtyping between enum cases. Each `enum` is a nominal, closed sum.

The research answer to "a function that accepts only some cases" is **restrictable variants** (Madsen, Starup, Lutze, ECOOP 2023): an enum indexed by a type-level set formula over its case names, matched with non-exhaustive `choose` and structure-preserving `choose*`. **(real, ECOOP 2023 paper, Examples 2–5, abridged)**

```flix
enum Expr[s] {
    case Var(Int32)
    case Cst(Bool)
    case Not(Expr[s])
    case Or(Expr[s], Expr[s])
    case And(Expr[s], Expr[s])
    case Xor(Expr[s], Expr[s])
}

def eval(e: Expr[~Var]): Bool =
    choose e {
        // Var case omitted: We can only evaluate closed terms.
        case Cst(b) => b
        case Not(x) => not eval(x)
        case Or(x, y) => eval(x) or eval(y)
        case And(x, y) => eval(x) and eval(y)
        case Xor(x, y) => eval(x) != eval(y)
    }

def simplify(e: Expr[s]): Expr[(s - Xor) + {Not, And, Or}] = ...   // with choose*
```

The paper: `simplify >> eval` "is inferred to have the type `Expr[s−Var] → Bool`". In the 2026 compiler the keywords `restrictable`, `choose`, `choose*` and `open_variant` exist and test files use them (`main/test/flix/Test.Exp.Choose.Simple.flix`, marked `@CompileTest`), but the book does not document the feature. **(real, `Test.Exp.Choose.Simple.flix`)**

```flix
restrictable enum Expr[s] {
    case Cst, Var, Not, And, Or, Xor
}

pub def testChoose03(): Bool = {
    let cstOrVar = if (true) open_variant Expr.Cst else open_variant Expr.Var;
    choose cstOrVar {
        case Expr.Cst => true
        case Expr.Var => false
    }
}
```

This is the closest Flix comes to TypeScript's narrowing of a discriminated union: the set of possible tags is a type, computed with the same Boolean algebra as effects. It is a subset of TypeScript's power (no literal fields, no structural matching on shapes) but fully inferred.

## 5. Traits

Traits are Haskell-98-style type classes with Flix restrictions. **(real, book `traits.md`)**

```flix
trait Equatable[t] {
    pub def equals(x: t, y: t): Bool
}

instance Equatable[Option[t]] with Equatable[t] {
    pub def equals(x: Option[t], y: Option[t]): Bool =
        match (x, y) {
            case (None, None)         => true
            case (Some(v1), Some(v2)) => Equatable.equals(v1, v2)
            case _                    => false
        }
}
```

The rules, each enforced by an error (book `traits.md`):

| Rule | Error |
| --- | --- |
| Exactly one type parameter; every signature mentions it | E9736 "Unexpected signature 'numberOfGiraffes' which does not mention the type variable 'a'" |
| An instance is a type constructor applied to distinct variables (`List[a]`, not `List[Int32]`) | E1952 "Complex type 'List[Int32]' in instance declaration" |
| No overlapping instances | E3178 "Overlapping instances of 'Equatable' for type 'List'" |
| `sealed` traits only implemented in their module | E1467 "Trait 'Zoo.Animal' is sealed from the module 'Lake'" |
| Overriding a default requires `redef` | (principle) "no dangling overrides" |

Multi-parameter classes are replaced by **associated types**. **(real, book `associated-types.md`)**

```flix
trait Addable[t] {
    type Rhs = t  // Associated type with default type.
    pub def add(x: t, y: Addable.Rhs[t]): t
}

instance Addable[Set[a]] with Order[a] {
    type Rhs = a
    pub def add(s: Set[a], x: a): Set[a] = Set.insert(x, s)
}

def sum(c: t): Int32 with Collection[t] where Collection.Elm[t] ~ Int32 =
    Collection.toList(c) |> List.sum
```

`where Collection.Elm[t] ~ Int32` is a **type equality constraint**. Associated effects (`type Aef: Eff`) work the same way for effects ([effects](effects.md#7-associated-effects)). The stdlib enforces purity of `Eq.eq`, `Order.compare` and `Hash.hash` through their signatures ("the Flix type and effect system enforces that equality and ordering functions must be pure", `DIDYOUKNOW.md`).

Laws: the website says "Every type class must specify a collection of laws … Laws are not checked by the compiler – that is an undecidable problem". The 2026 lexer has no `law` keyword, so laws are documentation only ([verification](verification.md)).

## 6. Kinds and higher-kinded types

**(real, book `higher-kinded-types.md`)**

```flix
trait Functor[m: Type -> Type] {
    pub def map(f: a -> b \ ef, x: m[a]): m[b] \ ef
}
```

The kinds in use: `Type`, `RecordRow`, `SchemaRow` (Datalog rows), `Eff`, `Region` (since 0.82), `Bool` (type-level Booleans), and arrows between them (`Read: Region -> Eff`). Kinds are inferred except on non-`Type` parameters of enums, aliases and traits. Mixing them is an error with an explanation. **(real, book `common-problems.md`)**

```
-- Kind Error [E3435] -------------------------------------------- src/Main.flix

>> Unexpected kind: expected an effect but found a type.

2 |     case A(a -> b \ ef)
                        ^^
                        expected an effect, not a type
```

## 7. Type-level computation: Boolean formulas

The only type-level computation is Boolean (and set) algebra. Types of kind `Bool` are formulas, and two such types are equal when the formulas are equivalent. **(real, book `type-level-programming.md`, "experimental. Do not use in production")**

```flix
enum Person[_isAlive: Bool] {
    case P({name = String, age = Int32})
}

type alias Alive  = true
type alias Undead = false

def bite(p: Person[Alive]): Person[Undead] = ...

def offspring(p1: Person[isAlive1], p2: Person[isAlive2]): Person[isAlive1 and isAlive2] = ...
```

```
-- Type Error [E7685] -------------------------------------------- src/Main.flix

>> Unexpected argument: expected 'Person[Alive]', got 'Person[false]'.

69 |     bite(p);
              ^
              unexpected argument type
```

The book's framing: "While type-level Boolean formulas are not as expressive as general refinement types or dependent types they support complete type inference and parametric polymorphism." Associated types give a second, open-ended form of type-level functions (`Collection.Elm[t]`), resolved by instance lookup.

The **relational nullable types** paper (Madsen & van de Pol, OOPSLA 2021) uses the same machinery for nullability (`τ ? η`, where `η` is a Boolean meaning "may be null"), with a `choose` construct over several nullable values. I found no trace of it in the 2026 book; Java `null` is handled at the boundary instead (§9).

## 8. Dependent and refinement types

None. The website lists refinement types as future work: "In Flix, in the future, we want to take this a step further, and allow refinement of some types … that it must fall within a range, e.g. [0-99]. in progress" (`principles.astro`). The nearest substitutes are type-level Booleans (§7), restrictable variants (§4) and `@Terminates` structural recursion checks ([verification](verification.md)).

## 9. No null, no subtyping, no coercions

**No null** (principle 24): absence is `Option`. Java can still produce `null`: `Array.empty(rc, n)` of a reference type is filled with JVM defaults, "The default value for reference types are `null`. So be careful! Flix does not have a `null` value, but one can be indirectly introduced by reading from improperly initialized arrays which can lead to `NullPointerException`s" (book `arrays.md`). Java return values are checked with `jvm::Null.toOption`.

**No subtyping.** Even Java's: `String` is not an `Object` until upcast explicitly. **(real, book `checked-casts.md`)**

```flix
let _: Object       = checked_cast("Hello World");
let _: CharSequence = checked_cast("Hello World");
let _: String       = checked_cast(null);
```

`checked_cast` is verified at compile time; `unchecked_cast(e as T)` is not ("can fail at runtime"). The only subtyping-like relation in Flix is on effects (abstraction-site sub-effecting, [effects](effects.md#sub-effecting)). The `CHECKCAST-INVARIANT.md` design note relies on this: "Since Flix has no subtyping, all Var references to the same symbol have the same type."

**No implicit coercions** (principle 22), but principled overloading through traits: `println(x: a) with ToString[a]`, which the 2022 paper calls a "structured and predictable 'implicit coercion'" that "has snuck in using the backdoor".

**No unprincipled overloading** (principle 25): `Map.filter` and `Map.filterWithKey`, not one overloaded name. The dot is now overloaded for Java methods and record labels; the CC 2025 paper "Overloading the Dot" (Tan & Madsen) addresses that (not read).

## 10. Ownership, linearity, uniqueness

None. Values are freely duplicable and droppable; mutable memory is controlled by regions and effects, not by ownership. See [memory](memory.md#6-linearity-affinity-uniqueness-in-the-types).

## 11. Inference

Principle 7, "Complete Local Type Inference": "all top-level functions must have type signatures, but within a function no type annotations are ever required; not for nested functions nor for lambdas." The stated reasons: documentation, blame assignment, parallel type checking. Type parameters can be elided (`def map(f: a -> b, l: List[a]): List[b]`), and kinds are inferred. Ambiguity appears with unconstrained type variables. **(real, book `common-problems.md`)**

```
-- Type Error [E7249] -------------------------------------------- src/Main.flix

>> ToString is not defined on t0. Define or derive an instance of ToString.

3 |     println(l)
        ^^^^^^^^^^
        missing ToString instance
```

Inference runs on a constraint solver (`ConstraintSolver2`) that alternates syntactic unification of types and regions with set unification of effects until a fixed point (`docs/HEAP-EFFECT-INFERENCE.typ`). Its performance has been a recurring theme: 0.80 and 0.81 (November 2026) both list "Significantly improved performance of type and effect inference".

## 12. Soundness and known holes

`docs/DIDYOUKNOW.md` claims: "the Flix type and effect system is sound, i.e. if a program type checks then a type error cannot occur at run-time. If an expression is pure then it cannot have a side-effect." The calculi behind it have progress and preservation proofs (ICFP 2023 `λ∁` on paper; OOPSLA 2025 System F<:B in Rocq). The implementation has explicit escape hatches:

| Hole | Effect |
| --- | --- |
| `unchecked_cast(e as T)` | Arbitrary type casts; `ClassCastException` at run time |
| `unchecked_cast(e as _ \ {})` | Removes effects: "Never cast effectful expressions to pure. You have been warned." |
| `unsafe IO { … }` | Treats Java code as pure; "Doing so breaks the type and effect system which can lead to incorrect compiler optimizations" |
| Uninitialized arrays | Reintroduce `null` |
| Java interop | Exceptions, `null`, mutation outside regions (but typed `IO`) |
| `Debug.dprintln` | Prints from pure code; the `Debug` effect is dropped at the function boundary |

The first three are forbidden in dependencies built in `plain` or `paranoid` security contexts ([effects](effects.md#11-effects-as-a-security-boundary-for-dependencies)), which turns the soundness claim into a per-package property.

## Options for a new language

| Option | Gain | Cost |
| --- | --- | --- |
| One Boolean/set algebra reused for effects, regions, variant tags, phantom flags | One unifier, complete inference for several features | Weaker than dependent types; formulas in error messages |
| Restrictable variants | Partial matches checked statically; structure-preserving maps | Undocumented in Flix 2026; a separate construct from ordinary `match` |
| Records as named arguments with subject-last | Safe argument order, pipelines keep working | Records cannot have instances |
| Signatures required at top level, inference inside | Good errors, parallel checking | More annotation than ML; less than TypeScript in practice |
| No subtyping anywhere except effects | Simple, predictable inference | Java (and JavaScript) interop needs explicit casts |

## Sources

- Book (`https://github.com/flix/book`, read in full): `primitive-types.md`, `enums.md`, `records.md`, `pattern-matching.md`, `traits.md`, `essential-traits.md`, `automatic-derivation.md`, `associated-types.md`, `associated-effects.md`, `higher-kinded-types.md`, `type-level-programming.md`, `checked-casts.md`, `unchecked-casts.md`, `arrays.md`, `common-problems.md`, `redundancy.md`, `type-ascriptions.md`
- Compiler repository (`https://github.com/flix/flix`, `872d75c`): `docs/DIDYOUKNOW.md`, `docs/CHECKCAST-INVARIANT.md`, `docs/HEAP-EFFECT-INFERENCE.typ`, `docs/CHANGELOG.md`, `main/test/flix/Test.Exp.Choose*.flix`, `language/phase/Lexer.scala` (keywords)
- Website `principles.astro` (refinement types "in progress", laws): https://github.com/flix/flix.dev
- Madsen, Starup, Lutze, "Restrictable Variants", ECOOP 2023: https://doi.org/10.4230/LIPIcs.ECOOP.2023.17 (§1–2 read, type system skimmed)
- Madsen & van de Pol, "Relational Nullable Types with Boolean Unification", OOPSLA 2021 (author PDF from `flix/flix.dev` repo history): abstract and introduction read
- Madsen, "The Principles of the Flix Programming Language", Onward! 2022 (principles 7, 22, 24, 25, 36)
- Lee, Starup, Lhoták, Madsen, "Qualified Types with Boolean Algebras", OOPSLA 2025 (Rocq formalization)
- Not read: Tan & Madsen, "Overloading the Dot", CC 2025, https://doi.org/10.1145/3708493.3712684
