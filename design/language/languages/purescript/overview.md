# PureScript

> A strict, pure, Haskell-family language that compiles to readable JavaScript. Its one big idea is the **row**: a type-level map from labels to types that types JavaScript objects exactly, and is reused for open unions, effect sets and UI slots, with the compiler solving row relations so libraries can compute types.

Created by Phil Freeman (started 2013; 0.5.0 in 2014-04), maintained by a volunteer core team · current release 0.15.17 (2026-11-13) as of 2026-12-20 · compiles to ES modules for Node and browsers; community backends for Erlang, Chez Scheme and Lua · maintained and stable, slow release cadence, no 0.16 scheduled.

Snippets are labelled **(real)** when copied or lightly abridged from the cited source, and **(sketch)** when written for this page from documented syntax. Nothing was compiled. For every construct used here, see [syntax](syntax.md).

---

## The pitch in one program

Records need no declarations, functions are generic in "the rest of the record", and a field label is a type-level string the compiler can reason about. **(sketch)**

```purescript
module Main where

import Prelude
import Effect (Effect)
import Effect.Console (log)
import Prim.Row (class Lacks)
import Record as Record
import Type.Proxy (Proxy(..))

-- No signature: the compiler infers (and prints, with a warning)
--   describe :: forall r. { name :: String, port :: Int | r } -> String
describe svc = svc.name <> ":" <> show svc.port

-- `| r` is "whatever other fields there are"; they come back out unchanged, by type.
bumpPort :: forall r. { port :: Int | r } -> { port :: Int | r }
bumpPort s = s { port = s.port + 1 }            -- record update returns a copy

-- Adding a field: the constraint says `r` must not already have "region".
withRegion :: forall r. Lacks "region" r => String -> { | r } -> { region :: String | r }
withRegion = Record.insert (Proxy :: Proxy "region")   -- "region" is a type of kind Symbol

main :: Effect Unit
main = do
  let api = { name: "api", port: 8080, replicas: 3 }
  log (describe api)                            -- extra field `replicas` is fine: open row
  let api' = withRegion "eu-west-1" (bumpPort api)
  log (api'.region <> " " <> show api'.port <> " x" <> show api'.replicas)
  -- log (describe { name: "db" })
  --   rejected: "Type of expression lacks required label port."
```

`describe` was never told what a service is, yet its inferred type is exact: it needs `name` and `port`, accepts anything else, and the JavaScript it compiles to is a plain object access. `bumpPort` and `withRegion` keep `replicas` in the output type without naming it, which TypeScript's spread and `Omit` lose. `Record.insert` is an ordinary library function; the compiler solved `Lacks "region" r` and the row arithmetic behind it.

## What makes it different

### Records are structural and row-polymorphic, with no subtyping

A **row** is an unordered set of `label :: Type` pairs; `{ a :: Int | r }` is a record with at least `a`. Polymorphism over `r` is inferred. Unlike TypeScript there is no subtyping: an extra field fits only where the type has a row variable. **(real, compiler test `failing/ExtraRecordField.purs` and its golden output)**

```purescript
full :: { first :: String, last :: String } -> String
full p = p.first <> " " <> p.last

oops = full { first: "Jane", last: "Smith", age: 29 }
```

```text
  Type of expression contains additional label age.
```

