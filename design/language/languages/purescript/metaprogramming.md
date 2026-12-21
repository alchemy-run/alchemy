# PureScript: metaprogramming

PureScript has no macros, no Template Haskell, no compile-time evaluation of ordinary code and no run-time reflection. Its entire metaprogramming story is **type class resolution**: classes with functional dependencies act as type-level functions, instance chains act as `if`/`match`, the compiler solves row, `Symbol` and `Int` primitives natively, and `RowToList` turns a record type into a list that instances can recurse over. With that, libraries build TypeScript-style mapped types, JSON codecs derived from record types, routers that parse a URL template written as a type-level string, open unions, and even an HTML parser that runs inside the type checker. The cost is that every type-level "function" is a relation written as instances, its result is only reachable through a constraint, and large rows make compile times and error messages grow fast. Back to [overview](overview.md).

Version read: compiler 0.15.17 and the libraries listed under Sources (2026-12-20). Snippets are **(real)** when copied or lightly abridged from a cited source and **(sketch)** when written for this page and not compiled. Nothing was compiled; error messages shown are the compiler's own golden test outputs or quoted from its changelog.

---

## 1. Type-level computation

### 1.1 A class with a fundep is a function

A **functional dependency** `| a -> b` declares that the class parameter `a` determines `b`; when the compiler knows `a`, it *improves* (fills in) `b` from the unique matching instance. Writing a class whose last parameter is determined by the others is how a type-level function is written. **(real, `purescript-typelevel-prelude` `Type.Data.Boolean`)**

```purescript
class And :: Boolean -> Boolean -> Boolean -> Constraint
class And lhs rhs out | lhs rhs -> out
instance andTrue :: And True rhs rhs
instance andFalse :: And False rhs False

class If :: forall k. Boolean -> k -> k -> k -> Constraint
class If bool onTrue onFalse output | bool onTrue onFalse -> output
instance ifTrue :: If True onTrue onFalse onTrue
instance ifFalse :: If False onTrue onFalse onFalse
```

A "call" is a constraint in a signature, and the "result" is a type variable bound by it. There is no way to write `type T = And True False`; a type synonym cannot compute.

### 1.2 `RowToList`: recursion over the fields of a record

A row is unordered, so it cannot be recursed over. The compiler-solved `RowToList` converts a closed row into a type-level list sorted by label; instances then recurse on `Cons`/`Nil`, and `ListToRow` goes back. **(real, `purescript-typelevel-prelude` `Type.RowList`)**

```purescript
class ListToRow :: forall k. RowList k -> Row k -> Constraint
class ListToRow list row | list -> row

instance listToRowNil :: ListToRow Nil ()

instance listToRowCons ::
  ( ListToRow tail tailRow
  , Row.Cons label ty tailRow row
  ) =>
  ListToRow (Cons label ty tail) row
```

This pattern (convert, recurse, reflect each label with `IsSymbol`, build the value with `Record.Builder`) underlies almost every generic record library. `Record.equal` from the core `record` package is a small complete example. **(real, `purescript-record` `Record.purs`)**

```purescript
equal
  :: forall r rs
   . RowToList r rs
  => EqualFields rs r
  => Record r
  -> Record r
  -> Boolean
equal a b = equalFields (Proxy :: Proxy rs) a b

class EqualFields (rs :: RowList Type) (row :: Row Type) | rs -> row where
  equalFields :: Proxy rs -> Record row -> Record row -> Boolean

instance equalFieldsCons ::
  ( IsSymbol name
  , Eq ty
  , Cons name ty tailRow row
  , EqualFields tail row
  ) =>
  EqualFields (Cons name ty tail) row where
  equalFields _ a b = get' a == get' b && equalRest a b
    where
    get' = get (Proxy :: Proxy name)
    equalRest = equalFields (Proxy :: Proxy tail)

instance equalFieldsNil :: EqualFields Nil row where
  equalFields _ _ _ = true
```

`RowToList` requires a *closed* row: functions over "any record with at least these fields" cannot enumerate the unknown rest.

### 1.3 Instance chains as type-level `if` and `match`

An **instance chain** (`instance … else instance …`) is tried top to bottom, moving on only when an instance is definitely *apart* (cannot match). With fundeps this is pattern matching on types, including a fall-through case. The changelog's canonical example decides type equality. **(real, 0.12.0 changelog)**

```purescript
class IsEqual (l :: Type) (r :: Type) (o :: Boolean) | l r -> o
instance isEqualRefl :: IsEqual x x True
else instance isEqualContra :: IsEqual l r False
```

