# Flix: metaprogramming

Flix has very little metaprogramming, by design. Its principles rule out a pre-processor, user-defined annotations and (originally) reflection, and say a macro system may come "some day, but so far there has been little need". What exists: type-level Boolean formulas and associated types as the only type-level computation; built-in derivation for five traits; **purity reflection** and type reflection, both resolved by monomorphization; a `Reflect` module that exposes only erased JVM representations; and one large embedded DSL, Datalog, which had to be built into the compiler because there was no other way to give it syntax, types and checks. For the language described in the brief this page is mostly a record of absence, plus one idea worth keeping: compile-time case analysis on effects. Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from the cited source, **(sketch)** when written for this page and not compiled.

---

## The stated position

From the website principles (`principles.astro`, verbatim):

- "Flix does not have and will not have a pre-processor. … Instead, Flix may some day have a macro system, but so far there has been little need."
- "Flix does not support reflection, i.e. the ability to inspect the structure of the program at run-time. Reflection tends to break the kind of program reasoning that both compilers and humans rely on. At some point in the future, Flix might support some notion of compile-time meta programming."
- "Flix is one programming language. The Flix compiler does not have feature flags or compiler plugins that change or extend the semantics of the language."

From the Onward! 2022 paper, principle 41 "Annotations are Built-in": "Flix does not have reflection and does not need annotations to support that use case." And from the FAQ on top-level constants: "Flix does not support top-level constants because they violate the principle that no code should be executed before main."

Together these mean: no code runs at compile time except the compiler, and no code runs before `main` except `main`.

## Type-level computation