Closed records are exact; open ones say exactly what they leave open. See [type-system §6](type-system.md#6-rows).

### One row kind serves records, open unions, effects and UI slots

`Record` and `Variant` are indexed by the same rows. A `Variant` is an open sum: a handler deals with some tags and passes the rest on. **(real, `purescript-variant` README)**

```purescript
allToString :: Variant (foo :: Int, bar :: Boolean, baz :: String) -> String
allToString =
  case_
    # on _foo show
    # on _bar (if _ then "true" else "false")
    # on _baz (\str -> str)

someToString :: forall v. Variant (foo :: Int, bar :: Boolean | v) -> String
someToString =
  default "unknown"
    # on _foo show
    # on _bar (if _ then "true" else "false")
```

`case_` makes the first handler exhaustive; `default` the second open. At run time a variant is `{ type: "foo", value: 42 }`. The same rows index `Run` effect sets and Halogen child slots ([type-system §6.4](type-system.md#64-rows-of-other-kinds-variant-run-slots)).

### Type classes are the type-level language

There are no macros and no type families. A class with a **functional dependency** (`| a b -> c`: the first parameters determine the last) is a type-level function; an **instance chain** (`instance … else instance …`) is a type-level `match`. **(real, 0.12.0 changelog; `purescript-typelevel-prelude`)**

```purescript
class IsEqual (l :: Type) (r :: Type) (o :: Boolean) | l r -> o
instance isEqualRefl :: IsEqual x x True
else instance isEqualContra :: IsEqual l r False

class If :: forall k. Boolean -> k -> k -> k -> Constraint
class If bool onTrue onFalse output | bool onTrue onFalse -> output
instance ifTrue :: If True onTrue onFalse onTrue
instance ifFalse :: If False onTrue onFalse onFalse
```

The compiler solves `Prim.Row` (`Cons`, `Lacks`, `Union`, `Nub`), `RowToList`, `Prim.Symbol` (`Append`, `Cons`, `Compare`) and `Prim.Int` (`Add`, `Mul`, `Compare`, `ToString`) natively. Libraries build mapped types, JSON codecs and routers on top ([metaprogramming §1](metaprogramming.md#1-type-level-computation)).

### Type-level strings are parsed at compile time

Payload parses a URL template written as a type-level string, character by character, inside the type checker, and checks the handler's parameters against it. **(real, `purescript-payload` README)**

```purescript
spec :: Spec {
  getMessages :: GET "/users/<id>/messages?limit=<limit>" {
    params :: { id :: Int },
    query :: { limit :: Int },
    response :: Array Message
  }
}
spec = Spec

getMessages :: { params :: { id :: Int }, query :: { limit :: Int } } -> Aff (Array Message)
getMessages {params: {id}, query: {limit}} = pure
  [{ id: 1, text: "Hey " <> show id}, { id: 2, text: "Limit " <> show limit }]
```

Rename `<id>` in the template and the server no longer compiles. The cost: one instance resolution per character, and Payload describes itself as "experimental, in flux" ([metaprogramming §1.4](metaprogramming.md#14-type-level-strings-symbol-and-its-primitives)).

### Literals live in types, and `@` passes them

Type-level `Symbol`s and `Int`s are reflected to values by compiler-solved classes; **visible type application** (0.15.10) passes a type argument with `@` instead of a `Proxy` value. **(real, 0.15.10 and 0.15.12 changelogs)**

```purescript
id :: forall @a. a -> a
id a = a

example :: Int
example = id @Int 0

reflect :: forall @t v . Reflectable t v => v
reflect = reflectType (Proxy @t)

use :: String
use = show { asdf: reflect @"asdf" }
```

Values have no literal types: `"a" :: String` always. TypeScript's `"GET" | "POST"` is a `data` type or a `Variant` here ([type-system §4](type-system.md#4-unions-and-literals)).

### Effects are values: `Effect` is a thunk, `Aff` has fibers

A function `a -> b` does nothing observable. Side effects are values of type `Effect a` (a zero-argument JS function), and asynchronous work is `Aff a`, with fibers, cancellation and `bracket`. **(real, `purescript-aff` docs)**

```purescript
-- Make a request with a 3 second timeout
example =
  sequential $ oneOf
    [ parallel (Just <$> Ajax.get "https://foo.com")
    , parallel (Nothing <$ delay (Milliseconds 3000.0))
    ]
```

The losing fiber is cancelled. What surprises newcomers: the type does not say *which* effects run. PureScript had a row-typed `Eff` until 2018 and removed it as a phantom that cost unification errors; `purescript-run` restores rows with real handlers as a library ([effects §2](effects.md#2-the-eff-row-and-why-it-was-removed)).

### It compiles to JavaScript you can read, and the FFI is a sibling file

Records are objects, newtypes vanish, functions are curried, type classes are dictionary arguments. A foreign import is a type plus an ES export in `Module.js`. **(real, language reference "FFI")**

```purescript
-- src/Math.purs
module Math where
foreign import pow :: Number -> Number -> Number
```

```javascript
// src/Math.js
export function pow(x) {
  return function(y) {
    return Math.pow(x,y);
  };
};
```

The compiler checks only that `pow` is exported; whether it really is a `Number -> Number -> Number` is on the author ([runtime §10](runtime.md#10-ffi-with-javascript)).

### Coherence is enforced: no orphans, roles for free coercions

Instances must live with their class or their type, so there is exactly one `Ord Int` anywhere. Newtypes are free at run time, and `coerce` converts between them only when each parameter's **role** allows it. **(real, language reference "Roles"; deriving guide)**

```purescript
newtype Score = Score Int
derive newtype instance semiringScore :: Semiring Score   -- reuse Int's instance

type role Map nominal representational   -- keys' Ord shapes the tree: never coerce keys
```

`coerce :: Map Int a -> Map Score a` is rejected; `coerce :: Array Int -> Array Score` is a no-op cast ([type-system §7.4](type-system.md#74-coercible-and-roles)).

### A missing case is a constraint, not a warning

Non-exhaustive matches infer a `Partial` constraint that callers must discharge explicitly. **(real, PureScript by Example ch. 4)**

```text
> :type partialFunction

Partial => Boolean -> Boolean
```

**(sketch)**

```purescript
head :: forall a. Partial => Array a -> a
head [x] = x

value = unsafePartial (head [1])   -- the only way to call it
```

Coverage is tracked in types; divergence is not ([verification §1.2](verification.md#12-coverage-and-partial)).

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| Exact, inferred types for JS objects | rows and row polymorphism | no subtyping; error messages grow with row size |
| TypeScript-style mapped types, soundly | `RowToList`, fundeps, instance chains | results only reachable through constraints; compile time per field and per character |
| One mechanism for records, unions, effects, slots | everything is indexed by rows | every feature inherits rows' inference limits |
| Pure code with effects as values | `Effect`/`Aff` are types | no per-effect tracking without `Run`; lifting between `Effect` and `Aff` |
| Zero-marshalling JS interop | representation-transparent values | FFI types are unchecked; JS value model leaks (`Int` wraps at 32 bits, UTF-16 strings) |
| Globally coherent instances | no orphans, instance chains, roles | some instances need newtypes |
| A small, stable toolchain | one compiler binary, Spago, an immutable registry | slow releases; a small ecosystem with uneven maintenance |

## Where it falls short

- Type-level programs are slow to compile and produce very large errors on big rows. [metaprogramming §6](metaprogramming.md#6-what-is-pleasant-what-is-painful)
- No dependent types, refinements or totality checking; laws are comments. [verification §4](verification.md#4-what-does-not-exist)
- No macros and no reflection: every DSL is a type-level parser or an external generator. [metaprogramming §3](metaprogramming.md#3-compile-time-execution-macros-staging)
- `Effect` says nothing about which effects run; the effect row was removed. [effects §2](effects.md#2-the-eff-row-and-why-it-was-removed)
- The JS value model is the semantics: 32-bit wrapping `Int`, lone surrogates, `__proto__` labels. [type-system §10](type-system.md#10-soundness-and-known-holes)
- No official TypeScript declaration output. [runtime §11](runtime.md#11-interop-with-typescript)
- Releases are slow (13 months between 0.15.15 and 0.15.16), and several key libraries are quiet. [tooling §8](tooling.md#8-release-cadence-and-project-health)
- Strict evaluation means stack overflows in deep recursion and point-free recursive instances. [memory §13](memory.md#13-what-can-still-go-wrong)

## Try reading this

A module that reads a JSON config with `simple-json`, handles both failure kinds, and reports public services, plus a property test. **(sketch; library names from `simple-json`, `node-fs`, `aff`, `quickcheck`)**

```purescript
module Deploy.Config (Service, ConfigError(..), loadServices, public, main) where

import Prelude

import Data.Array (filter, length)
import Data.Either (Either(..))
import Data.Foldable (for_)
import Data.List.NonEmpty (NonEmptyList)
import Data.Maybe (Maybe, fromMaybe)
import Effect (Effect)
import Effect.Aff (Aff, attempt, launchAff_)
import Effect.Class.Console (log)
import Effect.Exception (message)
import Foreign (ForeignError, renderForeignError)
import Node.Encoding (Encoding(..))
import Node.FS.Aff (readTextFile)
import Simple.JSON (readJSON)

-- | One entry of services.json; `replicas` may be missing or null.
type Service =
  { name :: String
  , image :: String
  , port :: Int
  , replicas :: Maybe Int
  }

data ConfigError
  = Unreadable String
  | Malformed (NonEmptyList ForeignError)

instance Show ConfigError where
  show = case _ of
    Unreadable msg -> "cannot read file: " <> msg
    Malformed errs -> "bad JSON: " <> show (map renderForeignError errs)

-- | The decoder is derived from the `Service` row by type class resolution.
loadServices :: String -> Aff (Either ConfigError (Array Service))
loadServices path = do
  result <- attempt (readTextFile UTF8 path)        -- JS exceptions become Either
  pure case result of
    Left err -> Left (Unreadable (message err))
    Right text -> case readJSON text of
      Left errs -> Left (Malformed errs)
      Right services -> Right services

public :: Array Service -> Array Service
public = filter \{ port } -> port == 80 || port == 443

main :: Effect Unit
main = launchAff_ do
  loaded <- loadServices "services.json"
  case loaded of
    Left err -> log ("error: " <> show err)
    Right services -> do
      log $ show (length services) <> " services"
      for_ (public services) \s ->
        log $ s.name <> " (" <> s.image <> ") x" <> show (fromMaybe 1 s.replicas)
```

```purescript
module Test.Main where

import Prelude
import Data.Foldable (all)
import Deploy.Config (Service, public)
import Effect (Effect)
import Test.QuickCheck (quickCheck, (<?>))

main :: Effect Unit
main = quickCheck \(services :: Array Service) ->
  let ps = public services
  in all (\s -> s.port == 80 || s.port == 443) ps <?> "non-public port in " <> show ps
```

Things to notice: no `Prelude` is implicit; `case _ of` is a lambda; `pure case … of` passes a block as an argument; `\{ port } ->` destructures a record with a pun; `$` and `<>` are library operators, not syntax; the `Arbitrary` and `Show` instances for the record are found by `RowToList` resolution.

## Where to go next

| Page | Answers |
| --- | --- |
| [syntax](syntax.md) | Every construct of the surface language, with code: layout, literals, rows, kinds, classes, fundeps, instance chains, VTA, FFI |
| [assessment](assessment.md) | Status, history, typed HTML, neighbours, what to take and leave, open questions, sources |
| [type-system](type-system.md) | Values and their JS representations, rows and the row solvers, kinds, type classes, roles, soundness holes |
| [metaprogramming](metaprogramming.md) | Type-level computation by instance resolution, TypeScript mapped types translated, generics, optimiser output, costs |
| [effects](effects.md) | `Effect`, the removed `Eff` row, `Aff` fibers and cancellation, `Run` algebraic effects, mtl capabilities, errors, `ST` |
| [runtime](runtime.md) | Pipeline and CoreFn, dictionaries, data representation, currying, strictness, `purs-backend-es`, other backends, FFI, TS interop |
| [memory](memory.md) | Host GC, copy-on-update records, `Record.Builder`, `ST` regions, closures, `bracket`, six Rosetta tasks |
| [verification](verification.md) | Parametricity, `Partial`, roles, laws as documentation, QuickCheck and law checks, what is absent |
| [tooling](tooling.md) | `purs`, incremental builds, Spago 1.x, registry and package sets, Pursuit, IDE, formatter, release cadence |