`typelevel-prelude` combines `Symbol.Equals` with `If` to remove a label from a `RowList`, which is how "filter" is written. **(real, `Type.RowList`)**

```purescript
class RowListRemove :: forall k. Symbol -> RowList k -> RowList k -> Constraint
class RowListRemove label input output | label input -> output

instance rowListRemoveNil :: RowListRemove label Nil Nil

instance rowListRemoveCons ::
  ( RowListRemove label tail tailOutput
  , Symbol.Equals label key eq
  , Boolean.If eq tailOutput (Cons key head tailOutput) output
  ) =>
  RowListRemove label (Cons key head tail) output
```

What instance chains are not: closed type families. A chain is matched against the *constraint as it stands*; if a variable is still unknown, a possibly-matching instance blocks the rest of the chain and the result is an error, not a deferred reduction ([type-system §7.2](type-system.md#72-instance-chains-instead-of-overlapping-instances)).

### 1.4 Type-level strings: `Symbol` and its primitives

`Prim.Symbol` gives `Append`, `Compare` and `Cons` (split off one character), all solved by the compiler, with fundeps in the useful directions (`Cons`: `head tail -> symbol, symbol -> head tail`). There is no built-in case conversion, length, or index; anything else is a user class that walks the string a character at a time.

Payload, an HTTP library, parses a URL template written as a type-level string into a type-level list of literal, key and multi-segment parts, with parse errors as custom type errors. An excerpt of its state machine **(real, `purescript-payload` `src/Payload/Internal/UrlParsing.purs`)**:

```purescript
class ParseUrl (string :: Symbol) (parts :: UrlList) | string -> parts
instance aNilParse ::
  ( ParseError "" "" "Paths must start with /" doc
  ) => ParseUrl "" UrlParseFail
else instance bConsParse ::
  ( Symbol.Cons h t string
  , Match string h t "" "start" fl
  ) => ParseUrl string fl

-- Keys --------------------------------------------------------
else instance startKey ::
  ( Symbol.Cons y ys xs
  , Match u y ys "" "key" rest
  ) => Match u "<" xs "" "any" rest
else instance endKey ::
  ( Symbol.Cons y ys xs
  , Match u y ys "" "start" rest
  ) => Match u ">" xs acc "key" (UrlCons (Key acc) rest)
else instance contKey ::
  ( Symbol.Cons y ys xs
  , Symbol.Append acc x newAcc
  , Match u y ys newAcc "key" rest
  ) => Match u x xs acc "key" rest
```

The mode (`"start"`, `"key"`, `"lit"`) is itself a `Symbol` used as an enum: there are no type-level ADTs with ordinary syntax, only `data K` kinds with `foreign import data` inhabitants.

### 1.5 Type-level integers

`Prim.Int` (0.15.0, 2022) replaced Peano encodings with literals and solved `Add`, `Mul`, `Compare`, `ToString`. **(real, 0.15 migration guide)**

```purescript
-- 0.14.x
type Two = Succ (Succ Zero)
-- 0.15.x
type Two = 2

addInts :: forall l r total. Add l r total => Proxy l -> Proxy r -> Proxy total
addInts _ _ = Proxy

let x = addInts (Proxy :: Proxy 2) (Proxy :: Proxy 1)
x == (Proxy :: Proxy 3)
```

There is no subtraction or division class; `Add`'s fundeps (`left sum -> right`) give subtraction by running it backwards.

### 1.6 A type-level HTML parser: Deku `pursx`

Deku, a UI framework, parses an HTML template given as a `Symbol` inside the type checker, using a type-level parser-combinator library (TLDR). The parse result is a row of the template's holes, which must match the record of substitutions the caller supplies. **(real, `purescript-deku` README and `deku-core/src/Deku/Pursx.purs`)**

```purescript
(Proxy :: _ "<p>Now you're a Deku ~adj~</p>") ~~
  { adj: text (counter <#> mod 2 >>> eq 0 >>> if _ then "newb" else "master") }

pursx
  :: forall (@html :: Symbol) r0 rl0 h t r rl
   . IsSymbol html
  => Parse html (PxElt'P "~") (PursxState () L.Nil) (R.Success h t)
       (PursxState r0 L.Nil)
  => RL.RowToList r0 rl0
  => RL.RowToList r rl
  => PursxSubstitutions rl0 r
  => PursxableToMap r
  => { | r }
  -> Nut
```

The parser checks tag balance with a type-level stack. **(real, `deku-core/src/Deku/PursxParser.purs`)**

```purescript
instance
  ModifyState sym
    (TagOpeningCheck (TagName name))
    (PursxState i t)
    (PursxState i (L.Cons name t))

instance
  ModifyState sym
    (TagClosingCheck (TagName name))
    (PursxState i (L.Cons name t))
    (PursxState i t)
```

At run time the same string is parsed again by an FFI HTML parser (`htmlparser2`); the type-level parse only checks holes and balance and produces nothing the runtime uses.

### 1.7 Custom type errors

`Prim.TypeError.Fail` turns an instance into a compile error with a message built from `Text`, `Quote`, `QuoteLabel`, `Beside`, `Above`; `Warn` emits a warning (used for deprecations). **(real, compiler test `failing/2567.purs` and its output)**

```purescript
foo :: Int
foo = (0 :: Fail (Text "This constraint should be checked") => Int)
```

```text
  Custom error:

    This constraint should be checked
```

Since 0.15.12, an instance whose context contains `Fail` may omit its members, which makes "this combination is not allowed" instances cheap to write.

## 2. Derived structural types: TypeScript's mapped types in PureScript

This section takes each TypeScript use case from [TypeScript metaprogramming](../typescript-effect/metaprogramming.md#1-type-level-computation) and shows the PureScript way. The common shape: TypeScript computes a type *expression*; PureScript states a *constraint* whose output variable is the computed row, then uses it in a signature.

| TypeScript | PureScript | Verdict |
| --- | --- | --- |
| `Readonly<T>` | n/a | everything is immutable |
| `Partial<T>` as "a subset of fields may be given" | `Union given missing All => Record given` | natural, idiomatic (react-basic, Payload) |
| `Partial<T>` as "every field wrapped in `Maybe`" | `RowToList` + a mapping class | possible; result only through a constraint |
| `Pick<T, K>` | `Record.Extra.pick` via `Union` + `RowToList` + `Keys` | natural; keys come from the *result type*, not a value |
| `Omit<T, K>` | `Record.delete`, `Lacks`, or `Union keep drop full` | natural |
| `keyof T` | `Record.Extra.keys :: … -> List String` | value-level list; no type of "one of the keys" except `Variant` |
| `{[K in keyof T]: F<T[K]>}` | `heterogeneous` `hmap` with a `Mapping` instance | natural for uniform or class-directed maps |
| Key remapping `` `get${Capitalize<K>}` `` | `Symbol.Append` in a `RowToList` class | possible; `Capitalize` must be hand-written per character |
| Filter keys by value type | instance chain on the field type | possible |
| Deep partial | recursive instance chain | possible, verbose |
| Conditional type on literal | instance chain on `Symbol` | natural |
| Template literal parser | `Symbol.Cons` state machine (Payload, Deku) | possible; slow, verbose |
| `pick(obj, keys)` with run-time `keys` | none | impossible: schema must be static |

### 2.1 `Partial` as "optional props": `Union`

The idiom for optional arguments is `Union given missing All`: the caller's record row `given`, plus some unknown `missing`, equals the full row. Since `Union`'s fundep `union left -> right` determines `missing`, no annotation is needed. **(real, `purescript-react-basic-dom` `React/Basic/DOM/Generated.purs`)**

```purescript
div
  :: forall attrs attrs_
   . Union attrs attrs_ Props_div
  => Record attrs
  -> JSX
div = element div'

type Props_div =
  ( _aria :: Object String
  , _data :: Object String
  , about :: String
  , acceptCharset :: String
  , accessKey :: String
  -- … one field per React DOM prop
  )
```

This is closer to TypeScript's `Partial` than a `Maybe`-wrapped record: absent fields are absent, not `Nothing`. The forum reports this style (and `RowToList`) as the main compile-time cost in React bindings with 100+ props ([§6](#6-what-is-pleasant-what-is-painful)).

### 2.2 `Partial` as "every field optional-typed": a mapping class

To compute `{ a :: Maybe A, b :: Maybe B }` from `{ a :: A, b :: B }`, write a class over the `RowList`. **(sketch)**

```purescript
class MaybeFields :: RowList Type -> Row Type -> Constraint
class MaybeFields rl out | rl -> out

instance MaybeFields RL.Nil ()
instance
  ( MaybeFields tail out'
  , Row.Cons label (Maybe a) out' out
  ) => MaybeFields (RL.Cons label a tail) out

-- "Partial<User>" can only be used through the constraint:
emptyPatch :: forall rl p. RowToList User rl => MaybeFields rl p => … => Record p
```

There is no `type Patch r = …` that a user can name. Library authors therefore usually take the *value* route with `heterogeneous` ([§2.5](#25-mapping-every-field-heterogeneous)), where `hmap` computes the output record and its type together.

### 2.3 `Pick` and `keyof`

`purescript-record-extra` derives the kept keys from the result type: `Union b r a` says `b` is part of `a`, `RowToList b l` + `Keys l` reflects `b`'s labels to strings, and an FFI function copies them. **(real, `purescript-record-extra` `src/Record/Extra.purs`)**

```purescript
class Keys (xs :: RL.RowList Type) where
  keysImpl :: Proxy xs -> List String

instance nilKeys :: Keys RL.Nil where
  keysImpl _ = mempty

instance consKeys ::
  ( IsSymbol name
  , Keys tail
  ) => Keys (RL.Cons name ty tail) where
  keysImpl _ = first : rest
    where
      first = reflectSymbol (Proxy :: _ name)
      rest = keysImpl (Proxy :: _ tail)

foreign import pickFn :: forall r1 r2. Fn2 (Array String) (Record r1) (Record r2)

pick :: forall a r b l.
     Row.Union b r a
  => RL.RowToList b l
  => Keys l
  => Record a
  -> Record b
pick = runFn2 pickFn ks
  where
    ks = fromFoldable $ keys (Proxy :: _ b)
```

A typed `pick(obj, ["a", "b"])` that takes the keys as a value is the TypeScript shape; in PureScript the keys are a type, given by annotation or VTA. **(sketch)**

```purescript
ab :: { a :: Int, b :: String }
ab = pick { a: 1, b: "x", c: true }       -- keys inferred from the annotation
```

`keyof T` as a *type* (one of the labels) has no direct equivalent; the nearest is `Variant` over the same row with `Unit` payloads, built by another mapping class.

### 2.4 `Omit`

Removing one field is in `record`, constrained by `Lacks` because rows allow duplicates. **(real, `purescript-record` `Record.purs`)**

```purescript
delete
  :: forall r1 r2 l a
   . IsSymbol l
  => Lacks l r1
  => Cons l a r1 r2
  => Proxy l
  -> Record r2
  -> Record r1
delete l r = unsafeDelete (reflectSymbol l) r
```

`Omit<T, "a" | "b">` is `pick` with the complement written as the result type, or `Union keep (a :: _, b :: _) full`. **(sketch)**

When the inferred types collide, the error names the rows. `Nub` failing on a duplicate label, from a compiler test where a merge introduced `thing1` twice **(real, `failing/3701.out`, abridged)**:

```text
  Could not match type

    ( ... )

  with type

    ( thing1 :: String
    ...
    )

while solving type class constraint

  Prim.Row.Nub ( thing1 :: String
               , thing1 :: String
               , thing2 :: Int
               )
               ( thing1 :: String
               , thing1 :: String
               , thing2 :: Int
               )
```

The `( ... )` elision is the 0.15.x improvement that prints only the labels that differ (changelog 0.15.9, "Outputs what label the type-error occurred on when types don't match").

### 2.5 Mapping every field: `heterogeneous`

`heterogeneous` separates traversal from the per-field function. A uniform map is a plain function. **(real, `purescript-heterogeneous` README)**

```purescript
hmap (add 1 >>> show) { a: 1, b: 2, c: 3 }
-- { a: "2", b: "3", c: "4" }
```

A map whose function differs per field type is a data type plus a `Mapping` instance, because there are no polymorphic first-class functions that pick an instance per field. **(real, `purescript-heterogeneous` README)**

```purescript
data AddOneAndShow = AddOneAndShow

instance addOneAndShow ::
  (Semiring n, Show n) =>
  Mapping AddOneAndShow n String where
  mapping AddOneAndShow = add one >>> show

hmap AddOneAndShow { a: 1, b: 2.0, c: { x: 12, y: 42 } }
-- { a: "2", b: "3.0", c: "{ x: 13, y: 43 }" }
```

With the label in hand (`MappingWithIndex`, the label as `Proxy sym`), a record can be zipped with a record of functions; this compiles to a single object spread under `purs-backend-es` ([§5](#5-what-the-generated-code-looks-like)). **(real, README)**

```purescript
newtype ZipProps fns = ZipProps { | fns }

instance zipProps ::
  (IsSymbol sym, Row.Cons sym (a -> b) x fns) =>
  MappingWithIndex (ZipProps fns) (Proxy sym) a b where
  mappingWithIndex (ZipProps fns) prop = Record.get prop fns
```

The README's own caveat on inference: "The compiler will not always be able to infer all types for the maps and folds we write … You will need to provide annotations for any folding, mapping, accumulator, and input types that are not determined in some other way."

### 2.6 Key remapping and filtering by value type

Both are possible because instance heads can inspect names and types, which Ur cannot ([Ur/Web metaprogramming](../urweb/metaprogramming.md)). Key remapping with `Append`. **(sketch)**

```purescript
class Getters :: RowList Type -> Row Type -> Constraint
class Getters rl out | rl -> out
instance Getters RL.Nil ()
instance
  ( Getters tail out'
  , Symbol.Append "get_" label getter          -- no Capitalize: Prim.Symbol has no case functions
  , Row.Cons getter (Unit -> a) out' out
  ) => Getters (RL.Cons label a tail) out
```

Filtering by value type with an instance chain. **(sketch)**

```purescript
class FunctionFields :: RowList Type -> Row Type -> Constraint
class FunctionFields rl out | rl -> out
instance FunctionFields RL.Nil ()
else instance
  ( FunctionFields tail out'
  , Row.Cons label (a -> b) out' out
  ) => FunctionFields (RL.Cons label (a -> b) tail) out
else instance FunctionFields tail out => FunctionFields (RL.Cons label x tail) out
```

### 2.7 Typed routes

Two styles exist. Payload derives a server, a client, and parameter decoding from a type-level URL string ([§1.4](#14-type-level-strings-symbol-and-its-primitives)); a mismatch between the template's `<id>` and `params` is a compile error. **(real, `purescript-payload` README)**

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

main = Payload.launch spec { getMessages }
```

`routing-duplex` instead derives one bidirectional codec (parser and printer) from an ADT's `Generic` representation; the record of per-constructor codecs is checked against the constructor names. **(real, `purescript-routing-duplex` README)**

```purescript
data Route = Home | Profile String
derive instance genericRoute :: Generic Route _

route :: RouteDuplex' Route
route = root $ G.sum
  { "Home": G.noArgs
  , "Profile": path "profile" (string segment)
  }
```

The type-level link is the constructor-name `Symbol` in `Generic`'s representation, matched with `Row.Cons sym (RouteDuplex a a) rx r` against the record. **(real, `src/Routing/Duplex/Generic.purs`)**

```purescript
instance gRouteConstructor ::
  ( IsSymbol sym
  , Row.Cons sym (RouteDuplex a a) rx r
  , GRouteDuplexCtr a b
  ) =>
  GRouteDuplex (Constructor sym b) r where
```

### 2.8 JSON codecs derived from record types

`simple-json` reads and writes JSON for any record whose field types have instances, by `RowToList` recursion. Its `Maybe` field rule is a documented trap: it "will decode `undefined` and `null` as `Nothing` and write `Nothing` as `undefined`". **(real, `purescript-simple-json` README and `src/Simple/JSON.purs`)**

```purescript
type MyJSON =
  { apple :: String
  , banana :: Int
  , cherry :: Maybe Boolean
  }

decodeToMyJSON :: String -> Either (NonEmptyList ForeignError) MyJSON
decodeToMyJSON = SimpleJSON.readJSON

instance readFieldsCons ::
  ( IsSymbol name
  , ReadForeign ty
  , ReadForeignFields tail from from'
  , Row.Lacks name from'
  , Row.Cons name ty from' to
  ) => ReadForeignFields (Cons name ty tail) from to where
```

`codec-argonaut` takes the opposite position: codecs are values, not instances, "guaranteed to roundtrip successfully" when built from its primitives; the record codec is a record of codecs, checked against the record type. **(real, `purescript-codec-argonaut` README)**

```purescript
type Person = { name ∷ String, age ∷ Int, active ∷ Boolean }

codec ∷ CA.JsonCodec Person
codec =
  CA.object "Person"
    (CAR.record
      { name: CA.string
      , age: CA.int
      , active: CA.boolean
      })
```

The two libraries are the two ends of a real design choice: type-directed (one codec per type, global, coherent because orphans are banned) versus value-directed (several codecs per type, explicit, round-trip by construction).

### 2.9 A typed `printf`

A format string as a `Symbol`, parsed with `Symbol.Cons` into a function type. **(sketch)**

```purescript
class Format (fmt :: Symbol) (fn :: Type) | fmt -> fn where
  format :: Proxy fmt -> String -> fn

instance Format "" String where
  format _ acc = acc
else instance (Symbol.Cons "%" rest fmt, Symbol.Cons "d" rest' rest, Format rest' fn)
  => Format fmt (Int -> fn) where
  format _ acc = \i -> format (Proxy :: _ rest') (acc <> show i)
else instance (Symbol.Cons c rest fmt, IsSymbol c, Format rest fn) => Format fmt fn where
  format _ acc = format (Proxy :: _ rest) (acc <> reflectSymbol (Proxy :: _ c))

printf :: forall @fmt fn. Format fmt fn => fn
printf = format (Proxy :: _ fmt) ""
-- printf @"x = %d!" 42 :: String
```

Two practical problems the sketch hides: instance chains match on the head only, so the `%` case must be found through constraints, which is exactly where "partially overlaps" errors appear ([type-system §7.2](type-system.md#72-instance-chains-instead-of-overlapping-instances)); and each character is one instance resolution, so long strings are slow ([§6](#6-what-is-pleasant-what-is-painful)).

### 2.10 Open unions: `Variant`

`Variant` is the dual of records over the same rows: an open sum where a handler can deal with some tags and pass the rest on, with `case_` for exhaustiveness. **(real, `purescript-variant` README)**

```purescript
_foo = Proxy :: Proxy "foo"
_bar = Proxy :: Proxy "bar"
_baz = Proxy :: Proxy "baz"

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

At run time a variant is `{ type: "foo", value: 42 }` (`inj p value = coerceV $ VariantRep { type: reflectSymbol p, value }`): a tag string chosen by the type and a payload, i.e. a discriminated union like TypeScript's, but with exhaustiveness and row polymorphism. `onMatch`'s record sugar needs annotations for polymorphic handlers "due to record impredicativity" (README).

## 3. Compile-time execution, macros, staging

None in the language. The 0.15 compiler has no macro system, no quasiquotation, no `comptime`, no staging, and no plugin API. What replaces them:

| Need | PureScript answer |
| --- | --- |
| Derive instances | built-in `derive`, `derive newtype`, `Generic` + library functions ([§4](#4-generics-and-deriving)) |
| Compute types | type class resolution ([§1](#1-type-level-computation)) |
| Generate code | external generators that read or print PureScript: `purescript-language-cst-parser` (the parser `purs-tidy` is built on), the `purescript-cst` Haskell package, `purs graph`, CoreFn JSON |
| Optimise | `purs-backend-es` inlining directives in comments (`-- @inline Module.name arity=2`) ([runtime](runtime.md#7-purs-backend-es-the-optimising-backend)) |
| Custom syntax | qualified `do` (`Deku.do`, since 0.12.2) and `ado`; no new syntax forms |

`do` is rebindable by scope: "the desugaring will use whichever `bind` is in scope" (Syntax reference), and qualified do picks the module's `bind`. That is the only syntax-level DSL hook.

## 4. Generics and deriving

`Generic` is a compiler-derivable class whose representation is a sum-of-products built from six types; constructor names are type-level `Symbol`s. **(real, `purescript-prelude` `Data/Generic/Rep.purs`)**

```purescript
newtype NoConstructors = NoConstructors Void
data NoArguments = NoArguments
data Sum a b = Inl a | Inr b
data Product a b = Product a b
newtype Constructor (name :: Symbol) a = Constructor a
newtype Argument a = Argument a

class Generic a rep | a -> rep where
  to :: rep -> a
  from :: a -> rep
```

Record fields are not split into the representation (an argument that is a record stays one `Argument`), so record-generic code uses `RowToList` and ADT-generic code uses `Generic`: two mechanisms for one job.

A library ships `genericX`, and the user writes a one-line instance. **(real, deriving guide)**

```purescript
derive instance genericMyADT :: Generic MyADT _

instance showMyADT :: Show MyADT where
  show = genericShow
```

Strictness leaks into this: on a recursive type, `show = genericShow` (point-free) overflows the stack and must be eta-expanded to `show c = genericShow c` ("RangeError: Maximum call stack size exceeded", deriving guide).

`derive newtype instance` reuses the wrapped type's instance; built-in deriving covers the classes listed in [type-system §7.5](type-system.md#75-deriving); 0.15.17 added `data T = … derive (Eq, Ord)` clauses.

## 5. What the generated code looks like

Type-level computation leaves dictionaries behind in `purs` output; `purs-backend-es` inlines them away when told to. The `heterogeneous` record zip from [§2.5](#25-mapping-every-field-heterogeneous), compiled by `purs-backend-es` with four inline directives, becomes a single spread. **(real, `purescript-backend-optimizer` snapshot `Snapshot.Heterogeneous01`)**

```javascript
const test2 = /* #__PURE__ */ (() => {
  const $0 = $mData$dTuple.Tuple("bar");
  return r1 => ({...r1, a: 1 + r1.a | 0, b: $0(r1.b), c: !r1.c});
})();
const test1 = {a: 13, b: /* #__PURE__ */ $mData$dTuple.$Tuple("bar", 42.0), c: false};
```

`test1` (applied to a literal record) is evaluated completely at compile time. This is the closest thing to `comptime` in the ecosystem: an optimiser that partially evaluates CoreFn under "fast and loose" purity and totality assumptions.

## 6. What is pleasant, what is painful

| | Evidence |
| --- | --- |
| **Pleasant:** structural records with exact types and no declarations | row polymorphism is inferred ([type-system §6.2](type-system.md#62-row-polymorphism)) |
| **Pleasant:** one row kind powers records, variants, effects, slots | [type-system §6.4](type-system.md#64-rows-of-other-kinds-variant-run-slots) |
| **Pleasant:** type-level strings can be inspected, unlike Ur | Payload, Deku |
| **Pleasant:** good optimiser output for type-directed code | [§5](#5-what-the-generated-code-looks-like) |
| **Painful:** compile time grows with row size | Discourse (purs 0.13.8): iterating a trivial class over a 200-field row took "about 800 ms" against a 25 ms baseline; a react-basic/Ionic example "nearly 2 minutes"; `undefined-is-not-a-problem` puts the pain at "around 80–100 fields" |
| **Painful:** error output on large rows | a 120 kLOC row-heavy codebase reported errors "around 152Kb" and a fork with "about 10x" faster compilation (Discourse thread on PR #4421); the label-elision part was merged in 0.15.9, the fork's speed-ups were not |
| **Painful:** results only through constraints | no computed type synonyms ([§2.2](#22-partial-as-every-field-optional-typed-a-mapping-class)) |
| **Painful:** instance-resolution limits | search stops after 1000 steps with `PossiblyInfiniteInstance`; chains stop on partial overlap; fundep outputs often need annotations |
| **Painful:** no closed type families, no type-level lambdas | every type function is a named class; `Mapping` data types stand in for polymorphic functions |
| **Painful:** two generic mechanisms | `Generic` for ADTs, `RowToList` for records |
| **Painful:** `Proxy` noise | VTA (0.15.10) helps but the core libraries still take `Proxy` |

The infinite-instance error, from a compiler test with a fixpoint type **(real, `failing/438.out`)**:

```text
  Type class instance for

    Data.Eq.Eq (Array (Fix Array))

  is possibly infinite.

while solving type class constraint

  Data.Eq.Eq (Fix Array)
```

## 7. Runtime type reflection

Types are erased; there is nothing to reflect except what a constraint asks the compiler to pass. The forms that exist:

| Need | Mechanism | Carries |
| --- | --- | --- |
| A label's string | `IsSymbol` / `Reflectable` | one `Symbol`, `Int`, `Boolean` or `Ordering` |
| A record's field names | `RowToList` + `Keys` (record-extra) | `List String` |
| An ADT's shape | `Generic` | sum-of-products value with constructor names |
| Decode untyped data | `Foreign`, `simple-json`, `codec-argonaut` | run-time checks against a static type |

There is no `Typeable`/`TypeRep` in the core libraries, no `Dynamic`, and the parametricity argument in the book depends on that: since types are erased, "a polymorphic function in PureScript *cannot* inspect the runtime representation of its arguments (without using the FFI)" (book ch. 10).

## 8. Runtime code reflection

None. Functions compile to JavaScript closures; there is no quotation, no access to a function's source or AST, and no closure serialisation. The ways programs become data are library-level:

| Technique | Example |
| --- | --- |
| Free monads | book ch. 14; `Free TalkF` in the `run` README |
| Extensible effects as data | `Run r a = Run (Free (VariantF r) a)` ([effects](effects.md#4-run-extensible-effects-on-variant-functors)) |
| Codecs and routes as values | `codec-argonaut`, `routing-duplex` |
| The compiler's IR on disk | `purs compile --codegen corefn` writes CoreFn JSON per module, consumed by alternate backends ([runtime](runtime.md#2-pipeline-and-irs)) |

## 9. Scorecard against the six goals

| Goal | PureScript | Why |
| --- | --- | --- |
| Dependent types | **None** | type-level `Symbol`/`Int` are separate from values; no Π types, no GADTs |
| Mapped types | **Strong (computed via classes)** | `RowToList` + fundeps + instance chains express `Partial`, `Pick`, `Omit`, remapping, filtering; the result is reachable only as a constraint output, and cost grows with row size |
| Runtime type reflection | **Minimal** | only reflected literals, field-name lists and `Generic` representations; no type representation at run time |
| Runtime code reflection | **None** | closures are opaque JS functions; Free/Run are the library workaround |
| Literal types | **Type level only** | `Symbol`, `Int`, `Boolean`, `Ordering` kinds with compiler-solved operations; no literal-typed values |
| Derived structural types | **Strong** | `Generic` and `RowToList` derive codecs, routes, `Show`, `Eq`; Payload derives a server and client from one type-level spec |

## Options this suggests

- **A row kind with solver-built relations plus `RowToList` is enough to recover most of TypeScript's mapped types without conditional-type unsoundness.** An option is to keep that, and in a dependent language make the relations ordinary total functions on rows so results can be *named* (`type Patch r = map Maybe r`), removing PureScript's "only through a constraint" limitation.
- **Inspectable type-level strings** (Payload, Deku) are the feature Ur lacks and TypeScript has. An option is to make type-level text a first-class value (a dependent `String` index) instead of a `Cons`-at-a-time relation; PureScript's compile times show the cost of the relational encoding.
- **Instance chains as the type-level `match`** are ordered and closed per chain. An option is real closed functions with apartness checks, which avoid the "partially overlaps" dead end.
- **Codecs as values vs codecs from types.** PureScript has both; an option is to derive the codec from the type *and* prove round-trip as a lemma, which neither library can do.
- **An optimiser that partially evaluates type-directed code** (`purs-backend-es`) makes generic code free at run time. An option is to make that guaranteed (staging) rather than heuristic (inline directives).
- **What to leave:** no macros and no reflection; every DSL in the ecosystem pays for it with type-level parsers or external generators.

## Sources

- Compiler `purescript/purescript` (`master`, 2026-11-15): `CHANGELOG.md` (0.12.0 instance chains and Prim modules; 0.12.2 qualified do; 0.14.0 polykinds/Coercible; 0.15.0 type-level Int, Reflectable; 0.15.9–0.15.17), `src/Language/PureScript/Environment.hs`, `Docs/Prim.hs`, `TypeChecker/Entailment.hs`, `tests/purs/failing/{2567,3701,438,3531-2}.out`. https://github.com/purescript/purescript
- Documentation repo: `language/Type-Classes.md`, `language/Syntax.md`, `guides/Type-Class-Deriving.md`, `guides/Custom-Type-Errors.md`, `migration-guides/0.14-Migration-Guide.md`, `0.15-Migration-Guide.md`. https://github.com/purescript/documentation
- `purescript-typelevel-prelude` (`Type.RowList`, `Type.Data.Boolean`, `Type.Row.Homogeneous`). https://github.com/purescript/purescript-typelevel-prelude
- `purescript-record` (`Record.purs`, `Record/Builder.purs`). https://github.com/purescript/purescript-record
- `purescript-record-extra` (`Record.Extra`: `keys`, `pick`, `mapRecord`), last commit 2022-11. https://github.com/justinwoo/purescript-record-extra
- `purescript-heterogeneous` README and `Heterogeneous/Mapping.purs`. https://github.com/natefaubion/purescript-heterogeneous
- `purescript-variant` README and `Data/Variant.purs`. https://github.com/natefaubion/purescript-variant
- `purescript-payload` README and `Payload/Internal/UrlParsing.purs` (last commit 2023-11; "experimental, in flux"). https://github.com/hoodunit/purescript-payload
- `purescript-routing-duplex` README and `Routing/Duplex/Generic.purs` (last commit 2022-11). https://github.com/natefaubion/purescript-routing-duplex
- `purescript-simple-json` README and `Simple/JSON.purs` (last commit 2026-11). https://github.com/justinwoo/purescript-simple-json
- `purescript-codec-argonaut` README (last commit 2025-02). https://github.com/garyb/purescript-codec-argonaut
- `purescript-react-basic-dom` `React/Basic/DOM/Generated.purs` (last commit 2024-11). https://github.com/purescript-react/purescript-react-basic-dom
- `purescript-deku` README, `deku-core/src/Deku/Pursx.purs`, `PursxParser.purs` (last commit 2026-10). https://github.com/mikesol/purescript-deku
- `purescript-backend-optimizer` README and snapshot `Snapshot.Heterogeneous01`. https://github.com/aristanetworks/purescript-backend-optimizer
- `purescript-prelude` `Data/Generic/Rep.purs`. https://github.com/purescript/purescript-prelude
- PureScript by Example ch. 10, 14. https://book.purescript.org/
- Discourse: "RowList iteration seems to be relatively slow" (https://discourse.purescript.org/t/rowlist-iteration-seems-to-be-relatively-slow/1492), "Long compile time" (https://discourse.purescript.org/t/long-compile-time/1699), "Upcoming changes to error messages for large records/rows" (https://discourse.purescript.org/t/upcoming-changes-to-error-messages-for-large-records-rows/3696); `purescript-undefined-is-not-a-problem` limitations (https://pursuit.purescript.org/packages/purescript-undefined-is-not-a-problem/1.1.0). Numbers are as reported by those posts (search summaries and one fetched thread), not re-measured.
