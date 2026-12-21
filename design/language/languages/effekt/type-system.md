# Effekt: type system

Effekt's type system is small and ML-like on the value side (nominal algebraic data types, records, parametric polymorphism including higher-rank, existential type parameters on constructors and operations) and unusual on the computation side: types are split into **value types** (first-class) and **block types** (second-class functions, interfaces, regions), and a block becomes a value only by **boxing**, which records its **capture set** in the type (`(Int) => Unit at {io, r}`). Effect sets (`/ {Exc}`) sit on block types and statements. There are no type classes (overloading and name-based implicit parameters instead), no subtyping on value types (removed in v0.56.0), no union, intersection or literal types, and no dependent or refinement types. The core calculus, System C, is mechanized in Coq. Back to [overview](overview.md). Effects and capture sets are treated in depth on [effects](effects.md).

Snippets are **(real)** when copied or lightly abridged from a cited source and **(sketch)** when written for this page and not compiled. Compiler `main` at `7a76a63` (2026-12-17), release v0.89.0.

---

## 1. Values and data

Built-in value types are `Unit`, `Bool`, `Int`, `Double`, `String`, `Char`, `Byte`, plus `Any` (top) and `Nothing` (bottom). **(real, compiler `symbols/builtins.scala`)**

```scala
val rootTypes: Map[String, TypeSymbol] = Map(
  "Unit" -> UnitSymbol,
  "Bool" -> BooleanSymbol,
  "Int" -> IntSymbol,
  "Double" -> DoubleSymbol,
  "String" -> StringSymbol,
  "Char" -> CharSymbol,
  "Byte" -> ByteSymbol,
  "Any" -> TopSymbol,
  "Nothing" -> BottomSymbol,
  "IO" -> IOSymbol,
  "Region" -> RegionSymbol
)
```

Everything else (lists, options, tuples) is defined in the standard library. Values are immutable, compared structurally where an equality is provided, and have no identity.

## 2. Numbers and text

`Int`'s meaning depends on the backend, and the stdlib says so. **(real, stdlib `effekt.effekt`)**

```effekt
// Numeric representations in the backends:
// LLVM: int64_t (64-bit integer)
// JS: 64-bit floating-point (64-bit IEEE 754)
// Chez: 64-bit integer

extern def infixPlus(x: Int, y: Int) at {}: Int =
  js "(${x} + ${y})"
  chez "(fx+ ${x} ${y})"
  llvm "%z = add  %Int ${x}, ${y} ret %Int %z"

/// Truncating signed integer division (quotient rounded towards zero)
extern def infixSlash(x: Int, y: Int) at {}: Int =
  js "Math.trunc(${x} / ${y})"
  chez "(int-quotient ${x} ${y})"
  llvm "%z = sdiv %Int ${x}, ${y} ret %Int %z"
```

