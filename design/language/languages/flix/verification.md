# Flix: verification

Flix is not a verification language. It has no proof terms, no contracts, no SMT integration and no checked laws. What it offers is a set of narrower compile-time checks that each rule out one class of bug: effect checking (purity, exclusion), exhaustive pattern matching, `@Terminates` structural-recursion checking, `@Tailrec`, static stratification of Datalog, redundancy errors, and package security contexts. Behind the language are calculi with soundness proofs (on paper for the 2020–2023 effect papers, mechanized in Rocq for the 2025 Boolean-qualifier paper). Testing is built in. This page is short because the material is. Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from the cited source, **(sketch)** when written for this page and not compiled.

---

## What the compiler checks

| Property | Mechanism | Where |
| --- | --- | --- |
| A function has no side effects | Empty effect set `\ {}` | [effects](effects.md#4-effect-polymorphism-exclusion-and-sub-effecting) |
| A callback cannot do X | Effect exclusion `ef - X` | [effects](effects.md#effect-exclusion) |
| Mutable memory does not escape | Region typing | [effects](effects.md#9-regions-and-heap-effects) |
| Every case is handled | Exhaustive `match`, exhaustive `let` patterns | [type-system](type-system.md#2-algebraic-data-types) |
| A partial match never sees an excluded case | Restrictable variants (research, undocumented in 2026) | [type-system](type-system.md#4-unions-literals-and-restrictable-variants) |
| A function terminates (if its arguments do) | `@Terminates` structural recursion | below |
| Self-recursion is tail recursive | `@Tailrec` | below |
| A Datalog program has a unique minimal model | Static stratification | [datalog](datalog.md#7-stratified-negation) |
| No dead or suspicious code | Unused variables, shadowing, useless pure expressions are errors | below |
| A dependency only does what its signatures say | Security contexts + effect locks | [tooling](tooling.md#packages-security-contexts-and-effect-locks) |

## Termination checking

`@Terminates` asks the compiler to verify **structural recursion**: every recursive call passes a strict sub-part of a parameter obtained by pattern matching. **(real, book `termination-checking.md`)**

```flix
enum MyTree[a] {
    case Leaf(a)
    case Node(MyTree[a], MyTree[a])
}

@Terminates
def size(t: MyTree[Int32]): Int32 = match t {
    case MyTree.Leaf(_)    => 1
    case MyTree.Node(l, r) => size(l) + size(r)
}
```

The rules: only one parameter needs to decrease; a `@Terminates` function may call only other `@Terminates` functions; it may apply closures that are its parameters but not locally built ones; and recursive types must be **strictly positive** (the type being defined does not appear to the left of an arrow in its own constructors). The error table shows which argument failed. **(real, book `termination-checking.md`)**

```
>> Non-structural recursion in 'f'.

   ... f(x)
       ^^^^
       non-structural recursive call

   Parameter   Argument   Status
   x           x          alias of 'x' (not destructured)
```

The guarantee is conditional: "`@Terminates` guarantees that `map` terminates _assuming_ its function argument `f` also terminates." There is no well-founded recursion on measures, no `decreasing_by`, and nothing checks that a closure parameter terminates. The book separately warns that terminating is not stack-safe ("structurally recursive but _not_ tail recursive … can overflow the stack"). Added in 0.69 (March 2026) together with `@Tailrec`. Nothing in the language uses `@Terminates` for anything else (it does not unlock type-level evaluation or proofs).

## Tail-call checking

`@Tailrec` "asks the compiler to verify that every self-recursive call in a function is in tail position"; it does not change code generation, since all tail calls are eliminated anyway. **(real, book `tail-recursion.md`)**

```
>> Non-tail recursive call in @Tailrec function 'length'.

   ... length(xs) + 1
       ^^^^^^^^^^
       non-tail recursive call
```

## Redundancy as correctness

The compiler "aggressively rejects programs that contain unused elements", citing research that such redundancies correlate with bugs (book `redundancy.md`, footnote to "Using Redundancies to Find Errors"). Unused local variables (E8736), shadowed names (E7736), and pure expressions whose results are discarded (E8956) are errors, not warnings, under principle 13 "No Warnings, Only Errors". The useless-expression check depends on the effect system: it only knows an expression is useless because it knows it is pure. The 2022 paper's example: in `checkPermission(...); sensitiveOperation(...)`, a pure `checkPermission` returning `Bool` would be flagged.

## Laws

Traits are supposed to have laws (website: "Every type class must specify a collection of laws … Laws are not checked by the compiler – that is an undecidable problem – but they may be used in a future SmallCheck / QuickCheck library"). The 2026 lexer has no `law` keyword (it appears in older principle text: "Flix tries to use three letter keywords where appropriate: `def`, `let`, `law`"). Laws are documentation. In particular, lattice instances used by Datalog (`JoinLattice`, `PartialOrder`) are not checked, and the OOPSLA 2025 paper shows a lattice whose coarse equality admits "wrong" minimal models.

## Soundness of the design

| Paper | Calculus | Proof |
| --- | --- | --- |
| Polymorphic Types and Effects with Boolean Unification (OOPSLA 2020) | `λeff`, two-point Boolean effects | Soundness and principal types, on paper (§3.4–3.5) |
| Relational Nullable Types (OOPSLA 2021) | Nullability as Boolean formulas | On paper |
| With or Without You (ICFP 2023) | `λ∁` with `without` | Progress, preservation, and **effect safety** ("forbidden effects will never occur at runtime"), on paper |
| Restrictable Variants (ECOOP 2023) | Restrictable variants with `choose`/`choose*` | Progress and preservation, on paper |
| Breaking the Negative Cycle (ECOOP 2023) | `λDat` stratification | On paper |
| Qualified Types with Boolean Algebras (OOPSLA 2025) | System F<:B and F<:BE; `λflx` for Flix with abstraction-site sub-effecting | "We formalize System F<:B and System F<:BE using the Rocq theorem prover" |

Each calculus covers one feature. None covers the whole language with handlers, regions, traits and Datalog together, and the implementation has unchecked escape hatches ([type-system](type-system.md#12-soundness-and-known-holes)). The engineering evidence is tests: "more than 13,500 manually written unit tests" (`docs/DIDYOUKNOW.md`), plus `@CompileTest` programs under `main/test/flix/`.

## Testing

A test is a `@Test` function with signature `Unit`, `Unit \ Assert` or `Unit \ { Assert, IO }`, or any effect with a default handler. **(real, book `test-framework.md`)**

```flix
@Test
def testSafeDivide02(): Unit \ Assert =
    assertErr(safeDivide(10, 0))
```

`Assert` is an effect, so the same assertions can be handled differently: thrown (default), printed with `Assert.runWithStdOut`, or sent to the logger with `Assert.runWithLogger`. Library effects with test handlers (`withInMemoryFS`, `Random.runWithSeed`, `Sleep.withNoOp`, `Sleep.withCollect`) make effectful code testable without mocks. There is no property-based testing library in the standard library (the website's "future SmallCheck / QuickCheck library").

## Options

| Option | Gain | Cost |
| --- | --- | --- |
| Narrow, cheap checks (termination, tail position, exhaustiveness, redundancy) as errors | Catches common bugs with no proof burden | Each is a special-purpose analysis; none composes into a proof |
| Effect safety as the main correctness guarantee | Purity and exclusion are checked everywhere, inferred | Says nothing about functional correctness |
| Assertions as an effect | Tests choose how failures are reported | Still run-time checks |
| Mechanize each calculus separately | Credible foundations per feature | The full language remains unproved |

## Sources

- Book: `termination-checking.md`, `tail-recursion.md`, `redundancy.md`, `test-framework.md`, `assert.md`, `annotations.md`: https://github.com/flix/book
- Website principles (laws, three-letter keywords): https://github.com/flix/flix.dev/blob/master/src/pages/principles.astro
- Compiler: `docs/DIDYOUKNOW.md`, `docs/CHANGELOG.md` (0.69), `language/phase/Lexer.scala`, `main/test/flix/` (`@CompileTest`): https://github.com/flix/flix
- Papers (abstracts and the stated theorems): OOPSLA 2020 (Boolean unification), OOPSLA 2021 (nullable types), ICFP 2023 (effect exclusion), ECOOP 2023 (restrictable variants; stratification), OOPSLA 2025 (Qualified Types with Boolean Algebras; Datalog design §3.14 on lattices); URLs on [overview](assessment.md#sources)
- Madsen, Onward! 2022 (principles 13, 18)
