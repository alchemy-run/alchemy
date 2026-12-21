# PureScript: type system

PureScript's type system is Haskell 98 plus a deliberately chosen set of extensions (rank-N types, multi-parameter type classes with functional dependencies, instance chains, polykinds, roles, visible type application), with one large addition Haskell does not have: **rows**, a kind of type-level unordered label→type map that types JavaScript objects (`Record`), open sums (`Variant`), effect sets (`Run`), component slots (Halogen) and HTML attribute sets. The compiler solves a fixed set of row, symbol and integer constraints itself. There are no dependent types, no refinements, no type families and no linearity; types are erased, and the trust boundary is the JavaScript FFI. Back to [overview](overview.md).

Version read: compiler 0.15.17 (2026-11-13) source and changelog, the `purescript/documentation` language reference, PureScript by Example (current community edition), `prelude`, `record`, `typelevel-prelude`, `variant`, `heterogeneous`. Snippets are **(real)** when copied or lightly abridged from a cited source and **(sketch)** when written for this page and not compiled. Nothing was compiled.

---

## 1. Values and data

A PureScript value has a fixed JavaScript representation, chosen so that interop needs no marshalling. **Type erasure** means no type information exists at run time: a polymorphic function cannot ask what type its argument has.

| Type | JavaScript at run time | Source |
| --- | --- | --- |
| `Boolean`, `String`, `Number` | `boolean`, `string`, `number` | language reference, Types |
| `Int` | `number` kept in 32-bit range by `\|0` | Differences from Haskell |
| `Char` | one-code-unit `string` | `Prim` docs |
| `Array a` | JS array (homogeneous) | Types |
| `Record r` / `{ ... }` | plain JS object | Records |
| `a -> b` | one-argument JS function | Types |
| `newtype N = N a` | exactly `a` (wrapper erased) | Types |
| `data` constructors | objects of a per-constructor class (`purs`), or `{tag, _1}` (`purs-backend-es`) | book ch. 10; [runtime](runtime.md#4-data-representation) |
| `Unit` | `undefined` by convention | book ch. 10 |
| `Effect a` | zero-argument JS function | `purescript-effect` README |

Records are first-class, structural and need no declaration. **(real, language reference "Records")**

```purescript
author :: { name :: String, interests :: Array String }
author =
    { name: "Phil"
    , interests: ["Functional Programming", "JavaScript"]
    }

setPersonPostcode :: PostCode -> Person -> Person
setPersonPostcode pc p = p { address { postCode = pc } }   -- nested update, returns a copy
```

`data` declares nominal tagged unions; `newtype` gives a distinct type with the representation of its argument. **(real, language reference "Types")**

```purescript
data Foo = Foo | Bar String

newtype Percentage = Percentage Number   -- a plain JS number at run time,
                                         -- but not interchangeable with Number in the checker
```

There are no tuples in the syntax ("records can fulfill the same role"), no `undefined`, no `null` in ordinary types, and no implicit `Prelude` import (Differences from Haskell).

## 2. Numbers and text

The numeric story is JavaScript's, made slightly safer. `Int` arithmetic wraps at 32 bits; `Number` is IEEE 754; literals are not overloaded: `1` is always `Int` and `1.0` always `Number`. **(real, Differences from Haskell)**

```purescript
-- In JavaScript, the Int values and operations are generated with a |0 postfix,
-- e.g. (x + y) * z compiles to ((x + y)|0 * z)|0.
```

`String` is a sequence of UTF-16 code units "which are not required to form a valid encoding of Unicode text (for example, lone surrogates are permitted)", and `Char` is one code unit, so astral characters "cannot be represented as `Char` values" (compiler `Docs/Prim.hs`). Code points are a library concern (`Data.String.CodePoints`). Arbitrary-precision integers and decimals are libraries over JS `BigInt` or JS code, not language types (not verified in detail).

At the type level the numbers are different: **type-level `Int` literals are unbounded**, so the same spelling means a bounded value and an unbounded type. **(real, `Docs/Prim.hs`)**

```purescript
type Beyond32BitSignedInt :: Int
type Beyond32BitSignedInt = 2147483648
```

Reflecting such a type to a value "outside of these limits ... will produce a runtime error" (0.15 migration guide).

## 3. Algebraic data types and pattern matching

ADTs, exhaustiveness checking and guards are Haskell's. A non-exhaustive match is not a warning but a constraint: the compiler infers a `Partial` constraint, which must be discharged with `unsafePartial`. **(real, PureScript by Example ch. 4)**

```text
> :type partialFunction

Partial => Boolean -> Boolean
```

```text
A case expression could not be determined to cover all inputs.
The following additional cases are required to cover all inputs:

  false
```

So the type system tracks *coverage* partiality, but not *divergence*: a function that loops is accepted (see [§10](#10-soundness-and-known-holes)).

Data constructors have no record syntax; a constructor wraps a record instead, and that record must be destructured. **(real, Differences from Haskell)**

```purescript
data Point = Point { x :: Number, y :: Number }

showPoint :: Point -> String
showPoint (Point obj) = show obj.x <> ", " <> show obj.y
```

## 4. Unions and literals

PureScript has **no untagged unions and no value-level literal types**. `"a" | "b"` and `1 | 2` cannot be written as types of values; the substitutes are nominal enumerations (`data Method = GET | POST`) and open sums keyed by type-level strings (`Variant`, [§6.4](#64-rows-of-other-kinds-variant-run-slots)).

Literals do exist at the type level, as types of kind `Symbol` (strings) and `Int` (integers), plus `Boolean` and `Ordering` kinds. They classify nothing at run time; they index other types and are passed around with `Proxy`. **(real, compiler `Docs/Prim.hs` and `Type.Proxy`)**

```purescript
type Hello :: Symbol
type Hello = "Hello, world"

data Proxy :: forall k. k -> Type
data Proxy a = Proxy
```

A literal type reaches the value level only through a compiler-solved class. `Reflectable` (0.15.0) covers `Symbol`, `Int`, `Boolean` and `Ordering`; `IsSymbol` is the older `Symbol`-only class, slated for removal "in `v0.16.0`" (0.15 migration guide). **(real, 0.15 migration guide)**

```purescript
class Reflectable typeLevelType valueLevelType | typeLevelType -> valueLevelType where
  reflectType :: Proxy typeLevelType -> valueLevelType

-- Since this class is solved by compiler, the below instances are illustrative:
instance Reflectable 1 Int where
  reflectType _ = 1
instance Reflectable "foo" String where
  reflectType _ = "foo"
```

| TypeScript | PureScript |
| --- | --- |
| `type M = "GET" \| "POST"` | `data M = GET \| POST` (nominal), or `Variant (get :: Unit, post :: Unit)` (structural) |
| `const x = "a" as const` (type `"a"`) | no equivalent: `"a" :: String` |
| `T extends "a" ? X : Y` on a literal | instance chain on a `Symbol` ([metaprogramming](metaprogramming.md#13-instance-chains-as-type-level-if-and-match)) |
| template literal `` `get${K}` `` | `Prim.Symbol.Append` |
| `1 + 2` at type level | `Prim.Int.Add 1 2 sum` |

## 5. Kinds, polykinds, visible type application

A **kind** is the type of a type. Since 0.14 (2021) kinds are ordinary types ("`Type :: Type`"), declarations are kind-polymorphic, and the compiler warns when it infers a polymorphic kind without a signature. **(real, 0.14 migration guide)**

```purescript
class Cons :: forall k. Symbol -> k -> Row k -> Row k -> Constraint
class Cons label a tail row | label a tail -> row, label row -> a tail
```

User-defined kinds are open and constructors are not promoted: an empty `data` declares a kind, and `foreign import data` declares its inhabitants. **(real, 0.14 migration guide)**

```purescript
data Boolean
foreign import data True :: Boolean
foreign import data False :: Boolean
```

**Visible type application** (0.15.10, 2023) lets a caller instantiate a type variable marked `@` directly, replacing many `Proxy` arguments. Class and data parameters are visible automatically. **(real, 0.15.10 changelog)**

```purescript
id :: forall @a. a -> a
id a = a

example :: Int
example = id @Int 0

data Either a b = Left a | Right b
example = Left @_ @Number 0
```

Applying an invisible variable is an error with its own message. **(real, 0.15.10 changelog)**

```text
  An expression of polymorphic type
  with the invisible type variable a:

    forall a. a -> a

  cannot be applied to:

    Int
```

The core libraries still mostly take `Proxy` (`Record.get (Proxy :: Proxy "x")`); newer libraries use `@` (Deku's `pursx :: forall (@html :: Symbol) ...`, see [metaprogramming](metaprogramming.md#16-a-type-level-html-parser-deku-pursx)).

**Rank-N types** are supported with annotations; there is no impredicative instantiation (a type variable cannot be instantiated with a `forall` type) and no special typing rule for `$`, which is why `runST $ do` fails and `runST do` works (Differences from Haskell; `EscapedSkolem` error page).

## 6. Rows

A **row** is an unordered collection of `label :: type` pairs, "with duplicates": "conceptually, a row can be thought of as a type-level `Map Label (NonEmptyList Type)`" (language reference). Rows have kind `Row k`, so they never classify values themselves; type constructors such as `Record :: Row Type -> Type` turn them into types.

### 6.1 Records are `Record row`

`{ name :: String }` is sugar for `Record (name :: String)`; an **open row** ends in a row variable `| r` that stands for "any other fields". **(real, language reference "Records")**

```purescript
type Lang l = { language :: String | l }
type Language = Lang ( country :: String )   -- = { language :: String, country :: String }
```

### 6.2 Row polymorphism

**Row polymorphism** is polymorphism over the rest of a row: a function states the fields it needs and is generic in the remainder, which it can pass through unchanged. This is inferred, not declared. **(real, language reference "Types")**

```purescript
addProps o = o.foo + o.bar + 1
-- inferred:  forall r. { foo :: Int, bar :: Int | r } -> Int

addProps { foo: 1, bar: 2, baz: 3 }  -- compiles
addProps { foo: 1 }                  -- rejected: bar is missing
```

Unlike TypeScript's structural subtyping, there is **no subtyping**: an extra field is accepted only where the type has a row variable. Passing a wider closed record to a closed parameter is an error. **(real, compiler test `failing/ExtraRecordField.purs` and its golden output)**

```purescript
full :: { first :: String, last :: String } -> String
full p = p.first <> " " <> p.last

oops = full { first: "Jane", last: "Smith", age: 29 }
```

```text
  Type of expression contains additional label age.

while checking that expression { first: "Jane"
                               , last: "Smith"
                               , age: 29
                               }
  has type { first :: String
           , last :: String
           }
```

The missing-field direction reads the same way. **(real, `failing/MissingRecordField.out`)**

```text
  Type of expression lacks required label age.

while checking that type { first :: String
                         , last :: String
                         }
  is at least as general as type { age :: Number
                                 | t0
                                 }
```

Row polymorphism also preserves what TypeScript loses with `Omit`/spread: the output row is the *same* `r`. **(real, `purescript-variant` README)**

```purescript
addJrSuffix :: forall r. { name :: String | r } -> { name :: String | r }
addJrSuffix hasName = hasName { name = hasName.name <> ", Jr." }
```

### 6.3 Duplicate labels (scoped labels)

Rows may contain the same label twice. This is Leijen's "scoped labels" design (TFP 2005), adopted in PureScript 0.11.0 (2017) so that `catchException` could be used on an action that itself needed the `EXCEPTION` effect (0.11.0 changelog); it survives because `purescript-run` needs it ("Purescript-run wouldn't be possible without duplicate labels", compiler issue #3080). For records, "the meaning of `Record r` is based on the *first* occurrence of each label" (`Docs/Prim.hs`). `Record.union` keeps duplicates; `Record.merge` removes them with `Nub`. **(real, `purescript-record` `Record.purs` docs)**

```purescript
union { x: 1, y: "y" } { y: 2, z: true }
 :: { x :: Int, y :: String, y :: Int, z :: Boolean }

merge { x: 1, y: "y" } { y: 2, z: true }
 :: { x :: Int, y :: String, z :: Boolean }
```

Duplicates make some functions need explicit `Lacks` constraints that a duplicate-free design would not (`Record.delete`'s docs: "Since duplicate labels are allowed, this is checked with a type class constraint").

### 6.4 Rows of other kinds: `Variant`, `Run`, slots

The same machinery is reused wherever a labelled set appears. `Variant` is an open sum over `Row Type`; `VariantF` and `Run` index rows of functors, `Row (Type -> Type)`; Halogen indexes child-component slots by a row. **(real, `purescript-variant` README; Halogen guide ch. 5)**

```purescript
someFoo :: forall v. Variant (foo :: Int | v)
someFoo = inj (Proxy :: Proxy "foo") 42

type Slots = ( button :: forall query. H.Slot query Button.Output Int )
```

### 6.5 Compiler-solved row constraints

The compiler solves five classes over rows itself, in Haskell, rather than by searching user instances. Their kinds and **functional dependencies** (a fundep `a b -> c` says the first two parameters determine the third, so inference can run in that direction) are fixed in `Environment.hs`. **(real, compiler `src/Language/PureScript/Environment.hs`, comments)**

```purescript
-- class Union (left :: Row k) (right :: Row k) (union :: Row k)
--   | left right -> union, right union -> left, union left -> right
-- class Nub (original :: Row k) (nubbed :: Row k) | original -> nubbed
-- class Lacks (label :: Symbol) (row :: Row k)
-- class RowCons (label :: Symbol) (a :: k) (tail :: Row k) (row :: Row k)
--   | label tail a -> row, label row -> tail a
-- class RowToList (row :: Row k) (list :: RowList k) | row -> list
```

| Class | Meaning | Typical use |
| --- | --- | --- |
| `Cons l a t r` | `r` is `t` plus `l :: a` (on the left) | field access, `Record.get`/`set`, `Variant.inj` |
| `Lacks l r` | `r` has no `l` | `Record.insert`/`delete` |
| `Union l r u` | `u` is `l` then `r`, duplicates kept, left-biased | `Record.union`, optional props (`Union given missing All`) |
| `Nub r n` | `n` is `r` without duplicates | `Record.merge` |
| `RowToList r l` | `l` is the fields of the *closed* row `r`, **sorted by label** | every generic record function ([metaprogramming](metaprogramming.md#12-rowtolist-recursion-over-the-fields-of-a-record)) |

Order matters for `RowToList`: "Entries are sorted by label and duplicates are preserved", and derived `Foldable` instances traverse record fields "in the alphabetical ordering of their labels, not their definition order" (language reference). Rows have no observable declaration order.

`Lacks` failing reads as a missing instance. **(real, `failing/RowLacks.purs` + `.out`)**

```purescript
lacksX :: forall r. Lacks "x" r => Proxy r -> Proxy ()
test1 = lacksX (Proxy :: Proxy (x :: Int, y :: Int, z :: String))
```

```text
  No type class instance was found for

    Prim.Row.Lacks "x"
                   ( x :: Int
                   , y :: Int
                   , z :: String
                   )
```

### 6.6 Lineage

| System | Year | Row feature PureScript took |
| --- | --- | --- |
| Gaster & Jones, "A Polymorphic Type System for Extensible Records and Variants" | 1996 | rows for records *and* variants; "lacks" predicates (→ `Lacks`) |
| Leijen, "Extensible records with scoped labels" | 2005 | duplicate labels, no lacks constraint needed for extension |
| Leijen, "Koka: Programming with Row Polymorphic Effect Types" | 2014 | effect rows; PureScript's `Eff` row (removed 2018) was the phantom-only version ([effects](effects.md#2-the-eff-row-and-why-it-was-removed)) |
| Ur (Chlipala) | 2010 | type-level records with a disjointness proof system; PureScript has rows but none of Ur's automatic disjointness reasoning ([Ur/Web metaprogramming](../urweb/metaprogramming.md)) |

## 7. Type classes

Type classes are Haskell's, with three choices that matter for a designer: **orphan instances are forbidden** ("Any attempt to define an orphan instance ... will mean that your program does not pass type checking"), giving global coherence; there are **no default method implementations**; and superclass arrows point the other way (`class (Eq a) <= Ord a`) "so that `=>` can always be read as logical implication" (language reference).

Instances are compiled to **dictionaries**: records of methods passed as extra leading arguments ([runtime](runtime.md#3-type-classes-are-dictionaries)).

### 7.1 Multi-parameter classes and functional dependencies

Multi-parameter classes with fundeps are the type-level function mechanism: a class is a relation, and a fundep makes it a function in one direction. **(real, language reference "Type Classes")**

```purescript
class TypeEquals a b | a -> b, b -> a where
  to :: a -> b
  from :: b -> a

instance refl :: TypeEquals a a where
  to a = a
  from a = a
```

The compiler considers how fundeps interact when deciding whether a class member is usable; 0.15.13 turned the old `UnusableDeclaration` error into an instance error that points at visible type application. **(real, 0.15.13 changelog)**

```text
No type class instance was found for
  Main.Single t0
The instance head contains unknown type variables.

Note: The following type class members found in the expression require visible type applications
to be unambiguous (e.g. tyClassMember @Int).
  Main.useSingle
    tyNotAppearInBody
```

### 7.2 Instance chains instead of overlapping instances

Overlapping instances are not allowed. **Instance chains** (0.12, 2018) order instances explicitly with `else`; a later instance is tried only when the earlier ones are known *not* to match ("apart"). **(real, language reference "Type Classes")**

```purescript
class MyShow a where
  myShow :: a -> String

instance showString :: MyShow String where
  myShow s = s
else instance showBoolean :: MyShow Boolean where
  myShow true = "true"
  myShow false = "false"
else instance showA :: MyShow a where
  myShow _ = "Invalid"
```

The subtlety: if an instance only *might* match because a type variable is still unknown, the chain stops there. The error says so. **(real, `failing/3531-2.out`)**

```text
  No type class instance was found for

    Main.C (X t2 Int)

  The following instance partially overlaps the above constraint, which means the rest of its instance chain will not be considered:

    Main.cx

  The instance head contains unknown type variables. Consider adding a type annotation.
```

Instance chains plus fundeps give type-level `if`/`match` (see [metaprogramming](metaprogramming.md#13-instance-chains-as-type-level-if-and-match)). They are not closed type families: there is no type-level function *syntax*, every "function" is a class plus instances, and results come back through fundep improvement.

### 7.3 Compiler-solved classes

Beyond rows, the compiler solves `Prim.Symbol` (`Append`, `Compare`, `Cons`), `Prim.Int` (`Add`, `Mul`, `Compare`, `ToString`), `Prim.Coerce.Coercible`, `Prim.TypeError` (`Fail`, `Warn`), `Partial`, `IsSymbol` and `Reflectable` (language reference "Compiler-Solvable Type Classes"; `Environment.hs`). Their fundeps, e.g. `Add`'s three directions, make them usable as both functions and inverse functions. **(real, `Environment.hs` comments)**

```purescript
-- class Add (left :: Int) (right :: Int) (sum :: Int)
--   | left right -> sum, left sum -> right, right sum -> left
-- class Mul (left :: Int) (right :: Int) (product :: Int) | left right -> product
-- class Cons (head :: Symbol) (tail :: Symbol) (symbol :: Symbol)
--   | head tail -> symbol, symbol -> head tail
-- class ToString (int :: Int) (string :: Symbol) | int -> string
```

(The 0.15 migration guide still says "there is no type-level function for converting a type-level `Int` into a type-level `Symbol`", but `ToString` is listed in the 0.15.0 changelog entry for type-level integers and is in `Environment.hs`.)

### 7.4 `Coercible` and roles

`Coercible a b` (0.14) holds when `a` and `b` have the same run-time representation; `Safe.Coerce.coerce` is then a free cast, implemented as `unsafeCoerce`. To stop this breaking invariants, each type parameter has a **role**: *nominal* (coercible only to itself), *representational* (coercible when the argument is), or *phantom* (coercible to anything). **(real, language reference "Roles")**

```purescript
type role Map nominal representational   -- keys' Ord instance shapes the tree, so no coercing keys
type role Effect representational        -- relaxes the nominal default for a foreign type
```

Without roles, `coerce` could swap type class dictionaries. The reference shows the failure the rule prevents: a `Shown String` coerced to `Shown HTML` prints `"\"Hello\""` instead of `"(HTML \"Hello\")"`, so the nominal role is inferred for constrained parameters. Coercing a newtype also requires its constructor to be in scope, which keeps smart-constructor newtypes sealed (`Docs/Prim.hs`).

### 7.5 Deriving

Built-in deriving covers `Eq`, `Ord`, `Functor`, `Foldable`, `Traversable`, `Bifunctor`, `Bifoldable`, `Bitraversable`, `Contravariant`, `Profunctor`, `Newtype` and `Generic`; `derive newtype instance` reuses the wrapped type's instance; everything else (`Show`, JSON, routes) is written once against `Generic` ([metaprogramming](metaprogramming.md#4-generics-and-deriving)). 0.15.17 added Haskell-style attached clauses. **(real, 0.15.17 changelog)**

```purescript
data Color = Red | Green | Blue
  derive (Eq, Ord)

newtype Name = Name String
  derive (Eq, Ord)
```

## 8. Dependent and refinement types

There are none. Types cannot mention values; type-level `Symbol`/`Int` are separate from `String`/`Int` values and are connected only by `Reflectable`. There are no GADTs, no type families, no singletons machinery in the language. Invariants are expressed by:

| Technique | Example | Checked |
| --- | --- | --- |
| Smart constructor + hidden newtype constructor | `NonEmptyArray`, `Docs/Prim.hs` example | by module abstraction |
| Phantom types | book ch. 14 (`newtype AttributeKey a = AttributeKey String`, so `width` only accepts pixel/percent values) | statically, by unification |
| `Partial` constraint | `unsafePartial (fromJust x)` | coverage only |
| Type-level naturals over `Prim.Int` | `Vec (n :: Int) a` with `Add` constraints | statically, but no induction: the solver evaluates literals, it does not prove `forall n` |
| Runtime validation | `simple-json`, `codec-argonaut` decoders | at run time |

A length-indexed vector is expressible, but only for concrete or fundep-determined lengths. **(sketch)**

```purescript
newtype Vec (n :: Int) a = Vec (Array a)

append :: forall n m nm a. Add n m nm => Vec n a -> Vec m a -> Vec nm a
append (Vec xs) (Vec ys) = Vec (xs <> ys)

-- ok:   append (v :: Vec 2 Int) (w :: Vec 3 Int) :: Vec 5 Int
-- not provable: forall n. Add n 0 n  — the solver only computes on literals
```

## 9. Ownership and linearity in the types

None. All values are immutable and garbage-collected by the JavaScript engine. The one region-like feature is `ST`, which uses a rank-2 type to keep a mutable region from escaping. **(real, PureScript by Example ch. 8)**

```purescript
new :: forall a r. a -> ST r (STRef r a)
run :: forall a. (forall r. ST r a) -> a
```

An escaping reference is a type error (`EscapedSkolem`). Details and the Rosetta tasks are on [memory](memory.md).

## 10. Soundness and known holes

The type system is sound for pure PureScript under the usual caveats; the holes are at the edges.

| Hole | What happens | Source |
| --- | --- | --- |
| FFI | "the compiler cannot check that values defined in the FFI have the correct runtime representation" | language reference "FFI" |
| `unsafeCoerce`, `unsafePartial`, `unsafePerformEffect` | explicit escape hatches | library docs |
| Non-termination | not checked; `undefined` is emulated with `unsafeCoerce unit` | Differences from Haskell |
| Strictness and recursive bindings | since 0.15.0 a value demanded during its own initialisation throws `ReferenceError` instead of silently being `undefined` | 0.15.0 changelog |
| `__proto__` and other JS-special labels | "the PureScript compiler will allow you to choose symbols which have special meaning in JavaScript, like `__proto__`"; the reference shows it running `alert` from "pure" code | language reference "Records" |
| `Int` overflow | wraps silently via `\|0` | Differences from Haskell |
| Type-level `Int` → value | out-of-range reflection is a runtime error | 0.15 migration guide |
| Instance search | bounded at 1000 steps, then `PossiblyInfiniteInstance` | `TypeChecker/Entailment.hs` line 241 |
| Generic + point-free on recursive types | stack overflow at run time (`RangeError`) because of strictness | deriving guide |

The record-label hole is worth quoting because it shows what a JS target costs a pure language. **(real, language reference "Records")**

```purescript
oops = {__proto__: unsafeCoerce ""}.__proto__.constructor.constructor "alert('lol')" 0
-- When loaded onto a web page, this will display "lol" in a browser dialog box,
--   which is an effectful behavior despite this expression appearing to be pure.
```

## 11. Scorecard against TypeScript

| Feature | TypeScript ([type-system](../typescript-effect/type-system.md)) | PureScript |
| --- | --- | --- |
| Records | structural subtyping, excess-property check only on literals | row polymorphism, no subtyping, exact closed rows |
| Unions | untagged, literal, discriminated | tagged `data`; open `Variant` |
| Literal types | values have them | type level only (`Symbol`, `Int`) |
| Type-level computation | conditional/mapped/template types, evaluated by the checker | classes + fundeps + instance chains, solved by search ([metaprogramming](metaprogramming.md)) |
| Soundness | deliberately unsound (bivariance, `any`) | sound except FFI and explicit `unsafe*` |
| Nominal types | brands | `newtype` (zero cost) |
| Effects | none in types | `Effect`/`Aff` vs pure; no per-effect tracking ([effects](effects.md)) |
| Dependent types | none | none |
| Ownership | none | none |

## Options this suggests

- **Rows as one shared kind.** An option is a single row kind reused for records, open variants, effect sets, capability sets and component slots, as PureScript does. Cost: every feature then inherits rows' inference limits and error messages.
- **A small fixed set of solver-built row relations** (`Cons`, `Lacks`, `Union`, `Nub`, `RowToList`) with fundeps in every useful direction. An option for a dependently typed language is to make these ordinary type-level functions with proofs instead; PureScript's version shows which relations users actually need.
- **Duplicate labels** buy compositional effect rows at the cost of `Lacks` constraints and `Nub` noise in records. An option is to allow duplicates only in effect rows.
- **Roles plus `Coercible`** make newtypes free without breaking abstraction; an option worth keeping in any language with erased wrappers.
- **No orphans** gives global coherence of instances, which makes dictionary-free reasoning (and caching by type) sound.
- **What to leave:** JS-shaped primitives (`Int` wrapping, UTF-16 `String`, lone surrogates) as the *semantic* types; they are exactly the problems listed in [design §1.1](../../design.md#11-javascripts-value-model).

## Sources

- PureScript documentation repository (`purescript/documentation`, `master`, read 2026-12-20): `language/README.md`, `Types.md`, `Records.md`, `Type-Classes.md`, `Roles.md`, `Pattern-Matching.md`, `Syntax.md`, `FFI.md`, `Modules.md`, `Differences-from-Haskell.md`; `guides/Type-Class-Deriving.md`, `Custom-Type-Errors.md`; `migration-guides/0.14-Migration-Guide.md`, `0.15-Migration-Guide.md`; `errors/` (EscapedSkolem, NoInstanceFound, TypesDoNotUnify). https://github.com/purescript/documentation
- Compiler source and changelog, `purescript/purescript` `master` (2026-11-15), used for Prim class signatures (`src/Language/PureScript/Environment.hs`), Prim docs (`src/Language/PureScript/Docs/Prim.hs`), the instance-search limit (`TypeChecker/Entailment.hs`), golden error outputs (`tests/purs/failing/{ExtraRecordField,MissingRecordField,RowLacks,LacksWithSubGoal,3701,3531-2,438,2567}.out`), and release notes 0.13–0.15.17 (`CHANGELOG.md`). https://github.com/purescript/purescript
- PureScript by Example, community edition (`purescript-contrib/purescript-book`), chapters 3, 4, 6, 8, 10, 14. https://book.purescript.org/
- `purescript-record` (`Record.purs`, `Record/Builder.purs`), `purescript-prelude` (`Data/Generic/Rep.purs`, `Record/Unsafe.js`), `purescript-variant` README, `purescript-typelevel-prelude`, `purescript-safe-coerce`, `purescript-st`. GitHub `purescript/*`, `natefaubion/*`.
- Halogen guide chapter 5 (slots). https://github.com/purescript-halogen/purescript-halogen/tree/master/docs/guide
- Compiler issue #3080 "Switch from Eff to IO" (duplicate labels and `purescript-run`). https://github.com/purescript/purescript/issues/3080
- Leijen, "Extensible records with scoped labels", TFP 2005 (abstract read). https://www.microsoft.com/en-us/research/publication/extensible-records-with-scoped-labels/
- Gaster & Jones, "A Polymorphic Type System for Extensible Records and Variants", Nottingham TR NOTTCS-TR-96-3, 1996 (cited for lineage; not re-read in full). https://web.cecs.pdx.edu/~mpj/pubs/polyrec.html
- Leijen, "Koka: Programming with Row Polymorphic Effect Types", MSFP 2014 (cited for lineage). https://arxiv.org/abs/1406.2061