So `Int` wraps at 2^63 on LLVM and silently loses precision past 2^53 on JS. Release v0.76.0 had to fix division to agree across backends ("Make integer division truncate towards zero"), and v0.84.0 added Euclidean `div`/`mod`. There are no fixed-width or unsigned integer types except `Byte` and the C-FFI types (`C::Int32`, `C::UInt64`, …). `Double` is IEEE 754. `String` is UTF-8 on LLVM (byte arrays), JS strings on JS; `Char` is a code point (`i64` on LLVM). String interpolation is typed through effects ([metaprogramming](metaprogramming.md#string-interpolation-as-effects)).

## 3. Algebraic data types and records

Nominal sums with named fields, matched exhaustively; records are single-constructor types with field accessors. **(real, tour "Datatypes" and "Records")**

```effekt
type FileSystem {
  File(name: String, content: String)
  Directory(name: String, children: List[FileSystem])
}

def containsFile(fs: FileSystem, name: String): Bool =
  fs match {
    case File(name1, _) and name1 == name => true
    case Directory(_, children) =>
      children.any { c => containsFile(c, name) }
  } else { false }

record Vec2d(x: Int, y: Int)
val vec: Vec2d = Vec2d(1, 2)
val Vec2d(a, b) = vec      // irrefutable pattern in val
```

Pattern guards use `and`, `is` matches inside conditions (`if (file is File(name, content))`, `while (d is Directory(_, children) and …)`), and there is an exhaustivity checker. Variants' fields cannot be selected directly ("since it might fail"). There are no GADTs (constructors cannot refine the type's parameters) and no structural records: two records with identical fields are different types.

**Existential type parameters** on constructors: a type parameter of a constructor that is not a parameter of its type is existential. **(real, `examples/pos/exists.effekt`)**

```effekt
type Exists {
  Op[Z](el: Z, combine: (Z, Z) => Z at {}, show: Z => String at {})
}

def combineAndPrint(op: Exists): Unit = op match {
  case Op(el, combine, show) => println(show(combine(el, el)))
}
```

Note the boxed function fields with explicit empty capture sets: a function can be stored in data only as a boxed value.

## 4. Unions and literals

None. There are no union or intersection types, no singleton/literal types (`"GET"` as a type), no row-polymorphic records, and no type-level strings. The closest substitutes are ADTs and the extensible structure of effect sets. Effect sets are sets (`effect Bar = { Foo, Foo }` is `{Foo}`), which is the only set-like type-level structure.

Compared with TypeScript: everything TypeScript expresses with string-literal unions and discriminated unions is an ADT in Effekt, and everything expressed with mapped or conditional types has no counterpart.

## 5. Functions, blocks and boxed types

Value parameters are written in parentheses, block parameters in braces, and a function type has both lists. **(real, tour "Computations")**

```effekt
def myMap[A, B](xs: List[A]) { f: A => B }: List[B] =
  xs match {
    case Nil() => Nil()
    case Cons(x, xs) => Cons(f(x), myMap(xs) { f })
  }
// expanded: myMap[A, B](xs: List[A]) { f: A => B / {} }: List[B] / {}
```

The type grammar, from the source AST. **(real, compiler `source/Tree.scala`)**

```scala
case class BoxedType(tpe: BlockType, capt: CaptureSet, span: Span) extends Type
case class FunctionType(tparams: Many[Id], vparams: Many[ValueType], bparams: Many[(Maybe[IdDef], BlockType)], result: ValueType, effects: Effects, span: Span) extends Type
case class Effectful(tpe: ValueType, eff: Effects, span: Span) extends Type
```

| Form | Kind | Example |
| --- | --- | --- |
| Value type | first-class | `Int`, `List[A]`, `(A => B at {io})` |
| Function (block) type | second-class | `[A](A) { A => A } => A / {Eff[A]}` |
| Interface type | second-class | `Counter`, `Exception[E]` |
| Region | second-class | `Region` |
| Boxed type | first-class | `σ at {c1, c2}` |
| Effectful result | — | `T / {E1, E2}` |

Block parameters can be named in a function type so the return type can mention them (§8). Functions are never curried.

## 6. Generics, higher-rank, and no type classes

Type parameters range over value types only ("values of type X cannot silently close over capabilities", ECB §5.1). Higher-rank block types are allowed. **(real, `examples/pos/higher_rank_polymorphism.effekt`)**

```effekt
def len[A](l: List[A]) { f: [B](List[B]) => Int }: Int =
    f(l)

def higherRankBlockArg { f: [A](A){ A => A } => A }: Unit =
    println(f(42) { a => a })
```

There are no type classes or traits. Ad-hoc polymorphism comes from two mechanisms.

**Overloading** by type, resolved with "flow-based variational type-checking" (Beneš and Brachthäuser, OOPSLA 2025): "we present an approach to overload resolution that combines insights from variational type checking and algebraic subtyping … representing them as choices." The 2025–2026 releases show this replacing backtracking in the typer (v0.85.0 "Typer: Distinguish between overloading failure kinds", v0.87.0 "Typer: resolve overloads and capabilities using the same machinery").

**Name-based implicit parameters** (v0.68.0): a `?`-prefixed parameter is filled at the call site with a binding of the same name and type, recursively. **(real, tour "Name-based implicits")**

```effekt
def mySort2[A](x: List[A]){ ?compare: (A, A) => Ordering }: List[A] = …

def compare[A](x: Option[A], y: Option[A]){ ?compare: (A,A) => Ordering }: Ordering = …

mySort2([Some(12), None(), Some(2)])
// expands to: mySort2([Some(12), None(), Some(2)]){ (x,y) => compare(x, y){ (u, v) => compare(u, v) } }
```

This is close to Koka's implicit parameters ([Koka type system](../koka/type-system.md)) and achieves type-class-like dispatch for `show`, `compare`, `repr` without a class declaration. Special names get compiler values: `?sourcePosition: SourcePosition` and `?callId: Int`.

## 7. Effect sets and capture sets

Two different set-valued annotations. **Effect sets** (`/ {E}`) on a statement or block type list the capabilities the caller must supply. **Capture sets** (`at {c}`) on a boxed type list the capabilities, regions and resources the value closes over. **(real, ECB Fig. 1, transcribed)**

```text
Value Types   τ ::= Int | Boolean | ... | σ at C
Block Types   σ ::= (τi, fj : σj) → τ
Capabilities  C ::= ∅ | {f} | C ∪ C
Environments  Γ ::= ∅ | Γ, x : τ | Γ, f :* σ (tracked) | Γ, f :C σ (transparent)
```

The key idea is in the environment: a block variable is either **tracked** (a capability; using it adds its own name to the requirement) or **transparent** (a defined block; using it adds the capabilities it was checked under, and never appears in a type). Boxing reifies the requirement into the value's type: `Γ ⊢ b : σ | C  ⟹  Γ ⊢ box b : σ at C`. Unboxing re-imposes it. Neither effect sets nor capture sets have variables in the source language; capture polymorphism comes from block parameters (§8). Effect aliases name effect sets; type aliases name value types.

## 8. Dependent and refinement types

There are no dependent types and no refinement types. The one dependency is on block parameters inside capture sets, which the ECB paper calls "a limited form of term dependent types". **(real, ECB §3.2.3 and §4.1.4)**

```effekt
def repeater { f: () => Unit }: Int => Unit at { f } {
  return box { n => repeat(n) { f } }
}
```

> "Block types add a limited form of term dependency to System C. One example is a capability-polymorphic identity function: `{ (f : σ) ⇒ return box f }`. Here, the term-level boxing is reflected in the return type of `(f : σ) → σ at {f}`, which mentions `f`."

At application, the block argument's capability set is substituted for the parameter name (rule App: `τ[fj ↦ Cj]`). This is the same shape as Scala 3's capture sets mentioning parameters (`() ->{f} Unit`), and it is all that "dependent" means here.

## 9. Subtyping

Value types have no subtyping since v0.56.0 ("Disable subtyping, introduce coercions, and type check core"). Capability sets are ordered by inclusion (sub-effecting on blocks and statements, rules BSub and SSub), and the implementation defers that check to `box` sites: "we simply defer all applications of subsumption to one rule: BoxIntro" (ECB §5.3). `Nothing` is used as the result of aborting operations (`def throw(msg: String): Nothing`) and is eliminated by an empty match (`do raise(e, msg) match {}`).

## 10. Ownership and linearity in the types

None. No linear, affine or unique types; no lifetimes; no borrows. What the types do track is *scope*: second-class blocks cannot escape, and capture sets say where a boxed value may be used. That rules out use-after-scope of handlers and regions, not double use. See [memory §6](memory.md#6-linearity-affinity-uniqueness-in-the-types).

## 11. Inference

Local, bidirectional-style inference with unification: parameter types must be annotated, return types of non-recursive functions are inferred, effect sets and capture sets are inferred. **(real, tour "Functions")**

> "Since `fib` is a recursive function, you need to explicitly annotate its return type. Parameters like `n` always need to be annotated with their type."

Boxing used to be inferred and is now always explicit (v0.48.0 "Never perform box inference"; v0.50.0 "Reintroduce explicit 'unbox' for didactic use"; unboxing is still inserted automatically). The ECB paper reports that capture-set inference for continuations is not fully algorithmic: annotating `k` with a fresh variable can produce "cyclic constraints that would require fixed point computation to be solved … we leave solving the constraints in the general case to future work." Error messages name the mismatch and give help lines. **(real, `examples/neg/blocks_in_value_pos.check`)**

```text
[error] examples/neg/blocks_in_value_pos.effekt:7:12: Expected type [typer]
  Unit
but got type
  () => Unit / { MyPrint } at ?C
7      resume(box prog);
              ^^^^^^^^
```

`?C` is an unsolved capture-set variable, which surfaces in errors even though users cannot write one.

## 12. Soundness and known holes

| Item | Status |
| --- | --- |
| System C (core with boxes, handlers, regions, value-type polymorphism): progress, preservation, effect safety | Mechanized in Coq (OOPSLA 2022 artifact) |
| System Ξ (no boxes) | Paper proofs (OOPSLA 2020); not read |
| Surface-to-Core translation | Not proved; Core is type-checked only behind a debug flag since v0.57.0 ("Experiment: hide core type checking behind debug flag") |
| Bidirectional and higher-order operations let a resumption depend on a handler not in its capture set, failing at run time with `Prompt not found` | **Open**: [effekt#1176](https://github.com/effekt-lang/effekt/issues/1176) |
| Extern definitions declare their own captures; wrong declarations break the guarantees | By design; v0.85.0 fixed "dishonest captures" in the stdlib |
| `Int` semantics differ by backend | By design (stdlib comment) |
| Holes `<>` type-check and panic when reached | By design |

## 13. Comparison with TypeScript

| TypeScript | Effekt |
| --- | --- |
| Structural object types | Nominal records and ADTs |
| `"a" \| "b"` literal unions, narrowing | ADTs with exhaustive match |
| Mapped and conditional types | None |
| Type classes via structural interfaces | Overloading + `?implicit` parameters |
| `unknown`/`any` escape | `Any` top type; no cast operator was found in the parser or stdlib |
| Effects in `Effect<A, E, R>` | Effect sets on statements; capture sets on boxed functions |
| `R` as a capability set (effect-ts) | Capture sets play the same role for first-class closures, inferred, with scoped removal by handlers |

The last row is the relevant one for Alchemy: effect-ts's `R` is a set of services the context must provide (see [TypeScript/effect](../typescript-effect/overview.md)), which is exactly Effekt's reading of an effect set; Effekt adds the lexical guarantee that a service cannot be used after its provider's scope.

## 14. Ideas to take (options)

| Idea | Cost |
| --- | --- |
| Split value and computation types (CBPV) and make computations second-class by default | Two function syntaxes; boxes when a function is stored |
| Capture sets that mention block parameters, as a tiny, decidable dependency | Only for capabilities; not a general dependent type |
| Name-based implicits instead of type classes | Resolution by name can be surprising; coherence is not enforced |
| Effect sets without variables | Purity is not expressed by `/ {}` (see [effects §7](effects.md#7-contextual-effect-polymorphism-no-effect-variables)) |

## 15. Ideas to leave (options)

- Backend-dependent `Int`. A language with a JS target and a prover needs one integer semantics; the options are BigInt on JS or a distinct fixed-width type family.
- No literal, union or structural types: these are core requirements for the new language (typed DOM, IAM patterns, mapped types) and Effekt offers no design for them.

## Sources

All read 2026-12-20.

- Compiler at `7a76a63`: <https://github.com/effekt-lang/effekt>. `effekt/shared/src/main/scala/effekt/symbols/builtins.scala`, `source/Tree.scala` (type AST), `Lexer.scala` (keywords); stdlib `effekt.effekt` (numbers), `exception.effekt`; tests `examples/pos/exists.effekt`, `higher_rank_polymorphism.effekt`, `effectalias.effekt`, `examples/neg/blocks_in_value_pos.check`.
- Language tour (`values`, `functions`, `computation`, `adts`, `records`, `captures`, `name-based-implicits`): <https://effekt-lang.org/tour>.
- Release notes v0.48–v0.89: <https://github.com/effekt-lang/effekt/releases>.
- Brachthäuser et al., *Effects, Capabilities, and Boxes*, OOPSLA 2022 (artifact PDF), §3–5.
- Beneš, Brachthäuser, *The Simple Essence of Overloading*, OOPSLA 2025, and Lutze, Schuster, Brachthäuser, *The Simple Essence of Monomorphization*, OOPSLA 2025: abstracts only.
- Issue [#1176](https://github.com/effekt-lang/effekt/issues/1176).
