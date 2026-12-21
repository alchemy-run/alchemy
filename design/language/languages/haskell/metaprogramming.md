# Haskell (GHC): metaprogramming

GHC Haskell has no single "compile-time language". It has four overlapping mechanisms, each added for a different reason: **type-level programming** (type families, promoted data, type-level strings and numbers, GADTs, required type arguments), **derivation from the shape of a type** (`GHC.Generics`, `deriving`, `DerivingVia`), **Template Haskell** (quoting and splicing Haskell syntax trees, run at compile time), and **compiler plugins** (type-checker plugins, Core-to-Core passes, rewrite rules). On top of these sit two run-time mechanisms: `Typeable`/`Type.Reflection` for typed type representations and `StaticPointers` for closures that can cross machines. This page measures all of them against the six goals: dependent types, mapped types, runtime type reflection, runtime code reflection, literal types and derived structural types. Back to [overview](overview.md).

Version read: GHC 9.14.2 User's Guide (released 2026-12-01; 9.14 is the first LTS series), GHC 10.0.1-rc1 announcement (2026-12-15), `base-4.22.1.0` docs. Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not compiled. Extension names (`DataKinds`, `TypeFamilies`…) are per-module opt-ins; the **language edition** `GHC2024` (default from GHC 10.0) switches a curated set on.

---

## 1. Type-level programming

### Kinds, `DataKinds` and promotion

