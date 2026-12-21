# PureScript: verification

PureScript has no proof system, no contracts, no SMT integration and no termination checker. What it offers as evidence is the type system itself (sound outside the FFI, with parametricity and roles), coverage checking with a tracked `Partial` constraint, class laws written as documentation, and property-based testing with a QuickCheck port plus a library of law checks. This page is short because the material is. Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from a cited source and **(sketch)** when written for this page and not compiled.

---

## 1. Types as evidence

### 1.1 Parametricity

Because types are erased and there is no run-time type inspection in pure code, a polymorphic type constrains its inhabitants. The book argues that `identity` is the only total function of type `forall a. a -> a`, and that the JavaScript function below would *not* be a valid inhabitant even though it maps strings to strings and numbers to numbers. **(real, PureScript by Example ch. 10)**

```javascript
function invalid(a) {
    if (typeof a === 'string') {
        return "Argument was a string.";
    } else {
        return a;
    }
}
```

The guarantee holds only for PureScript code: an FFI function with a polymorphic type can do exactly this, and the compiler cannot tell.

### 1.2 Coverage and `Partial`

Non-exhaustive matches are errors unless the function carries a `Partial` constraint, which callers must discharge with `unsafePartial` ([type-system §3](type-system.md#3-algebraic-data-types-and-pattern-matching)). So *coverage* partiality is visible in types. *Divergence* is not: recursion is unchecked and `undefined` is spelled `unsafeCoerce unit`.

### 1.3 Abstraction and roles

Smart constructors over newtypes with hidden constructors are the main way to state an invariant ("non emptiness of arrays with `NonEmptyArray`"), and `Coercible` respects them: newtypes can be coerced only where the constructor is in scope, and role annotations prevent coercions that would break structures such as `Map` (`type role Map nominal representational`) ([type-system §7.4](type-system.md#74-coercible-and-roles)). This is a soundness argument the compiler enforces, not a proof the user writes.

## 2. Laws are documentation

Type classes state their laws in doc comments; nothing checks them. **(real, `purescript-prelude` `Data/Semigroup.purs`, `Control/Monad.purs`)**

```purescript
-- | The `Semigroup` type class identifies an associative operation on a type.
-- |
-- | Instances are required to satisfy the following law:
-- |
-- | - Associativity: `(x <> y) <> z = x <> (y <> z)`
class Semigroup a where

-- | Instances must satisfy the following laws in addition to the
-- | `Applicative` and `Bind` laws:
-- |
-- | - Left Identity: `pure x >>= f = f x`
-- | - Right Identity: `x >>= pure = x`
class (Applicative m, Bind m) <= Monad m
```

Library changes have been justified by laws, and sometimes made because an instance broke one: the 0.14 migration guide documents fixing `ZipList`'s `Alt` instance, which violated `Alternative` distributivity, and removing `MonadZero` because its law "is already covered by the `Monad` laws and parametricity". The law reasoning happens in issues and reviews, not in the compiler.

## 3. Property-based testing

`purescript-quickcheck` generates random inputs from `Arbitrary` instances and checks a Boolean property; `<?>` attaches a message. **(real, PureScript by Example ch. 13)**

```purescript
main = do
  quickCheck \xs ys ->
    eq (merge (sort xs) (sort ys)) (sort $ xs <> ys)
```

```text
Error: Test 1 (seed 534161891) failed:
Result:
[-822215,-196136,-116841,618343,887447,-888285]
not equal to expected:
[-888285,-822215,-196136,-116841,618343,887447]
```

`purescript-quickcheck-laws` packages the class laws as reusable checks (one module per class: `Semigroup`, `Monoid`, `Eq`, `Ord`, `Functor`, `Foldable`, `Semiring`, `Ring`, `Field`, `BooleanAlgebra`, and more). **(real, `purescript-quickcheck-laws` `Test/QuickCheck/Laws/Data/Semigroup.purs`)**

```purescript
checkSemigroupGen
  ∷ ∀ s
  . Semigroup s
  ⇒ Eq s
  ⇒ Gen s
  → Effect Unit
checkSemigroupGen gen = do
  log "Checking 'Associativity' law for Semigroup"
  quickCheck' 1000 $ lift3 associativity gen gen gen

  where

  associativity ∷ s → s → s → Boolean
  associativity x y z = ((x <> y) <> z) == (x <> (y <> z))
```

Testing higher-order functions needs `Coarbitrary` instances (generating functions), which the book covers; testing effectful code is done by running it in a pure monad or by interpreting a `Free`/`Run` program purely (`runAccumPure`, [effects §4](effects.md#4-run-extensible-effects-on-variant-functors)), which is the main verification benefit of algebraic-effect libraries in this ecosystem.

## 4. What does not exist

| Capability | Status |
| --- | --- |
| Termination / totality checking | none |
| Refinement or dependent types | none ([type-system §8](type-system.md#8-dependent-and-refinement-types)) |
| Contracts, pre/postconditions | none |
| SMT / external verifiers | none found |
| Proof kernel, proof terms | none |
| Liquid-Haskell-style plugin | none (no compiler plugin API) |
| Verified compilation | none; the optimising backend explicitly treats non-totality as undefined behaviour ([runtime §7](runtime.md#7-purs-backend-es-the-optimising-backend)) |

## Options this suggests

- **Laws as documentation plus a law-checking test library** is the baseline any language reaches without a prover. An option is to state laws in a checkable form (theorems) and keep property tests as the fallback for laws not yet proved, with the *same* law declaration feeding both.
- **Visible partiality** (`Partial =>`) is cheap and useful; an option is to extend it to divergence (`Div`), which PureScript does not track.
- **Free-monad effect programs are testable as data.** An option is to keep handlers first-class so effectful code can always be interpreted purely for tests and for verification.

## Sources

- PureScript by Example ch. 4 (partial functions), ch. 10 (parametricity, representation of quantified types), ch. 13 (generative testing). https://book.purescript.org/
- `purescript-prelude` `Data/Semigroup.purs`, `Control/Monad.purs` (law comments). https://github.com/purescript/purescript-prelude
- `purescript-quickcheck-laws` `Test/QuickCheck/Laws/Data/*` (last commit 2026-10). https://github.com/purescript-contrib/purescript-quickcheck-laws
- 0.14 migration guide (`ZipList` `Alt` fix, `MonadZero` removal). https://github.com/purescript/documentation/blob/master/migration-guides/0.14-Migration-Guide.md
- Documentation repo `language/Roles.md`, compiler `Docs/Prim.hs` (`Coercible`). https://github.com/purescript/documentation
- `purescript-backend-optimizer` README "Semantics". https://github.com/aristanetworks/purescript-backend-optimizer