Two mechanisms, both covered on [type-system](type-system.md#7-type-level-computation-boolean-formulas):

| Mechanism | What it computes | Example |
| --- | --- | --- |
| Boolean / set formulas | Effects, region read/write sets, phantom flags, variant tag sets | `Person[isAlive1 and isAlive2]`, `Expr[(s - Xor) + {Not, And, Or}]`, `ef - Block` |
| Associated types and effects | A type or effect chosen per trait instance | `Collection.Elm[t]`, `ForEach.Aef[MutList[a, r]] = Read[r]` |

There are no type-level functions over records or rows (no `keyof`, no mapped types), no type-level naturals or strings, and no match types. Type aliases cannot be recursive ("The Flix compiler will detect and report such recursive cycles").

## Derivation

Five traits can be derived with `with` on an enum; the compiler generates them (`Deriver.scala`). **(real, book `automatic-derivation.md`)**

```flix
enum Shape with Eq, Order, ToString {
    case Circle(Int32)
    case Square(Int32)
    case Rectangle(Int32, Int32)
}
```

The list in the book is `Eq`, `Order`, `ToString`, `Coerce`; `Hash` is derived in the standard library (`pub enum Size(Int64) with Eq, Order, Hash`, book `companion-modules.md`). Derivation is not extensible: no user-written derivers, no `deriving` for JSON or serialization (the stdlib's `Util.Json` has traits, but I found no derivation for them). Errors follow the usual structure. **(real, book `automatic-derivation.md`)**

```
-- Derivation Error [E0519] -------------------------------------- src/Main.flix

>> Cannot derive 'Coerce' for the non-singleton enum 'Shape'.

1 | enum Shape with Coerce {
                    ^^^^^^
                    non-singleton enum
```

This is the "No Blessed Library" principle's failure mode in miniature: derivation works only because "the compiler needs to know about" `Eq`, `Order` and `ToString` (Onward! 2022 §5).

## Compile-time execution

None. Constants are zero-argument functions that the compiler inlines (`def pi(): Float64 = 3.14f64`, book FAQ). There is no `comptime`, no `const fn`, no staging and no quoting. Flix's whole-program optimizer (inliner, `Optimizer`, tree shaker) does partial evaluation as an optimization, not as a semantic feature.

## Macros, quoting, staging

None. The compiler's keyword list (`Lexer.scala`) has no quote, splice or macro forms. Syntactic sugar is hard-coded: `foreach` (over the `ForEach` trait), `forM` (over `Monad`), `forA` (over `Applicative`), `par … yield`, string interpolation (over `ToString`), collection literals, Datalog `#{ … }`. Each is "purely syntactic and do[es] not modify the semantics" (principle 1, "Syntax vs. Semantics").

## Purity reflection: a compile-time type case on effects

The one reflective feature that shapes library design. `Reflect.reflectEff` asks whether an effect type is empty; the answer is computed during monomorphization, per specialization, and the result is an ordinary enum value. **(real, `main/src/library/Reflect.flix`)**

```flix
/// Returns the purity of `ef`.
pub def reflectEff(p: ProxyEff[ef]): Purity = %%REFLECT_EFF%%(p)

/// Returns the erased runtime representation of `x`.
pub def reflectValue(x: t): JvmValue = %%REFLECT_VALUE%%(x)

/// Returns the erased runtime representation of `t`.
pub def reflectType(x: Proxy[t]): JvmType = %%REFLECT_TYPE%%(x)
```

The specializer replaces the intrinsic with a constant. **(real, `main/src/ca/uwaterloo/flix/language/phase/monomorph/Specialization.scala`, abridged)**

```scala
case SemanticOp.ReflectOp.ReflectEff =>
  val expTpe = subst(exp.tpe)
  val typeArg = expTpe.typeArguments.headOption.getOrElse(...)
  val caseName = typeArg match {
    case Type.Cst(TypeConstructor.Pure, _) => "Pure"
    case _                                 => "Impure"
  }
  ...
  Expr.Tag(symUse, Nil, resultType, Type.Pure, loc)
```

So `purityOf(f)` in `Set.count` ([effects](effects.md#10-purity-reflection)) becomes a constant `Pure` or `Impure` in each copy of `count`, and the inliner can drop the other branch. `reflectType` works the same way for a `Proxy[t]` and returns only the erased JVM shape (`JvmInt32`, `JvmObject`, …); the stdlib uses it for `Reflect.default()`, a placeholder value per JVM type.

This is a **type case** (branching on a type argument), restricted to two questions (pure or not; which JVM primitive) so that it does not break parametricity in ways users can observe. The paper's justification for not reflecting more: richer effects would need alias information to reorder safely (ECOOP 2023 §3.6).

## Runtime reflection

| Question | Answer |
| --- | --- |
| Can a running program get the type of a value? | Only its erased JVM representation (`reflectValue` returns `JvmObject(o)` for any non-primitive) |
| Can it list a record's labels or an enum's cases? | No |
| Can it get a function's source, AST or effect at run time? | No; effects are erased after monomorphization ([runtime](runtime.md)) |
| Can it inspect Java classes? | Through Java's own reflection API via interop, with `IO` |
| Source locations | The `d"…"` debug interpolator and a `ReifiedSourceLocation` class exist for debugging (`Debug.dprintln`, `GenReifiedSourceLocation.scala`) |

## DSL support

DSLs in Flix are either libraries of functions (the HTTP request builder, file-system middleware) or built into the compiler (Datalog). The OOPSLA 2025 paper lists what a library version of Datalog would lose: the syntax, well-formedness, the row type system, range-restriction and stratification checks, and IDE support ([datalog](datalog.md#10-why-built-in-not-a-library)). Datalog program values are themselves a meta-level: the Datalog 2.0 2022 paper is titled "Flix: A Meta Programming Language for Datalog" because Flix code builds, composes and solves Datalog programs at run time.

There is no typed HTML/JSX, no typed SQL, and no dataframe library in the standard library.

## Scorecard

Against the six goals in the brief.

| Goal | Flix | Why |
| --- | --- | --- |
| Dependent types | **None** | Hindley–Milner with type classes. Refinement types are "in progress" on the website. Type-level Booleans are the only value-like types, and experimental |
| Mapped types | **None** | No computation over record rows; records cannot even have trait instances. Associated types map a type to a type per instance, not field by field |
| Runtime type reflection | **None to Partial** | `reflectValue`/`reflectType` give erased JVM shapes only; types and effects are erased after monomorphization |
| Runtime code reflection | **None** | No quoting, no ASTs at run time, no closure introspection. Datalog programs are run-time data, but only for Datalog |
| Literal types | **None** | No singleton types for numbers or strings. Restrictable variants give sets of enum tags as types (undocumented in 2026) |
| Derived structural types | **Partial** | Row-polymorphic records and Datalog rows are structural and composable (`{ +z = 3 | p }`), and effect sets are derived by inference. No way to derive a new record type from another by transformation |

Where Flix is strongest is a goal the brief lists separately: **effect types as computed, structural sets**, inferred completely and used by the library (purity reflection) and the package manager (security contexts).

## Options

| Option | Gain | Cost |
| --- | --- | --- |
| Type case on effects, resolved by monomorphization | Libraries pick parallel/lazy/specialized code by capability, with no run-time cost | Requires whole-program monomorphization; must restrict what can be asked to keep reasoning sound |
| No code before `main`, no top-level constants | Startup is predictable; no hidden initialization | Expensive constants must be passed around |
| Built-in DSL instead of macros | Precise types, errors and IDE support for that DSL | Every new DSL needs compiler work; the language grows |
| Built-in, closed set of annotations | No annotation ecosystem fragmentation (`@NonNull` variants) | No user-level metadata for tools (e.g. infrastructure tags) |

## Sources

- Website principles source: https://github.com/flix/flix.dev/blob/master/src/pages/principles.astro (pre-processor, reflection, one language)
- Madsen, "The Principles of the Flix Programming Language", Onward! 2022 (principles 1, 40, 41; abandoned principle "No Blessed Library")
- Book: `automatic-derivation.md`, `companion-modules.md`, `annotations.md`, `frequently-asked-questions.md`, `type-aliases.md`, `purity-reflection.md`, `debugging.md`, `foreach.md`, `monadic-for-yield.md`, `applicative-for-yield.md`: https://github.com/flix/book
- Compiler source (`https://github.com/flix/flix`, `872d75c`): `main/src/library/Reflect.flix`, `main/src/library/Prelude.flix` (`purityOf`), `language/phase/monomorph/Specialization.scala` (`ReflectEff`, `ReflectType`), `language/phase/Weeder2.scala` (`%%REFLECT_*%%` intrinsics), `language/phase/Deriver.scala` (name only), `language/phase/Lexer.scala` (keyword list)
- Madsen & van de Pol, "Programming with Purity Reflection", ECOOP 2023: https://doi.org/10.4230/LIPIcs.ECOOP.2023.18
- Madsen, Starup, Lhoták, "Flix: A Meta Programming Language for Datalog", Datalog 2.0 2022: https://ceur-ws.org/Vol-3203/short8.pdf
- Madsen & Lhoták, "Flix: A Design for Language-Integrated Datalog", OOPSLA 2025 §3.16