A **kind** is the type of a type: `Int :: Type`, `Maybe :: Type -> Type`. `DataKinds` (in GHC2024) **promotes** every ordinary data type to a kind and its constructors to types, so a type can be indexed by data instead of by ad hoc empty types. **(real, User's Guide §6.4.11)**

```haskell
data Nat = Ze | Su Nat
data Vec :: Type -> Nat -> Type where
  Nil  :: Vec a Ze
  Cons :: a -> Vec a n -> Vec a (Su n)
-- Vec Int Char is now ill-kinded

data HList :: [Type] -> Type where          -- promoted list syntax
  HNil  :: HList '[]
  HCons :: a -> HList t -> HList (a ': t)
```

The guide lists what cannot be promoted: data family instances ("GHC's type theory just isn't up to the task of promoting data families, which requires full dependent types") and constructors with class contexts. A tick (`'P`) disambiguates a promoted constructor from a type of the same name; GHC 9.10's `NoListTuplePuns` and `TypeData` (9.6) are cleaner alternatives that stop the two namespaces from punning.

### GADTs: types that learn from a match

A **GADT** (generalised algebraic data type) lets each constructor fix the type indices of its result, so pattern matching *refines* types in the branch. This is the main way Haskell encodes "the type depends on a value". (sketch)

```haskell
data Expr :: Type -> Type where
  IntE  :: Int  -> Expr Int
  BoolE :: Bool -> Expr Bool
  If    :: Expr Bool -> Expr a -> Expr a -> Expr a
  Add   :: Expr Int -> Expr Int -> Expr Int

eval :: Expr a -> a
eval (IntE n)   = n              -- here a ~ Int
eval (BoolE b)  = b              -- here a ~ Bool
eval (If c t e) = if eval c then eval t else eval e
eval (Add x y)  = eval x + eval y
```

### Type families: functions on types

A **type family** is a function from types to types, evaluated by the type checker. Three flavours exist. An *open* family gets equations from anywhere (`type instance`); a *closed* family lists its equations in order; an *associated* family lives inside a class and is defined per instance. **(real, §6.4.10)**

```haskell
type family F a where          -- closed: tried top to bottom
  F Int  = Double
  F Bool = Char
  F a    = String

class Collects ce where        -- associated
  type Elem ce :: Type
instance Eq (Elem [e]) => Collects [e] where
  type Elem [e] = e
```

The matching rule is subtle: GHC picks `F a = String` only once it is sure `a` can never become `Int` or `Bool`, so `F a` with an unknown `a` is **stuck** (it does not reduce). The guide also warns that reduction order is heuristic: "if a type family application does not terminate, it is possible that type-checking may unpredictably diverge". Termination is guaranteed only by syntactic size restrictions, which `UndecidableInstances` switches off.

### Injective families

An **injective** family can be run backwards: knowing the result determines the argument. Without the annotation, a type variable that appears only under a family is ambiguous. **(real, §6.4.10.7)**

```haskell
type family Id a = r | r -> a    -- TypeFamilyDependencies
type instance Id Int  = Int
type instance Id Bool = Bool
id :: Id t -> Id t                -- rejected without "| r -> a": t is ambiguous
```

Non-injectivity leaks into ordinary code. The 9.6 release notes show a record update rejected because the family is not injective: **(real, 9.6.1 notes)**

```
Couldn't match type `F b0' with `Char'
Expected: [F Int]
  Actual: [F b0]
NB: ‘F’ is a non-injective type family
The type variable ‘b0’ is ambiguous
```

### `PolyKinds` and kind-indexed families

With `PolyKinds` a definition can be polymorphic in kinds (`Proxy :: forall k. k -> Type`). Kinds and types are the same language since GHC 8.0 (`TypeInType` was folded into `PolyKinds`/`DataKinds` and deprecated in 9.6), so kinds can mention kinds. A family's return kind can be an implicit parameter: **(real, §6.4.11)**

```haskell
data Ex :: Type where
  MkEx :: forall a. a -> Ex
type family UnEx (ex :: Ex) :: k
type instance UnEx (MkEx x) = x
-- elaborated: type family UnEx {k :: Type} (ex :: Ex) :: k
```

### Type-level naturals and strings (literal types)

`GHC.TypeLits` gives numeric literals of kind `Natural`, string literals of kind `Symbol` and character literals of kind `Char`. A `Symbol` is Haskell's **string literal type**: the type `"x"` is inhabited only at the type level, and a class (`KnownSymbol`) brings its value down to run time. **(real, §6.4.16)**

```haskell
data Label (l :: Symbol) = Get
class Has a l b | a l -> b where
  from :: a -> Label l -> b
data Point = Point Int Int deriving Show
instance Has Point "x" Int where from (Point x _) _ = x
instance Has Point "y" Int where from (Point _ y) _ = y
example = from (Point 1 2) (Get :: Label "x")

-- GHC.TypeLits> natVal (Proxy :: Proxy (2 + 3))
-- 5
```

The full operator set in `base-4.22` is small and closed: `+ * ^ - Div Mod Log2`, `<=?`, `CmpNat`/`CmpSymbol`/`CmpChar`, `AppendSymbol`, `ConsSymbol`, `UnconsSymbol :: Symbol -> Maybe (Char, Symbol)`, `CharToNat`, `NatToChar`. `UnconsSymbol` (GHC 9.2) is what makes type-level string *parsing* possible (a type family can walk a `Symbol` character by character), but there is no type-level regex, split or case conversion; libraries build them from `UnconsSymbol`. Arithmetic is evaluation only. The guide: GHC "does not know more general facts about arithmetic, such as the commutativity and associativity of `(+)`", and `KnownNat (a + b)` does not reduce to `(KnownNat a, KnownNat b)`. Type-checker plugins fill that gap (§6).

Values go up as well as down: `someSymbolVal :: String -> SomeSymbol` hides a run-time string's type-level twin in an existential, and since `base-4.18` the singletons `SSymbol`, `SNat` and `SChar` are first class:

```haskell
-- (real signatures, GHC.TypeLits)
symbolVal       :: forall (n :: Symbol) proxy. KnownSymbol n => proxy n -> String
withSomeSSymbol :: String -> (forall (s :: Symbol). SSymbol s -> r) -> r
withKnownSymbol :: forall (s :: Symbol) r. SSymbol s -> (KnownSymbol s => r) -> r
```

### Custom type errors

`TypeError :: ErrorMessage -> k` is a type family that never reduces and reports its message when it is reached. It is how DSL libraries replace "No instance for…" with their own text. **(real, §6.4.23)**

```haskell
instance TypeError (Text "Cannot 'Show' functions." :$$:
                    Text "Perhaps there is a missing argument?")
         => Show (a -> b) where
   showsPrec = error "unreachable"
main = print negate
```

```
Test.hs:12:8: error:
    • Cannot 'Show' functions.
      Perhaps there is a missing argument?
    • In the expression: print negate
```

GHC 9.8 added `Unsatisfiable msg :: Constraint` (proposal #433), reported during constraint solving and therefore more predictably than a family that may or may not get stuck.

### `RequiredTypeArguments`: visible dependent quantification

`forall a ->` (9.10, experimental) makes a type argument *required* at call sites, like a value argument, but erased at run time. GHC 9.12 added type syntax inside terms (`f (Int -> Bool)`), and 9.14 allows it in GADT constructors. **(real, §6.4.19)**

```haskell
vshow :: forall a -> Show a => a -> String
vshow t x = show (x :: t)
s1 = vshow Int    42      -- "42"
s2 = vshow Double 42      -- "42.0"

data T a where
  Typed :: forall a -> a -> T a          -- GHC 9.14
f2 (Typed Int n) = n*2                    -- match on the type argument
```

Name resolution happens before type checking, so a data constructor called `Int` in scope wins over the type; `vshow (type Int) 42` disambiguates. The guide is explicit about what this is not: "Haskell does not have direct support for functions whose result type depends on the argument value… The RequiredTypeArguments extension does not add dependent functions, which would be a much bigger step." **(real)**

```haskell
depfun :: forall (b :: Bool) -> F b  -- Allowed
depfun b = ... (f b) ...             -- Not allowed: b does not exist at run time
```

### Singletons: today's workaround for Π-types

A **Π-type** (dependent function type) is a function whose *result type* depends on the *value* of its argument (`(n : Nat) -> Vec n a`). Haskell lacks it, so programmers build **singletons**: a GADT with exactly one value per type, linking a run-time value to a type index. The `singletons` library generates them with Template Haskell. (sketch)

```haskell
data SNat :: Nat -> Type where
  SZe :: SNat Ze
  SSu :: SNat n -> SNat (Su n)

replicateV :: SNat n -> a -> Vec a n     -- the value SNat n carries the type n
replicateV SZe     _ = Nil
replicateV (SSu n) x = Cons x (replicateV n x)
```

Every value-level function needed at the type level is written twice (a family and a function) or generated. The Dependent Haskell design ("Hasochism" in the proposal's citations) exists to remove this duplication.

### Dependent Haskell: status as of 2026-12-20

GHC proposal #378 (accepted 2021-05-26) is a *design sketch* the steering committee uses to judge other proposals; it is not an implementation plan with dates. It adds `foreach`, a **retained** (not erased) dependent quantifier, alongside today's erased `forall`. **(real, proposal #378)**

```
  forall a. ty      Dependent  Invisible  Erased
  forall a -> ty    Dependent  Visible    Erased
  foreach a. ty     Dependent  Invisible  Retained
  foreach a -> ty   Dependent  Visible    Retained

zeroVec :: foreach (n::Nat) -> Vec n      -- replaces the singleton encoding
```

The "Predictable Erasure Principle" is the design's key commitment: "the programmer knows, for sure, which bits of the program will be retained at runtime". The Serokell roadmap page (last updated 2026-11-30) records what has landed:

| Piece | Status | Since |
| --- | --- | --- |
| Visible `forall` in kinds | Done | 8.10 |
| Invisible binders in types / functions | Feature preview | 9.8 / 9.10 |
| Required type arguments (`forall a ->` in terms) | Feature preview, open issues | 9.10 |
| Type syntax in expressions | Done for expressions | 9.12 |
| Visible `forall` in GADTs | Done | 9.14 |
| Promoted `Char`, `Natural` | Done | 9.2 |
| Π-types (`foreach`), Σ-types, dependent Core | **Pending**; new Core "a subject of ongoing research" | — |
| Function promotion, type-level lambdas, homogeneous equality | Pending | — |

The page says "we can't give an estimate" for the rest. Conclusion: in December 2026 GHC has erased, visible type arguments and rich type-level computation, but no dependent functions over run-time values.

---

## 2. Typed routes: Servant

Servant describes an HTTP API as a **type** built from type-level strings and combinators; the server's handler types, a client and documentation are all computed from that one type by type families and classes. It is the reference for "types as interface descriptions". **(real, Servant tutorial "A web API as a type")**

```haskell
type UserAPI = "users" :> QueryParam "sortby" SortBy :> Get '[JSON] [User]

type API = "position" :> Capture "x" Int :> Capture "y" Int :> Get '[JSON] Position
      :<|> "hello" :> QueryParam "name" String :> Get '[JSON] HelloMessage
      :<|> "marketing" :> ReqBody '[JSON] ClientInfo :> Post '[JSON] Email
```

### Server: a type family computes handler types

`Server api = ServerT api Handler`, where `ServerT` is an associated type family of the class `HasServer`. One instance per combinator rewrites the API type into the handler type. **(real, tutorial "Serving an API")**

```haskell
server1 :: Server UserAPI1          -- = Handler [User]
server1 = pure users1

app1 :: Application
app1 = serve (Proxy :: Proxy UserAPI1) server1
```

### Client: the same type, read the other way

`client` computes one function per endpoint, with one argument per capture, query parameter or body. **(real, tutorial "Querying an API")**

```haskell
position :<|> hello :<|> marketing = client api
-- position  :: Int -> Int -> ClientM Position
-- hello     :: Maybe String -> ClientM HelloMessage
-- marketing :: ClientInfo -> ClientM Email
```

`servant-docs`, `servant-openapi3` and others interpret the same type a third and fourth way. The interface is a **value of kind `Type`** with many interpreters, which is the type-level twin of effect's `Schema`.

### Errors and their quality

Servant installs `TypeError` instances so common mistakes produce its own message. Using `->` instead of `:>` gives: **(real, doctest in `servant-server/src/Servant/Server/Internal.hs`)**

```
>>> serve (Proxy :: Proxy (Capture "foo" Int -> Get '[JSON] Int)) (error "...")
...No instance HasServer (a -> b).
...Maybe you have used '->' instead of ':>' between
...Capture' '[] "foo" Int
...and
...Verb 'GET 200 '[JSON] Int
```

The mistakes Servant does *not* anticipate (a handler with the wrong argument order, a missing `FromHttpApiData` instance deep in a 40-endpoint API) surface as "Couldn't match type" errors that print the fully expanded `ServerT` type, often hundreds of lines. Compile time grows with API size because every endpoint is a nested type family reduction; reports of this are folklore rather than measured, so no number is given here.

---

## 3. Records, rows and the "mapped type" question

### What Haskell records are

A record is a nominal data type with named fields; each field name generates a top-level selector function. Two types in one module could not share a field name until `DuplicateRecordFields`, and an update `r { f = x }` is syntax, not a first-class function. There is no anonymous record type and no row type in the language.

### `HasField`, `OverloadedRecordDot`, `OverloadedRecordUpdate`

`HasField x r a` is a built-in class the solver satisfies for every record field in scope, keyed by a `Symbol`. `OverloadedRecordDot` (9.2) desugars `r.name` to `getField @"name" r`. **(real, §6.5.9–6.5.10)**

```haskell
foo :: HasField "name" r String => r -> String
foo r = reverse (getField @"name" r)

data Person  = Person  { name :: String }
data Company = Company { name :: String, owner :: Person }
main = print $ c.name ++ " is run by " ++ c.owner.name
```

`HasField` is read-only. `OverloadedRecordUpdate` (`r{owner.name = x}`) is marked **EXPERIMENTAL** in the 9.14 guide and still requires `RebindableSyntax` plus user-written `getField`/`setField`. The HasField redesign (proposal #583, accepted 2023-10-12) that would add a built-in `SetField` is **not implemented** (its `implemented::` field is empty); 9.14 only flipped `setField`'s argument order to match it. So polymorphic *update* of a field by name is not available in December 2026 without a library.

Virtual fields are allowed (`instance HasField "fullname" Person String`), and the guide sketches an anonymous-record library on top: **(real, §6.5.9.2)**

```haskell
data Record (xs :: [(k, Type)]) where
  Nil  :: Record '[]
  Cons :: Proxy x -> a -> Record xs -> Record ('(x, a) ': xs)
instance {-# OVERLAPPING #-} HasField x (Record ('(x, a) ': xs)) a where
  getField (Cons _ v _) = v
instance HasField x (Record xs) a => HasField x (Record ('(y, b) ': xs)) a where
  getField (Cons _ _ r) = getField @x r
```

### Extensible-record libraries

`vinyl` (records indexed by a type-level list of fields and an interpretation functor `f`), `row-types` (rows as type-level maps, with `.+` and `.-`), `large-records`/`large-anon` (Well-Typed, built for compile-time scalability) and `generic-lens` (lenses derived from `Generic`) are the main options. They share the encoding above: a GADT indexed by a type-level list or map, plus type families for lookup and update.

### `Partial`, `Pick`, `Omit` attempts and their cost

TypeScript's `Partial<T>` maps a declared type's fields. Haskell has three ways to get close, none over an ordinary `data` declaration in one line.

**Higher-kinded data (HKD).** Parameterise the record by a functor and choose it per use; `Partial` is `f = Maybe`. Common in practice (the `barbies` and `higgledy` libraries). (sketch)

```haskell
data User f = User { name :: f String, age :: f Int }
type FullUser    = User Identity
type PartialUser = User Maybe          -- Partial<User>
-- cost: every field access unwraps Identity; deriving needs StandaloneDeriving
--       with quantified constraints (forall a. Show a => Show (f a))
```

**Type families over `Generic` representations.** `higgledy` maps `Rep User` to a representation with `Maybe` at each leaf and offers `HKD User Maybe`; field access goes through `generic-lens`. (sketch)

```haskell
partial :: HKD User Maybe
partial = build @User (Just "Ada") Nothing   -- age missing
```

**Type-level rows.** With `row-types`, `Pick` and `Omit` are type families over a row; the record type is anonymous, so it is not the user's declared `User`. (sketch)

```haskell
type UserR   = "name" .== String .+ "age" .== Int
type NameOnly = Rec (UserR .- "age")        -- Omit<User, "age">
```

| Approach | Works on a plain `data` type | Result is a named type | Error quality | Compile cost |
| --- | --- | --- | --- | --- |
| HKD | No: the type must be written with `f` | Yes | Good | Low |
| `Generic` + families (`higgledy`) | Yes | No (`HKD User Maybe`) | Long expanded `Rep` types | Medium-high |
| Row types (`row-types`, `vinyl`) | No: rows are separate types | No | Long type-level maps | High on large rows |
| Template Haskell (§5) | Yes | Yes (generates a new `data`) | Errors point at generated code | Low run time, staging cost |

`large-records` exists because GHC's type checker and Core grow super-linearly with record size through `Generic` and type-class dictionaries; Well-Typed's write-up on that library is the source for the general claim, which this page did not re-measure.

---

## 4. Derived structural code

### `deriving`, strategies, standalone deriving

GHC derives `Eq`, `Ord`, `Show`, `Read`, `Functor`, `Foldable`, `Traversable`, `Generic`, `Data`, `Lift` and others from a type's shape. `DerivingStrategies` (GHC2024) names *how*: `stock` (built-in), `newtype` (reuse the wrapped type's instance), `anyclass` (empty instance, defaults fill it) or `via`. `StandaloneDeriving` derives in another module or with a hand-written context.

### `GHC.Generics`: the shape of a type as a type

`deriving Generic` produces an associated type `Rep a`: a sum-of-products of `M1`/`K1`/`:+:`/`:*:`/`U1` with metadata (constructor and field names as `Symbol`s), plus `from`/`to` converting to it. **(real, §6.19.3)**

```haskell
data UserTree a = Node a (UserTree a) (UserTree a) | Leaf

instance Generic (UserTree a) where
  type Rep (UserTree a) =
    M1 D ('MetaData "UserTree" "Main" "package-name" 'False) (
          M1 C ('MetaCons "Node" 'PrefixI 'False) (
                M1 S ('MetaSel 'Nothing 'NoSourceUnpackedness 'NoSourceStrictness 'DecidedLazy)
                     (K1 R a)
            :*: ... )
      :+: M1 C ('MetaCons "Leaf" 'PrefixI 'False) U1)
```

A generic function is a class with one instance per representation type, and a `default` method connects it to user types: **(real, §6.19.3.2–6.19.3.4)**

```haskell
class GSerialize f where gput :: f a -> [Bin]
instance (GSerialize a, GSerialize b) => GSerialize (a :*: b) where
  gput (x :*: y) = gput x ++ gput y
instance (GSerialize a, GSerialize b) => GSerialize (a :+: b) where
  gput (L1 x) = O : gput x
  gput (R1 x) = I : gput x

class Serialize a where
  put :: a -> [Bin]
  default put :: (Generic a, GSerialize (Rep a)) => a -> [Bin]
  put = gput . from
```

The guide warns that the nesting of `:+:` and `:*:` is unspecified ("may not be reliable across different versions of GHC"), so a binary encoding derived this way is not stable across compilers.

### The real-world use: `aeson`

**(real, `Data.Aeson` docs)**

```haskell
data Person = Person { name :: Text, age :: Int } deriving (Generic, Show)
instance ToJSON Person where
  toEncoding = genericToEncoding defaultOptions
instance FromJSON Person

-- >>> encode (Person {name = "Joe", age = 12})
-- "{\"name\":\"Joe\",\"age\":12}"

data Coord = Coord { x :: Double, y :: Double } deriving Generic
deriving via Generically Coord instance ToJSON Coord          -- the DerivingVia form

customOptions = defaultOptions { fieldLabelModifier = map toUpper }
instance FromJSON Coord where parseJSON = genericParseJSON customOptions
```

`Options` (field renaming, tagging style for sums, omitting `Nothing`) is a *run-time* record, so the encoding policy is a value, not a type.

### `DerivingVia`: reuse an instance through a representation-equal type

`deriving C via T` takes `T`'s instance and **coerces** it (§ `Coercible` on [type-system](type-system.md#4-newtypes-coercible-and-roles)); it type-checks only if the two types have the same run-time representation. Instances become reusable *strategies*. **(real, §6.6.8)**

```haskell
newtype Hex a = Hex a
instance (Integral a, Show a) => Show (Hex a) where
  show (Hex a) = "0x" ++ showHex a ""

newtype Unicode = U Int
  deriving Num  via Int
  deriving Show via (Hex Int)       -- euroSign = 0x20ac shows as "0x20ac"

data V4 a = V4 a a a a
  deriving stock (Generic, Generic1)
  deriving (Semigroup, Monoid)       via Generically (V4 a)
  deriving (Functor, Applicative)    via Generically1 V4
```

### `DeriveAnyClass` and inferred contexts

`deriving (SPretty)` with `DeriveAnyClass` writes an empty instance and lets `default` methods fill it; the instance *context* is inferred from the default signatures, which is where surprises come from: **(real, §6.6.6)**

```
No instance for (Eq a)
    arising from the 'deriving' clause of a data type declaration
```

---

## 5. Template Haskell: compile-time code generation

### Quotes and splices

**Template Haskell (TH)** runs Haskell code at compile time over a typed syntax tree (`Exp`, `Pat`, `Type`, `Dec`). A **quote** `[| e |]` turns code into a tree (`Quote m => m Exp`); a **splice** `$(e)` runs a tree-producing computation and pastes the result in. **(real, §6.13.1, §6.13.7)**

```haskell
-- Printf.hs (must be a different module from its use)
gen :: Quote m => [Format] -> m Exp
gen [D]   = [| \n -> show n |]
gen [S]   = [| \s -> s |]
gen [L s] = stringE s
pr :: Quote m => String -> m Exp
pr s = gen (parse s)

-- Main.hs
main = putStrLn ( $(pr "Hello") )
```

`'f` and `''T` quote *names*, resolved at quote time. `reify ''T` (in the `Q` monad) returns a declaration's info, which is how libraries generate lenses, JSON instances or effect boilerplate (`makeLenses ''User`, `makeSem ''Teletype`, `makeEffect ''Teletype`).

### Typed Template Haskell

A typed quote `[|| e ||] :: Quote m => Code m a` carries the type of the code it represents, and `$$c` splices it. Well-typed generators produce well-typed code by construction, which makes typed TH the basis of **staged** programs (generating a specialised parser or query plan at compile time). Typed TH cannot construct declarations, only expressions, and `Code` cannot be inspected; untyped TH is still needed for anything structural.

### Levels and the stage restriction

The guide assigns every expression a **level**: quotes add one, splices subtract one. Code at a negative level (inside a top-level splice) runs at compile time. **(real, §6.13.2)**

```haskell
tardy x = [| x |]       -- elaborated to [| $(lift x) |]: serialisation-based persistence
class Lift t where
    lift      :: Quote m => t -> m Exp
    liftTyped :: Quote m => t -> Code m t
```

Two rules follow. **The stage restriction**: a function used in a top-level splice must come from *another* module, "not part of a mutually-recursive group" with the current one, because it has to be compiled and run first. **Declaration groups**: a top-level declaration splice cuts the module into groups, and a splice sees only earlier groups. The guide's own example shows this changing run-time behaviour, because instance visibility differs between groups: `$(return [])` placed between two instances makes `m2 i` print `"C2 incoherent"` instead of `"42"`.

### Explicit level imports (GHC 9.14)

Implicit **cross-stage persistence** (any import may be used at any level) forces GHC to compile every import to object code before any module using TH, and to link compile-time-only libraries into the final binary. Proposal #682 (implemented in 9.14.1) adds `ExplicitLevelImports`: **(real, §6.13.4)**

```haskell
{-# LANGUAGE TemplateHaskell, ExplicitLevelImports #-}
import splice A (makeFunction)   -- level -1: only in splices; compiled to object code first
import B (normalFunction)        -- level 0: ordinary code; only needs type checking first
import quote C (runtimeValue)    -- level 1: only inside quotes

$(makeFunction "generatedFunction")
y = $(bar 42)                    -- Error: bar imported at level 0 but used at level -1
```

The proposal's motivation names the cost precisely: TH "causes compile-time performance to suffer due to unnecessary (re)compilation", and in cross-compilation "all splices are executed on the target even though compilation takes place on a separate host". Explicit levels are "a step towards" separating host and target dependencies; Cabal support for that is future work.

### Quasi-quoters: embedded syntax

A **quasi-quoter** `[name| any text |]` hands the raw string to a user parser returning `Exp`, `Pat`, `Type` or `[Dec]`. It is how Haskell embeds SQL, HTML, regexes and JSON. **(real, §6.13.10)**

```haskell
data QuasiQuoter = QuasiQuoter { quoteExp  :: String -> Q Exp,
                                 quotePat  :: String -> Q Pat,
                                 quoteType :: String -> Q Type,
                                 quoteDec  :: String -> Q [Dec] }

main = do { print $ eval [expr|1 + 2|]
          ; case IntExpr 1 of { [expr|'int:n|] -> print n ; _ -> return () } }
```

No escaping is performed ("the quoted string finishes at the first occurrence of `|]`"), the quoter must be imported (stage restriction), and the embedded language's errors are whatever the quoter's parser reports, positioned by hand.

### What TH costs

| Cost | Source |
| --- | --- |
| Splices run in GHC's bytecode interpreter on the compiler's own runtime; profiled builds need a double compile or `-fexternal-interpreter` | §6.13.9 |
| Cross-compilers must run splices on the target (an emulator, or the external interpreter on node for wasm/JS) | Proposal #682; wasm guide §15.5 |
| Generated code is invisible in source; `-ddump-splices` / `-dth-dec-file` print it | §6.13.6 |
| `TemplateHaskell` makes a module unsafe under Safe Haskell; `TemplateHaskellQuotes` does not | §6.13.3.1 |
| Compile-time IO (reading a schema file) is unchecked and untracked unless the splice calls `addDependentFile` | `Language.Haskell.TH.Syntax` |
| The `template-haskell` AST changes most major releases; libraries pin versions | release notes 9.10–9.14 |

---

## 6. Compiler plugins and user-programmable optimisation

### Type-checker plugins

A **type-checker plugin** receives the constraint solver's unsolved constraints and may solve them (with evidence), add new ones, or report contradictions; it can also rewrite type family applications. This is how SMT solvers and arithmetic decision procedures enter GHC's type checker. **(real, §7.3.4)**

```haskell
data TcPlugin = forall s . TcPlugin
  { tcPluginInit    :: TcPluginM s
  , tcPluginSolve   :: s -> TcPluginSolver
  , tcPluginRewrite :: s -> UniqFM TyCon TcPluginRewriter
  , tcPluginStop    :: s -> TcPluginM ()
  }
type TcPluginSolver = EvBindsVar -> [Ct] -> [Ct] -> TcPluginM TcPluginSolveResult
```

Evidence for a solved equality is typically an axiom: `UnivCo (PluginProv "my-plugin" gcvs) role t1 t2`, read as "trust me". The guide warns that omitting the given coercion variables `gcvs` lets GHC "transform the program into a form that seg-faults". Plugins are therefore part of the trusted base. Known plugins: `ghc-typelits-natnormalise` and `ghc-typelits-knownnat` (arithmetic facts like `n + 0 ~ n`), `polysemy-plugin` and `effectful-plugin` (effect disambiguation), and **Liquid Haskell**, which runs at the end of type checking (see [liquid-haskell](liquid-haskell.md#3-how-it-is-implemented)).

Core plugins (`installCoreToDos`) rewrite GHC's intermediate language; source plugins see the parsed, renamed and type-checked syntax; hole-fit and defaulting plugins customise those two steps. Plugins "do not work with `-fexternal-interpreter`", which matters for cross-compilation.

### Rewrite rules

A `RULES` pragma states an equation GHC applies left to right during optimisation. It is how `base` implements **fusion** (deforestation: removing intermediate lists between a producer and a consumer). **(real, §6.19.1)**

```haskell
{-# RULES
      "map/map"    forall f g xs.  map f (map g xs) = map (f . g) xs
      "fold/build" forall k z (g::forall b. (a->b->b) -> b -> b) .
                   foldr k z (build g) = g k z
  #-}
```

The guide is blunt: "GHC makes absolutely no attempt to verify that the LHS and RHS of a rule have the same meaning… The responsibility is entirely the programmer's!", rules need not terminate, "if more than one rule matches a call, GHC will choose one arbitrarily", and whether a rule fires depends on inlining order (hence phase annotations `[1]`, `[~2]`, `NOINLINE`, `CONLIKE`). Rules are an unchecked, user-extensible optimiser. `inspection-testing` (see [verification](verification.md#6-inspection-testing-checking-the-optimiser)) is the tool that checks whether fusion actually happened.

---

## 7. Runtime reflection

### `Typeable` and `Type.Reflection`

Every type has a compiler-generated `Typeable` instance. `Type.Reflection` (base 4.10) gives a **type-indexed** representation `TypeRep a`, which can be decomposed with pattern synonyms and compared to obtain a *proof* of type equality. **(real, `Type.Reflection` synopsis)**

```haskell
typeRep    :: forall {k} (a :: k). Typeable a => TypeRep a
typeOf     :: Typeable a => a -> TypeRep a
eqTypeRep  :: forall k1 k2 (a :: k1) (b :: k2). TypeRep a -> TypeRep b -> Maybe (a :~~: b)
pattern App :: forall k2 t k1 a b. () => t ~ a b => TypeRep a -> TypeRep b -> TypeRep t
pattern Fun :: ... => TypeRep arg -> TypeRep res -> TypeRep fun
typeRepTyCon :: TypeRep a -> TyCon            -- tyConName, tyConModule, tyConPackage
```

`eqTypeRep` returning `Just HRefl` makes the type checker *know* `a ~ b` in that branch, which is what makes `Data.Dynamic` safe without `unsafeCoerce` in user code. (sketch)

```haskell
fromDyn :: forall a. Typeable a => Dynamic -> Maybe a
fromDyn (Dynamic rep x) = case eqTypeRep rep (typeRep @a) of
  Just HRefl -> Just x          -- here GHC knows x :: a
  Nothing    -> Nothing
```

Limits: a `TypeRep` describes type *constructors and applications*, not fields. There is no "list the fields of this record" at run time from `Typeable`; for that you need `Generic` (compile-time shape) or `Data` (below). `TypeRep`s are fingerprinted, and `TyCon` names are strings, so equality across separately compiled binaries is by package/module/name.

### `Data`: generic traversal at run time

`deriving Data` gives `gfoldl`, `toConstr`, `dataTypeOf` and friends: constructor names, field names and arity at run time, and generic traversals ("Scrap Your Boilerplate"). GHC's own annotations and the TH quasi-quote example above rely on it. It is slower and less type-precise than `Generic`.

### Code is not reflectable at run time

A compiled Haskell program cannot see its own source or Core. Quotes produce TH syntax trees only at compile time; `Lift` can embed *values* into generated code but there is no `reify` of a run-time function. The GHC API (`ghc` as a library) can load and type-check source at run time, which is how GHCi, HLS and `hint` work, at the cost of shipping the compiler.

---

## 8. Closures that cross machines: `StaticPointers`

### Static pointers

`static e` (GHC 7.10) produces a `StaticPtr t`: a **key** into a table of closed expressions compiled into the binary. Sending the key to another process running the *same binary* lets it recover `e`. **(real, §6.15.3)**

```haskell
inc :: Int -> Int
inc x = x + 1
ref2 = static inc                    -- accepted
ref3 = static (inc 1)                -- accepted
ref7 y = let x = y in static x       -- rejected: x is not closed
static id                            -- rejected: no Typeable instance for (a -> a)
```

The guide states the portability limit: "only processes launched from the same program binary are guaranteed to use the same set of keys." The key is a fingerprint of the binary's static table, not a content hash of the code.

### Closures: static code plus a serialised environment

Cloud Haskell's insight ("Towards Haskell in the Cloud", 2011) is that a closure is a static pointer to code *plus* a serialisable environment. `distributed-closure` packages this: **(real, README)**

```haskell
spawn :: NodeId -> Closure (IO ()) -> IO ()
hello :: String -> IO ()
hello name = putStrLn ("Hello, " ++ name)
main = do
  name <- getLine
  spawn "someAddress" (static hello `cap` name)     -- code by key, name serialised
```

`cap` applies a static function to a serialisable value (needing a `Static (Serializable a)` dictionary, itself shipped as a static pointer). Ordinary Haskell lambdas cannot be serialised: the programmer must say which code is static and which data is captured.

### GHC 10.0 simplifies `static`

Proposal #732 (accepted 2025-12-18, implemented in 10.0.1) admits that "the current design is too elaborate and the implementation never worked": allowing `static` to mention *local* bindings that are "morally top-level" led to a series of bugs, including one where a monomorphic local binding silently used a dictionary from its enclosing function. From 10.0 the free term variables of `static e` must be bound at top level. This is direct evidence for a design point: deciding "is this capture-free?" from let-bound locals interacts badly with type classes (dictionaries are hidden captures).

### Compact regions: shipping data, not code

`GHC.Compact` copies a fully evaluated value into a contiguous region that the GC never traverses and that can be written to disk or sent over a network, then reloaded by **the same binary**. Functions and mutable objects cannot be compacted. Details on [memory](memory.md#8-cyclic-and-shared-data). The combination "static pointer for code, compact region or `Binary` for data" is the closest GHC gets to shipping a closure.

---

## 9. DSL support

Haskell's DSL story is library-level, built from four pieces this page has already shown: **type classes** with `RebindableSyntax`/`QualifiedDo` (9.0) to reinterpret `do` and literals, **GADTs** for typed syntax trees, **quasi-quoters** for foreign syntax, and **types as specifications** (Servant). `OverloadedStrings`, `OverloadedLists`, `OverloadedLabels` (`#name` → `fromLabel @"name"`) and GHC 10.0's `QualifiedStrings` (`M."text"` → `M.fromString "text"`) make literals polymorphic. There is no user-extensible parser: new syntax enters only through quasi-quoters or CPP.

```haskell
-- (sketch) QualifiedDo: a do block whose >>= is Html.>>=
{-# LANGUAGE QualifiedDo #-}
import qualified Html as H
page = H.do
  H.h1 "Title"
  H.p  "Body"
```

---

## 10. Scorecard

| Goal | GHC Haskell | Why |
| --- | --- | --- |
| Dependent types | **Partial** | GADTs, type families, promoted data, `forall a ->` and singletons express most indexed types, but there are no Π-types over run-time values; `foreach` is a 2021 design sketch with no implementation. Type-level and term-level code are separate languages that must be kept in sync. |
| Mapped types | **Partial / weak** | No row types; field update by label is experimental. HKD, `Generic`-based families (`higgledy`) and row libraries (`row-types`, `vinyl`) each give part of `Partial`/`Pick`/`Omit` at a cost in ergonomics or compile time. TH can generate a new record type. |
| Runtime type reflection | **Strong for types, weak for structure** | `TypeRep a` is type-indexed and gives equality *proofs*; `Data` gives constructor and field names. No single run-time description of a type's fields unless `Data` or `Generic` is derived. |
| Runtime code reflection | **None** | Compiled code is opaque; TH trees exist only at compile time; closures are opaque except as `StaticPtr` keys. |
| Literal types | **Partial** | `Symbol`, `Natural` and `Char` literals at the type level with `KnownSymbol` reflection and a small fixed operator set; no union-of-literals type, no literal narrowing of ordinary values (a run-time `"GET"` has type `String`). |
| Derived structural types | **Strong for instances, partial for types** | `Generic` + `default` methods + `DerivingVia` derive instances from shape, with encodings as reusable strategies. Deriving *new types* from old needs TH or HKD. |

## What to take (options)

- **Interfaces as types with many interpreters (Servant).** One API type drives server, client and docs. An option is to make the interface a first-class value of a type-level language instead of a class-and-family encoding, keeping the multi-interpreter idea and dropping the instance resolution that makes the errors long.
- **`Generic` as a reflect/reify pair at compile time** (`from`/`to` with a type-level shape including names as `Symbol`s), and **`DerivingVia`** to package encodings as named strategies. Cost: unspecified representation nesting; derived code relies on the optimiser to be fast.
- **`TypeRep a` that yields equality evidence**, so a dynamic check produces a static fact. Cost: needs `Typeable` evidence passed around, or a global table.
- **Explicit levels on imports** (`import splice`, `import quote`) as the dependency model for compile-time code: separate compile-time and run-time dependency graphs, and a path to cross-compilation. Lean's `meta import` is the same idea (see `languages/lean4/metaprogramming.md`).
- **Static pointers plus a serialisable environment** as the closure-shipping model, with GHC 10.0's lesson: require captures to be top-level or explicit, never inferred from "morally static" locals.
- **Type-checker plugins with evidence** as the integration point for SMT, with GHC's caveat that plugin evidence is trusted.

## What to leave (options)

- **Two languages for one program.** Type families duplicate term functions; singletons duplicate data. Every goal above that scores "partial" traces back to this.
- **Extensions as the unit of language design.** Over 130 flags, editions to tame them, and per-module combinations whose interactions are specified feature by feature.
- **Unchecked rewrite rules** and **untracked compile-time IO** in TH.
- **Implicit cross-stage persistence**, which GHC itself is now moving away from.
- **Binary-specific identity** for static pointers and compact regions.

## Questions it raises

- Can a language with Π-types keep Haskell's predictable erasure? Dependent Haskell's `forall`/`foreach` split is one answer; Idris 2 quantities are another (see `languages/idris2/` when written).
- Should `Partial<T>` be a type-level function over *declared* record types, which requires rows or structural records, or is HKD's "write the functor in the declaration" acceptable?
- Is a `Symbol` kind with a handful of operations enough for literal types, or do typed routes, IAM action names and CSS need regex-level string types?
- How should a staged language identify code for shipping: by binary-local key (GHC), by content hash (Unison), or by elaborated term?

## Sources

All read 2026-12-20.

**GHC 9.14.2 User's Guide** (https://downloads.haskell.org/ghc/latest/docs/users_guide/), read in full for each page listed: `exts/data_kinds` (promotion, `ListTuplePuns`), `exts/type_families` (open/closed/associated/injective, apartness, decidability, reduction), `exts/poly_kinds` (skimmed for `TypeInType` history), `exts/gadt`, `exts/type_literals`, `exts/type_errors`, `exts/required_type_arguments`, `exts/type_abstractions`, `exts/type_applications`, `exts/hasfield`, `exts/overloaded_record_dot`, `exts/overloaded_record_update`, `exts/duplicate_record_fields`, `exts/overloaded_labels`, `exts/generics`, `exts/deriving_via`, `exts/derive_any_class`, `exts/standalone_deriving`, `exts/deriving_strategies`, `exts/default_signatures`, `exts/template_haskell` (levels, declaration groups, explicit level imports, quasi-quotation, profiling), `exts/static_pointers`, `exts/rewrite_rules`, `exts/roles`, `extending_ghc` (§7.3 plugins), `exts/table`.

**Release notes**: 9.6.1, 9.8.1, 9.10.1, 9.12.1, 9.14.1, 9.14.2 (`downloads.haskell.org/ghc/<ver>/docs/users_guide/<ver>-notes.html`); GHC 10.0.1-alpha1 (2026-09-18) and rc1 (2026-12-15) announcements on discourse.haskell.org (GHC2024 default, `QualifiedStrings`, static forms).

**GHC proposals** (github.com/ghc-proposals/ghc-proposals): #378 "Design for Dependent Types" (read sections 1–4.5), #682 "Explicit Level Imports" (motivation), #583 "HasField redesign" (header, status), #732 "Simplifying static forms" (motivation and specification).

**Libraries and other**: `base-4.22.1.0` docs for `GHC.TypeLits` (operator list) and `Type.Reflection` (synopsis); Servant tutorial `doc/tutorial/ApiType.lhs`, `Server.lhs`, `Client.lhs` (github.com/haskell-servant/servant, master) and `servant-server/src/Servant/Server/Internal.hs`, `servant/src/Servant/API/TypeErrors.hs` (custom type errors); `Data.Aeson` Hackage docs (Generic examples); `distributed-closure` README (github.com/tweag/distributed-closure); `GHC.Compact` docs (ghc-compact-0.1.0.0); Serokell Dependent Haskell roadmap, https://ghc.serokell.io/dh (last updated 2026-11-30; text after the "Visibility coercions" card not read).

**Not read in full**: the `vinyl`, `row-types`, `higgledy`, `large-records` and `singletons` documentation; claims about them are general descriptions and their code above is marked (sketch). Typed TH's soundness literature was not reviewed.
