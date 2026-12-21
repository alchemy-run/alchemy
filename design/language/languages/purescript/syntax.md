# PureScript: syntax

Describes PureScript 0.15.17 (released 2026-11-13; the current release on 2026-12-20). Checked against the compiler's grammar and lexer ([`CST/Parser.y`](https://github.com/purescript/purescript/blob/master/src/Language/PureScript/CST/Parser.y), [`CST/Lexer.hs`](https://github.com/purescript/purescript/blob/master/src/Language/PureScript/CST/Lexer.hs), [`CST/Layout.hs`](https://github.com/purescript/purescript/blob/master/src/Language/PureScript/CST/Layout.hs), `master` at 2026-11-15), the [language reference](https://github.com/purescript/documentation/tree/master/language) and the compiler [CHANGELOG](https://github.com/purescript/purescript/blob/master/CHANGELOG.md).

Blocks are labelled **(real)** when copied from the reference, the changelog, a compiler test or a library, and **(sketch)** when composed for this page from documented forms. Nothing was compiled. Back to [overview](overview.md).

---

## 1. Lexical structure

### Comments

**(real, language reference "Syntax")**

```purescript
-- A line comment

{-
  A block comment.
  Block comments do not nest: the lexer ends the comment at the first "-}".
-}

-- | A documentation comment. Every line must start with "-- |" (unlike Haskell),
-- | so the next ordinary comment is not part of the docs.
-- TODO: not documentation
bool :: forall a. Boolean -> a -> a -> a
bool true x _ = x
bool false _ x = x
```

Shebang lines (since 0.15.3) are allowed only as the first lines of a file. **(real, 0.15.3 changelog)**

```purescript
#! a shebang line
#! another shebang line
-- | module doc comment
module MyModule where
```

### Identifiers and naming

**(sketch, rules from the reference and `Lexer.hs`)**

```purescript
value, _private, x', go2, caféTotal   -- values, functions, type variables, record labels:
                                      --   start with a lowercase letter (Unicode Ll) or `_`,
                                      --   then letters, marks, digits, `_`, `'`
Maybe, HTTPServer                     -- types, data constructors, classes, kinds: start uppercase
Data.Map, Effect.Aff                  -- module names: dot-separated uppercase segments
Map.insert, Array.(!!), Map.Map       -- qualified names (qualifier = an `import … as` alias)
<>, >>=, /\, ~>, :                    -- operator names: one or more of :!#$%&*+./<=>?@\^|-~
                                      --   or any non-ASCII Unicode symbol character
?todo                                 -- a typed hole (must be named; bare `?` is not allowed)
"Personal Interests"                  -- a quoted record label (any string)
```

Reserved operator spellings that cannot be user operators: `::` `∷` `<-` `←` `->` `→` `=>` `⇒` `∀` `|` `.` `\` `=` (from `isReservedSymbol` in `Lexer.hs`).

### Layout (indentation)

The grammar contains only explicit braces and separators; a lexical layout pass inserts virtual `{`, `;`, `}` tokens from indentation. Blocks open after `where`, `let`, `do`, `ado` and `of`. Unlike Haskell, there is no way to write the braces and semicolons yourself. **(real, language reference)**

```purescript
foo = bar +      -- valid: the continuation is indented past column of `foo`
  baz

foo = bar +      -- invalid: `baz` is at the declaration's column
baz
```

```purescript
f =
  let
    x :: Int -> Int    -- bindings in one block share a column
    x a =
      a                -- bodies are indented further
    y c = c
  in do
    let m = x (y 1)
        n = x 1        -- aligned with `m`
    log "test"
```

A dedented expression after a case binder parses but warns: "Dedented expressions in case branches are deprecated and will be removed in a future release." (`CST/Errors.hs`; version of introduction not verified).

### Unicode alternatives

**(sketch, tokens from `Lexer.hs`)**

```purescript
id ∷ ∀ a. a → a               -- same as  id :: forall a. a -> a
f ∷ ∀ m. Monad m ⇒ m Unit     -- ⇒ for =>
class (Eq a) ⇐ Ord' a         -- ⇐ for <=
do x ← action                 -- ← for <-
type F = (→) Int              -- (→) for (->)
```

### Keywords

**(real, token list of `Parser.y`)**

```text
reserved:     ado case class data derive do else false forall foreign if import
              in infix infixl infixr instance let module newtype of then true
              type where
contextual:   as hiding role nominal representational phantom
              (keywords only in import/export or `type role` position; usable as identifiers)
removed:      kind  (0.15.0; `foreign import kind` and `import M (kind K)` are gone)
```

Every keyword, reserved or not, is a legal record label: `{ type: "x", data: 1 }`, `r.class`. `do` and `ado` may be qualified (`Ix.do`).

## 2. Literals

```purescript
-- Int (32-bit, signed; out-of-range literals are a compile error: IntOutOfRange)
16
0xF0                 -- hexadecimal (no octal or binary literals)
1_000_000            -- `_` separators are ignored (since 0.13.0)
-- 007               -- error: leading zeros are not allowed

-- Number (IEEE 754 double): any literal with a fraction or exponent
16.0
1.5e10
2e-3                 -- an exponent alone makes a Number
-- .5                -- not a literal: write 0.5

-- Negation is sugar for `negate` from scope, not part of the literal
-1                   -- negate 1

-- Char: one UTF-16 code unit
'a'
'\n'
'\x2713'             -- astral code points are an error in a Char

-- String: UTF-16 code units, lone surrogates allowed
"Hello World"
"tab\t newline\n cr\r backslash\\ quote\" apostrophe\'"
"\x0"  "\x2713"  "\x10ffff"      -- \x followed by 1 to 6 hex digits
"\x0027131"                      -- pad to six digits to put a hex digit after an escape
"Hello \
  \World"                        -- string gap: backslash, whitespace/newlines, backslash
"""raw: no escapes, "quotes" ok, \d+ stays as typed"""   -- triple-quoted raw string

-- Boolean
true
false

-- Arrays
[]
[1, 2, 3]

-- Records (JS objects)
{}
{ name: "Phil", age: 42 }
{ "Name": "Phil", "Personal Interests": [] }   -- quoted labels
{ name, age }                                  -- puns: { name: name, age: age }
{ foo: _, bar: _ }                             -- = \foo bar -> { foo, bar }
```

**(real, language reference "Syntax" and "Records"; lexer rules from `Lexer.hs`)**

There are no literals for tuples, lists, maps, sets, ranges, regexes, bytes, units or symbols. They are library values. **(sketch)**

```purescript
unit                               -- the Unit value (Prelude); there is no `()`
Tuple 1 "a"                        -- Data.Tuple
1 /\ "a" /\ true                   -- Data.Tuple.Nested operator
Cons 1 (Cons 2 Nil)                -- Data.List; `1 : 2 : Nil` with the `:` alias
Map.fromFoldable [Tuple "a" 1]     -- Data.Map
1 .. 5                             -- Data.Array.range; note 5 .. 1 is [5,4,3,2,1]
unsafeRegex """\d+""" noFlags      -- Data.String.Regex.Unsafe
Milliseconds 3000.0                -- Data.Time.Duration newtype
```

Literals at the type level are a separate syntax: string literals are types of kind `Symbol`, integer literals (including negative) are types of kind `Int`. **(real, `Docs/Prim.hs`)**

```purescript
type Hello :: Symbol
type Hello = "Hello, world"

type Beyond32BitSignedInt :: Int
type Beyond32BitSignedInt = 2147483648     -- type-level Ints are unbounded

type MinusOne = -1                         -- `'-' int` in the type grammar
```

## 3. Bindings and declarations

All bindings are immutable; mutation goes through `Effect.Ref`, `ST.STRef` or the FFI. **(real, language reference)**

```purescript
-- top-level value and function, with and without a signature
one = 1

multiply :: Number -> Number -> Number
multiply x y = x * y

-- let … in (bindings may be mutually recursive and carry signatures)
factorial :: Int -> Int
factorial =
  let
    go :: Int -> Int -> Int
    go acc 1 = acc
    go acc n = go (acc * n) (n - 1)
  in
    go 1

-- where, attached to a declaration (or a case branch)
factorial' :: Int -> Int
factorial' = go 1
  where
  go :: Int -> Int -> Int
  go acc 1 = acc
  go acc n = go (acc * n) (n - 1)
```

Destructuring is a pattern on the left of `=` in `let`, `where` and `do`'s `let`. **(sketch)**

```purescript
area r =
  let { width, height } = r          -- record pun pattern
      Tuple a b = Tuple 1 2          -- constructor pattern (must be exhaustive,
  in width * height + a + b          --   or the binding needs `Partial`)
```

Shadowing is allowed and warned about (`ShadowedName`). Bindings are lexically scoped; top-level declarations may appear in any order. There are no global mutable variables or constants distinct from values.

## 4. Functions

```purescript
-- equations with patterns, several clauses, guards
isEmpty [] = true
isEmpty _ = false

greater x y | x > y = true
greater _ _ = false

-- lambda (curried; patterns are atoms)
add = \a b -> a + b
getX = \{ x } -> x
first = \(Tuple a _) -> a
typed = \(n :: Int) -> n + 1

-- application is juxtaposition; partial application is just fewer arguments
add10 = add 10                 -- `add 10 20` parses as `(add 10) 20`

-- operator sections and anonymous arguments `_`
half = (_ / 2)
double = (2 * _)
fooBy2 = (_ `foo` 2)
getName = _.name               -- \r -> r.name ; works through nesting: _.a.b.c
setFoo = _ { foo = 1 }         -- \r -> r { foo = 1 }
withFoo r = r { foo = _ }      -- \v -> r { foo = v }
mkPoint = { x: _, y: _ }       -- \x y -> { x, y }
classify = case _ of           -- \v -> case v of …
  0 -> "none"
  _ -> "some"
cond = if _ then _ else _      -- \c t e -> if c then t else e

-- operators as functions, functions as operators
and' = (&&)
and'' = Data.HeytingAlgebra.(&&)  -- qualified: parentheses after the qualifier
test = 10 `foo` 20                -- backticks: left-associative, binds tighter than any operator

-- pipelines and composition are library operators
r1 = length $ filter isInStock $ products
r2 = products # filter isInStock # length
countInStock = filter isInStock >>> length
countInStock' = length <<< filter isInStock
```

**(real, language reference "Syntax" and "Pattern Matching"; `IfWildcard.purs` compiler test; sketch for the lambda patterns)**

Not in the language: named arguments, optional or default parameters, variadic functions, and `return`. The idioms are records (with `Union` for optional fields, see [§17](#17-language-specific-forms)), and `pure`. "Implicit" parameters are type class constraints, passed as dictionaries. Recursion is ordinary self-reference; self tail calls compile to loops; `MonadRec`'s `tailRecM` makes monadic loops stack-safe.

Uncurried JavaScript-arity functions are library types. **(real, `purescript-effect`, `purescript-functions`)**

```purescript
import Data.Function.Uncurried (Fn2, mkFn2, runFn2)
import Effect.Uncurried (EffectFn2, runEffectFn2)

addU :: Fn2 Int Int Int
addU = mkFn2 \a b -> a + b

three = runFn2 addU 1 2
```

## 5. Types

### Annotations

```purescript
x :: Int                                  -- declaration signature
x = 1

number1 = one :: Number                   -- expression annotation
equal1 = one :: forall a. Semiring a => Eq a => a

ap :: forall m a b. (Monad m) => m (a -> b) -> m a -> m b   -- explicit forall is required
```

**(real, language reference "Types", "Differences from Haskell")**

Type variables must be bound by `forall` (`Type variable a is undefined` otherwise). Signatures are optional; a top-level declaration without one compiles with a `MissingTypeDeclaration` warning that prints the inferred type.

### Primitive and built-in types

```purescript
Int  Number  String  Char  Boolean       -- Prim
Array Int                                -- Prim; no [a] type sugar
Record (name :: String)                  -- Prim; usually written { name :: String }
Int -> String                            -- Function, also (->) Int String
Partial                                  -- Prim class: non-exhaustive code
Unit  Void  Maybe a  Either e a  Tuple a b   -- libraries (prelude, maybe, either, tuples)
```

### Records and rows: full syntax

A **row** `( label :: T, … )` is a type of kind `Row k`; `Record :: Row Type -> Type` turns it into a type; `{ … }` is sugar for `Record ( … )`. **(real, language reference "Types", "Records"; sketch for the combined block)**

```purescript
( name :: String, age :: Number )         -- closed row, kind Row Type
( name :: String, age :: Number | r )     -- open row: r :: Row Type is "the rest"
()                                        -- empty row
( | r )                                   -- just the tail

{ name :: String, age :: Number }         -- = Record ( name :: String, age :: Number )
{ name :: String | r }                    -- open record
{ | r }                                   -- = Record r
{}                                        -- empty record type

{ "Name" :: String, "Personal Interests" :: Array String }   -- quoted labels
{ type :: String, data :: Int }           -- keywords are fine as labels
( x :: Int, x :: String )                 -- duplicate labels are legal in rows;
                                          --   Record uses the first occurrence

type Lang l = { language :: String | l }  -- a synonym taking a row
type Language = Lang ( country :: String ) -- = { language :: String, country :: String }
                                          --   (parentheses: the argument is a row, not a record)

type Slots = ( button :: forall query. H.Slot query Button.Output Int )  -- rank-N field type

foreign import data MyRow :: Row Symbol   -- rows of other kinds
type TALK r = (talk :: TalkF | r)         -- row of functors (kind Row (Type -> Type))
Run (TALK + EFFECT + r) Unit              -- `+` is RowApply from Type.Row: TALK (EFFECT r)
```

Row-polymorphic functions. **(real, language reference "Types"; `purescript-variant` README)**

```purescript
addProps o = o.foo + o.bar + 1
-- inferred: forall r. { foo :: Int, bar :: Int | r } -> Int

addJrSuffix :: forall r. { name :: String | r } -> { name :: String | r }
addJrSuffix hasName = hasName { name = hasName.name <> ", Jr." }
```

Ambiguity rule: in a type, `(a :: K)` is always a one-field row. To kind-annotate a type, wrap the type itself: `((a) :: K)` (comment in `Parser.y`).

### Function, polymorphic, constrained and rank-N types

```purescript
f :: Int -> Int -> Int                    -- curried; `->` is right-associative
g :: forall a b. (a -> b) -> Array a -> Array b
h :: forall a. Show a => Eq a => a -> String     -- curried constraints
h' :: forall a. (Show a, Eq a) => a -> String    -- tuple of constraints
poly :: (forall a. a -> a) -> Boolean            -- rank-2: annotation required
type Nat f g = forall a. f a -> g a              -- forall inside a synonym
```

**(real for `poly`, language reference "Types"; sketch otherwise)** Impredicative instantiation is not supported, and `$` has no special typing rule, so `runST $ do …` fails; write `runST do …`.

### Type synonyms, wildcards and holes

```purescript
type Foo = { foo :: Number, bar :: Number }
type Bar a = { foo :: a, bar :: a }       -- synonyms take parameters
type Baz = Number -> Number -> Bar Number -- must be fully applied where used

f :: _ -> Int                             -- wildcard: infer this part (warns at top level)
derive instance Generic MyADT _           -- wildcard for the representation type
g :: ?help -> Int                         -- type hole: the error reports the inferred type
```

**(real, language reference; 0.12.2 changelog for type holes)**

### Literal types, kinds and kind signatures

```purescript
Proxy "foo"                               -- a Symbol literal as a type argument
Proxy 42                                  -- an Int literal (kind Int)
Proxy (-1)                                -- a negative type-level Int
Proxy (foo :: Int, bar :: String)         -- a row (kind Row Type)
Proxy Maybe                               -- a type constructor (kind Type -> Type)

data Proxy :: forall k. k -> Type         -- a kind signature (standalone)
data Proxy a = Proxy

type M :: Type -> Type
type M x = forall a. a -> Int

class Cons :: forall k. Symbol -> k -> Row k -> Row k -> Constraint
newtype Vec :: Int -> Type -> Type
newtype Vec n a = Vec (Array a)

proxy :: forall k (a :: k). Proxy a       -- kind variables quantified first
proxy = Proxy
```

**(real, language reference "Kind System", VTA compiler test; sketch for `Vec`)**

The built-in kinds, all of which are ordinary types since 0.14 (`Type :: Type`):

```purescript
Type                    -- kind of value types                           (Prim)
Constraint              -- kind of class constraints                     (Prim)
Symbol                  -- kind of type-level strings                    (Prim)
Row k                   -- kind of rows of k                             (Prim)
Int                     -- kind of type-level integers (the type Int, reused as a kind)
Boolean                 -- True, False                                   (Prim.Boolean)
Ordering                -- LT, EQ, GT                                    (Prim.Ordering)
RowList k               -- Cons, Nil: an ordered view of a row           (Prim.RowList)
Doc                     -- Text, Quote, QuoteLabel, Beside, Above        (Prim.TypeError)
k -> k'                 -- kinds of type constructors
```

User-defined kinds are open and not promoted: an empty `data` declares the kind, and `foreign import data` declares its inhabitants. **(real, 0.14 migration guide)**

```purescript
data Boolean
foreign import data True :: Boolean
foreign import data False :: Boolean
```

### Visible type application

A type variable bound with `@` in a `forall` can be instantiated at the call site with `expr @Type`. Class and data type parameters are visible automatically. `_` skips a visible variable. Since 0.15.10. **(real, 0.15.10, 0.15.12 and 0.15.13 changelogs)**

```purescript
id :: forall @a. a -> a                   -- or: forall (@a :: Type). a -> a
id a = a

idInt :: Int -> Int
idInt = id @Int

data Maybe a = Just a | Nothing
nothingInt = Nothing @Int                 -- data parameters are visible

class Identity a where
  identity :: a -> a
identityInt = identity @Int               -- class parameters are visible

data Either a b = Left a | Right b
example = Left @_ @Number 0               -- skip `a` with `_`

f :: forall @a. a -> a
f = identity
x = f @{ x :: _ } { x: 42 }               -- a wildcard inside the applied type

reflect :: forall @t v . Reflectable t v => v
reflect = reflectType (Proxy @t)
use = show { asdf: reflect @"asdf" }      -- a Symbol argument

class Foo a where bar :: Int              -- ambiguous member, usable only by VTA (0.15.13)
instance Foo String where bar = 0
useBar = bar @String
```

The argument is a type atom: `f @Int`, `f @(Array Int)`, `f @"label"`, `f @{ a :: Int }`. Applying a variable not marked `@` is an error ("An expression of polymorphic type with the invisible type variable a … cannot be applied to: Int").

### Type operators

**(real, language reference "Syntax"; prelude and typelevel-prelude sources)**

```purescript
infixr 6 type Tuple as /\                  -- declare a type operator alias
infixr 4 type NaturalTransformation as ~>
infixr 0 type RowApply as +

swap :: forall a b. a /\ b -> b /\ a
toArray :: List ~> Array
tuple :: Int Tuple./\ Int Tuple./\ Int     -- qualified type operator
```

There are no unions, intersections, literal value types, optional/nullable types, or conditional types. `Maybe a`, `Either e a`, `Variant row` and `Nullable a` (FFI) are library types.

## 6. Data type declarations

### data, newtype, type

```purescript
data Foo = Foo | Bar String                 -- tagged union (ADT)
data List a = Nil | Cons a (List a)         -- recursive, parameterised
data Point = Point { x :: Number, y :: Number }  -- a constructor wrapping a record
data Void'                                  -- empty data: no constructors (also: a new kind)
data Exists f = Exists (forall a. f a)      -- rank-N constructor field (no GADTs or
                                            --   existential syntax; encode with forall)

newtype Percentage = Percentage Number      -- one constructor, one field; erased at run time
newtype Wrapper a = Wrapper { unwrap :: a }

type PointRec = { x :: Number, y :: Number } -- synonym; no new type
```

**(real for `Foo`, `Point`, `Percentage`, `PointRec`; sketch otherwise)** Constructors have no field names: `data T = T { … }` wraps a record that must be destructured, `(Point obj) -> obj.x`.

### Roles

Must immediately follow the annotated `data`/`newtype`/`foreign import data`. **(real, language reference "Roles")**

```purescript
type role Effect representational          -- relax a foreign type's nominal default
type role Map nominal representational     -- strengthen: no coercing keys
```

### Classes

```purescript
class Show a where                          -- single parameter
  show :: a -> String

class (Eq a) <= Ord a where                 -- superclass: the arrow points left (⇐)
  compare :: a -> a -> Ordering

class (Monad m) <= MonadFail m where
  fail :: forall a. String -> m a

class (Applicative m, Bind m) <= Monad m    -- no members, no `where`

class TypeEquals a b | a -> b, b -> a where -- multi-parameter with functional dependencies
  to :: a -> b
  from :: b -> a

class Add (left :: Int) (right :: Int) (sum :: Int)    -- kinded parameters
  | left right -> sum, left sum -> right, right sum -> left

class Cons :: forall k. Symbol -> k -> Row k -> Row k -> Constraint   -- class kind signature
class Cons label a tail row | label a tail -> row, label row -> a tail

class Foo a where bar :: Int                -- member may omit the class variable (use VTA)
```

**(real, language reference "Type Classes"; `Environment.hs` comments for `Add` and `Cons`)** Fundep syntax: `| lhs -> rhs, …`, each side a list of parameter names; a fundep with an empty left side (`| -> a`) parses too (grammar `fundep`). There are no default member implementations and no associated types.

### Instances

```purescript
instance showString :: Show String where    -- named instance
  show s = s

instance Show Boolean where                 -- unnamed (since 0.14.2)
  show true = "true"
  show false = "false"

instance showArray :: (Show a) => Show (Array a) where   -- constrained instance
  show xs = "[" <> joinWith ", " (map show xs) <> "]"

instance (Show a, Show b) => Show (Tuple a b) where
  show :: Tuple a b -> String               -- instance member signature (InstanceSigs)
  show (Tuple a b) = "(" <> show a <> ", " <> show b <> ")"

instance refl :: TypeEquals a a where       -- instance heads may repeat variables
  to a = a
  from a = a

class Pretty a where
  pretty :: a -> String
instance Fail (Text "functions cannot be pretty-printed") => Pretty (a -> b)
                                            -- empty body allowed when Fail is required (0.15.12)
```

**(real, language reference; sketch for the `Tuple` and `Pretty` instances)** Orphan instances (neither class nor type defined in the module) are errors. Instance heads are a class applied to type atoms; type synonyms and records may appear (FlexibleInstances).

### Instance chains

`else` links instances into a chain tried top to bottom; a later instance is tried only when earlier ones are *apart* (cannot match). An instance that might match once a variable is known stops the chain. Since 0.12.0. **(real, language reference "Type Classes"; 0.12.0 changelog)**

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

class IsEqual (l :: Type) (r :: Type) (o :: Boolean) | l r -> o
instance isEqualRefl :: IsEqual x x True
else instance isEqualContra :: IsEqual l r False
```

`else` may sit at the end of the previous instance's line or start the next line (grammar: `declElse : 'else' | 'else' ';'`).

### Deriving

```purescript
derive instance eqMyADT :: Eq MyADT         -- standalone, named
derive instance Ord MyADT                   -- standalone, unnamed
derive instance Foldable f => Foldable (M f)   -- with a context
derive instance Generic MyADT _             -- Generic: `_` is the representation
derive newtype instance Semiring Score      -- reuse the wrapped type's instance

data Color = Red | Green | Blue             -- attached clauses (0.15.17)
  derive (Eq, Ord)

newtype Name = Name String
  derive (Eq, Ord)

data Box a = Empty | Full a
  derive (Functor)
  derive (Foldable, Traversable)            -- several clauses allowed
```

**(real, language reference "Type Classes", 0.15.17 changelog)** Derivable by the compiler: `Eq`, `Ord`, `Functor`, `Foldable`, `Traversable`, `Bifunctor`, `Bifoldable`, `Bitraversable`, `Contravariant`, `Profunctor`, `Newtype`, `Generic`. Attached clauses do not support `derive newtype`. `Show`, `Bounded`, `Enum`, JSON and so on are written once with `Generic` (`show = genericShow`, eta-expanded for recursive types).

There are no objects, interfaces, traits or protocols beyond type classes, and modules are not types.

## 7. Patterns

Every pattern form, usable in function equations, `case`, lambdas (atoms only), `let`/`where` and `<-`. **(real, language reference "Pattern Matching"; sketch for operator, typed and negative patterns)**

```purescript
-- each line is an independent example (they would not type-check as one function)
f _ = 0                                -- wildcard
double x = x * 2                       -- variable
g true = 0                             -- Boolean literal
g "Foo" = 0                            -- String literal
h 0 = 0                                -- Int literal; 1.5 Number literal; 'c' Char literal
h (-1) = 1                             -- negative literal: parenthesised in equations
                                       --   (bare `-1 ->` is allowed in case branches)
foo (Foo s) = true                     -- constructor
foo (Bar _ b) = b
foo Baz = false                        -- nullary constructor
r { foo: "Foo", bar: n } = n           -- record: field patterns
r { foo, bar } = foo <> bar            -- record: puns; unlisted fields are ignored (open)
a [x] = x                              -- array of exactly one element
a [x, y] = x * y                       -- exactly two; there is no rest pattern
n a@[_, _] = a                         -- named (as-pattern)
l (x : xs) = x                         -- operator alias of a constructor (List's Cons as `:`)
t (a /\ b) = a                         -- Tuple via `/\`
ty (x :: Int) = x                      -- typed pattern
z { arr: [x, _], take: "firstOfTwo" } = x   -- nested
```

Guards and pattern guards. **(real, language reference "Pattern Matching")**

```purescript
evens (Cons x xs) | x `mod` 2 == 0 = 1 + evens xs
evens (Cons _ xs) = evens xs
evens Nil = 0

compare' x y
  | x > y = GT
  | x < y = LT
  | otherwise = EQ                     -- the final guard must be visibly total

bar x | Just y <- fn x = y             -- pattern guard
bar _ = 0

positiveLessThanFive mInt
  | Just x <- mInt
  , x > 0
  , x < 5 = true                       -- several guards, comma-separated
  | otherwise = false
```

Not in the language: or-patterns, range patterns, view patterns (use pattern guards), type-test patterns, array rest patterns, string prefix patterns. Non-exhaustive matches infer `Partial`; discharge it with `unsafePartial` or declare it (`f :: Partial => …`).

## 8. Expressions and control flow

```purescript
-- if (the else branch is required)
conditional = if 2 > 1 then "ok" else "oops"

-- case, with several scrutinees, guards and where on a branch
f a b = case a, b of
  Just true, Right true -> "Both true"
  Just true, Left _ -> "Just is true"
  Nothing, Right true -> "Right is true"
  _, _ -> "Both are false"

g x = case x of
  Left n | n == 0 -> "Left zero"
         | n < 0 -> "Left negative"
         | otherwise -> "Left positive"
  Right _ -> label
    where label = "Right"
```

**(real, language reference "Syntax", the `where` branch a sketch)**

`do` desugars to whichever `bind` and `discard` are in scope; statements are `x <- e`, `e`, and `let` (no `in`). **(real, language reference "Syntax")**

```purescript
maybeSum :: Maybe Number -> Maybe Number -> Maybe Number
maybeSum a b = do
  n <- a
  m <- b
  let result = n + m
  pure result

-- desugars to:
maybeSum' a b =
  bind a \n ->
    bind b \m ->
      let result = n + m
      in pure result
```

Applicative `do` (since 0.12.0) ends with `in`; qualified `do`/`ado` (since 0.12.2) use the module's `bind`/`map`/`apply`. **(real, PureScript by Example ch. 7; compiler test `QualifiedDo.purs`)**

```purescript
lift3 f x y z = ado
  a <- x
  b <- y
  c <- z
  in f a b c

testIMonad :: forall m a. Ix.IxMonad m => m a a String
testIMonad = Ix.do
  a <- Ix.pure "test"
  b <- Ix.pure "test"
  Ix.pure (a <> b)
```

Block arguments: `do`, `ado … in`, `case`, `if`, `let … in` and `\` lambdas may be passed as the last argument without parentheses. **(sketch)**

```purescript
main = launchAff_ do
  log "start"
  for_ items \item -> log item            -- lambda as last argument
  result <- pure if ok then 1 else 2      -- if as an argument
  pure case result of                     -- case as an argument
    1 -> unit
    _ -> unit
```

There are no loops, comprehensions, `break`, `continue` or early `return`. **(sketch)**

```purescript
-- iteration
printAll names = do
  for_ [1, 2, 3] \i -> logShow i             -- Data.Foldable
  traverse_ log names

sumTo n = ST.run do
  ref <- STRef.new 0
  ST.for 0 n \i -> STRef.modify (_ + i) ref  -- Control.Monad.ST
  STRef.read ref

countdown = tailRecM step 10                  -- stack-safe monadic loop (MonadRec)
  where
  step 0 = pure (Done unit)
  step k = Loop (k - 1) <$ log (show k)

-- comprehension = do + guard (Array is a Monad)
factors n = do
  a <- 1 .. n
  b <- 1 .. a
  guard $ a * b == n
  pure $ Tuple a b

-- "early return" = when/unless, or an Either/ExceptT short-circuit
validate n = do
  when (n < 0) $ throw "negative"
  log "ok"
```

Record access and update are expressions of their own (see [§9](#9-operators) for how tightly they bind). **(real, language reference)**

```purescript
rec.propertyName
author'."Name"                                -- quoted label access
rec { key1 = value1, nestedKey { subKey = value } }   -- update (a copy)
r { level1 { val = 1 } }                      -- nested update
```

## 9. Operators

There are no built-in operators. Every infix symbol is an alias declared with a fixity, except these pieces of syntax:

```text
f x               application                      tightest after record access
r.label           record access                    tightest
r { l = v }       record update                    binds like application
-e                unary negation = negate e        (whichever negate is in scope)
e @T              visible type application
x `f` y           backtick infix                   infixl, above every operator
e :: T            type annotation                  loosest
```

The expression grammar's precedence levels, loosest first. **(real, `Parser.y`, abridged)**

```text
expr  : expr1 | expr1 '::' type
expr1 : expr2 | expr1 qualOp expr2                 -- operators, re-associated by fixity later
expr2 : expr3 | expr2 '`' exprBacktick '`' expr3   -- backticks
expr3 : expr4 | '-' expr3                          -- negation
expr4 : expr5 | expr4 expr5 | expr4 '@' typeAtom   -- application, VTA
expr5 : expr6 | 'if' … | doBlock | adoBlock 'in' expr | '\\' binders '->' expr
      | 'let' … 'in' expr | 'case' … 'of' …
expr6 : expr7 | expr7 '{' … '}'                     -- record update / record argument
expr7 : exprAtom | exprAtom '.' label ('.' label)*  -- record access
```

Declaring operators. **(real, language reference; prelude sources)**

```purescript
infixr 5 append as <>              -- infixl | infixr | infix, precedence 0..9, function, symbol
infixr 6 Cons as :                 -- a data constructor alias (usable in patterns)
infixr 4 type NaturalTransformation as ~>   -- a type operator alias
infix 4 eq as ==                   -- non-associative: `a == b == c` is NonAssociativeError
```

Mixing operators of equal precedence and different associativity is a `MixedAssociativityError` (`f <$> x == f <$> y`). Operator sections follow precedence since 0.15.0: `(_ * 4 + 1)` is an error, `(3 * 2 + _)` means `\x -> 3 * 2 + x`.

The operators a reader meets, with their library fixities. **(real, `infix*` declarations in `purescript-prelude`, `-control`, `-arrays`, `-lists`, `-tuples`, `-either`, `-typelevel-prelude`)**

| Prec | Assoc | Operators | Meaning (module) |
| --- | --- | --- | --- |
| 9 | right | `<<<` `>>>` | composition (`Control.Semigroupoid`) |
| 8 | left | `!!` | array index, returns `Maybe` (`Data.Array`) |
| 8 | none | `..` | range (`Data.Array`) |
| 7 | left | `*` `/` | multiply, divide (`Data.Semiring`, `Data.EuclideanRing`) |
| 6 | left | `+` `-` | add, subtract (`Data.Semiring`, `Data.Ring`) |
| 6 | right | `:` | cons (`Data.List`, `Data.Array`) |
| 6 | right | `/\` `\/` | tuple, either, also as type operators (`Data.Tuple.Nested`, `Data.Either.Nested`) |
| 5 | right | `<>` | append (`Data.Semigroup`) |
| 5 | none | `\\` | array difference (`Data.Array`) |
| 4 | none | `==` `/=` | equality (`Data.Eq`) |
| 4 | left | `<` `<=` `>` `>=` | ordering (`Data.Ord`) |
| 4 | left | `<$>` `<$` `$>` `<@>` | map family (`Data.Functor`) |
| 4 | left | `<*>` `<*` `*>` | apply family (`Control.Apply`) |
| 4 | right | `~>` | natural transformation, type level (`Data.NaturalTransformation`) |
| 3 | right | `&&` | conjunction (`Data.HeytingAlgebra`) |
| 3 | right | `<|>` | alternative (`Control.Alt`) |
| 2 | right | `\|\|` | disjunction (`Data.HeytingAlgebra`) |
| 1 | left | `>>=` `#` `<#>` | bind, reverse application, flipped map |
| 1 | right | `=<<` `>=>` `<=<` | flipped bind, Kleisli composition (`Control.Bind`) |
| 0 | right | `$` | application (`Data.Function`) |
| 0 | right | `+` (type level) | `RowApply` (`Type.Row`) |

Bitwise operations are named functions (`.&.`, `.|.`, `.^.`, `shl`, `shr`, `zshr` in `Data.Int.Bits`); boolean negation is `not`; JavaScript's `%` is `mod` (or `Data.Number.%`).

## 10. Errors

There is no `throw`/`try`/`catch` syntax and no `?` operator; errors are values or library functions. **(sketch, names from `effect`, `exceptions`, `transformers`, `aff`, `partial`)**

```purescript
-- pure, expected failure
safeDiv :: Int -> Int -> Maybe Int
safeDiv _ 0 = Nothing
safeDiv a b = Just (a / b)

parse :: String -> Either String Int
parse s = note ("not a number: " <> s) (Int.fromString s)

-- in a stack: MonadThrow / MonadError (ExceptT, Aff, Effect)
check n = when (n < 0) $ throwError "negative"
recover = action `catchError` \e -> pure fallback

-- native JS exceptions in Effect (Effect.Exception)
boom = throw "message"                      -- Effect a
safe = try boom                             -- Effect (Either Error a)
crash = unsafeThrow "unreachable"           -- pure, for impossible cases

-- Aff
readOrEmpty path = do
  res <- attempt (readTextFile UTF8 path)   -- Either Error String
  pure (either (const "") identity res)
withFile = bracket acquire release use      -- release always runs
safely = action `finally` cleanup

-- partiality
head :: forall a. Partial => Array a -> a
head [x] = x
v = unsafePartial (head [1])
impossible = unsafeCrashWith "bug"          -- Partial.Unsafe
```

Assertions are library functions (`Test.Assert.assert`); compile-time "assertions" are `Fail`/`Warn` constraints ([§14](#14-metaprogramming-syntax)).

## 11. Effects, async and concurrency

No effect, async or concurrency syntax exists; `do` over library monads covers all of it. **(real, `purescript-effect` README; `purescript-aff` docs; `purescript-run` README)**

```purescript
-- synchronous effects: Effect is a thunk
main :: Effect Unit
main = do
  log "hello"
  n <- random

-- asynchronous effects: Aff, run with launchAff_
fetchBoth :: Aff (Tuple String String)
fetchBoth = sequential $ Tuple <$> parallel (get "/a") <*> parallel (get "/b")

-- signatures from Effect.Aff
forkAff    :: forall a. Aff a -> Aff (Fiber a)
joinFiber  :: Fiber ~> Aff
killFiber  :: forall a. Error -> Fiber a -> Aff Unit
makeAff    :: forall a. ((Either Error a -> Effect Unit) -> Effect Canceler) -> Aff a
example    = bracket (openFile myFile) (\file -> closeFile file) (\file -> appendFile "hello" file)

-- lifting between them
syncInAff = liftEffect (log "sync") :: Aff Unit

-- local mutation: ST with a region variable
simulate' x0 v0 time = run (simulate x0 v0 time)   -- run :: (forall r. ST r a) -> a

-- algebraic effects as a library: rows of effect functors
type TALK r = (talk :: TalkF | r)
program :: forall r. Run (TALK + r) Unit
runTalk :: forall r. Run (EFFECT + TALK + r) ~> Run (EFFECT + r)
runTalk = interpret (on _talk handleTalk send)
```

There are no `async`/`await`, generators, channels or actors in the core libraries; JS promises enter through `aff-promise` (`toAffE`), callbacks through `makeAff`. JS is single-threaded; fibers interleave at async boundaries.

## 12. Ownership and memory syntax

None. There are no references, borrows, lifetimes, linear types, allocation forms or `unsafe` blocks; every value is immutable and garbage-collected by the host. The related library forms are `Effect.Ref` (`new`, `read`, `write`, `modify`), `ST`/`STRef`/`STArray` regions, `unsafeThaw`/`unsafeFreeze`, and `Record.Builder`. See [memory](memory.md).

## 13. Modules and visibility

Every file is one module; the header comes first, then imports, then declarations. **(real, language reference "Modules")**

```purescript
module A where                                -- exports everything

module A (exported, Foo(..), Bar, Baz(B1, B2), Empty(), class Fab, (.~), type (~>), module B) where
-- exported      a value
-- Foo(..)       a type with all constructors
-- Bar           a type without constructors (abstract: no construction or matching outside)
-- Baz(B1, B2)   some constructors
-- class Fab     a class (its members must be exported too)
-- (.~)          a value operator
-- type (~>)     a type operator
-- module B      re-export an imported module (or `module A` for this module's own names)
```

```purescript
import Prelude                                -- open import: everything
import A (runFoo, (.~), Foo(..), Bar(Bar))    -- explicit list
import A (class Fab, type (~>))               -- classes and type operators need a keyword
import A hiding (runFoo)                      -- everything except
import Data.Map as Map                        -- qualified: Map.insert, Map.Map
import Data.Map (Map) as Map                  -- explicit list, qualified
import Data.String.Regex (split) as Re        -- several modules merged under one qualifier
import Data.String.Regex.Flags (global) as Re
import Prim.Row (class Lacks, class Union)    -- Prim submodules are imported explicitly
```

Notes: there is no `qualified` keyword (`import M as M` is qualified-only); `Prim` is imported implicitly, nothing else is (no implicit `Prelude`); a module re-exported as `module X` must be imported. There are no `public`/`private` modifiers: the export list is the only visibility control, and hiding a constructor is how a type is made abstract. Packages are a tooling concept (`spago.yaml`); the module name conventionally mirrors the file path (`src/Data/Map.purs`).

## 14. Metaprogramming syntax

There are no macros, quotation, attributes, pragmas, compile-time blocks or reflection syntax. What exists:

```purescript
-- deriving (see §6)
derive instance Generic Route _
instance Show Route where show r = genericShow r     -- eta-expanded

-- type-level computation is instance declarations (fundeps + chains; see §6 and §17)

-- custom compile errors and warnings (Prim.TypeError)
foo :: Int
foo = (0 :: Fail (Text "This constraint should be checked") => Int)

notBad :: Warn (Text "`notBad` is deprecated. Prefer `better` instead.") => Int
notBad = 21

class Pretty a where
  pretty :: a -> String
instance Fail (Beside (Text "cannot pretty-print ") (Quote (a -> b))) => Pretty (a -> b)
-- Doc combinators (Prim.TypeError): Text "…", Quote T, QuoteLabel "l", Beside d1 d2, Above d1 d2
-- (some libraries alias Beside/Above as the type operators <> and |>)

-- typed holes in expressions and types
x = ?whatGoesHere
y :: ?whatType

-- documentation comments: "-- |" (see §1)

-- optimiser directives for purs-backend-es live in comments
-- @inline export myAdd arity=2
```

**(real for `Fail` and `Warn`, compiler test `2567.purs` and the custom-type-errors guide; real for the directive syntax, `purs-backend-es` README; sketch otherwise)**

## 15. Specification and proof syntax

None: no contracts, invariants, refinements, theorems, tactics or ghost code. The nearest forms are `Partial =>` (coverage partiality in types), `Fail` constraints (static assertions), law statements in doc comments, and property tests as library code. See [verification](verification.md).

```purescript
-- | Instances are required to satisfy the following law:
-- |
-- | - Associativity: `(x <> y) <> z = x <> (y <> z)`
class Semigroup a where
  append :: a -> a -> a

main = quickCheck \xs ys ->
  eq (merge (sort xs) (sort ys)) (sort $ xs <> ys)
```

**(real, `purescript-prelude`; PureScript by Example ch. 13)**

## 16. Foreign interface

Exactly two declaration forms. **(real, language reference "FFI"; `purescript-effect`)**

```purescript
-- 1. a foreign value: name and type; the definition is in the sibling foreign file
foreign import pow :: Number -> Number -> Number
foreign import document :: { createElement :: String -> DOMElement }
foreign import logMessageImpl :: EffectFn2 String String Unit   -- uncurried, effectful
foreign import sleepImpl :: Int -> Effect (Promise Unit)
foreign import pickFn :: forall r1 r2. Fn2 (Array String) (Record r1) (Record r2)

-- 2. a foreign type: name and kind; any kind is allowed
foreign import data DOMElement :: Type
foreign import data Promise :: Type -> Type
foreign import data MyRow :: Row Symbol
foreign import data True :: Boolean        -- inhabitants of a user kind
type role Promise representational         -- parameters default to nominal; relax explicitly
```

Rules: constraints are not allowed in a foreign value's type (an error since 0.15.0; pass the class methods as arguments instead); `foreign import kind` was removed in 0.15.0 (use empty `data`). The compiler checks only that each imported name is exported by the foreign file. **(real, 0.15.0 changelog)**

```purescript
foo :: forall a. Show a => a -> String
foo val = fooImpl show val

foreign import fooImpl :: forall a. (a -> String) -> a -> String
```

The JavaScript side, an ES module next to the `.purs` file (`src/Math.purs` → `src/Math.js`; CommonJS is rejected since 0.15.0). **(real, language reference "FFI"; 0.15.0 changelog)**

```javascript
export function pow(x) {               // curried: one argument per arrow in the type
  return function(y) {
    return Math.pow(x,y);
  };
};
export const myvar = M.myvar;
export { myvar } from 'mymodule';
```

Wrapping uncurried imports. **(real, `purescript-effect` `Effect/Uncurried.purs`; FFI tips)**

```purescript
logMessage :: String -> String -> Effect Unit
logMessage = runEffectFn2 logMessageImpl

joinPath start end = runFn2 joinPathImpl start end   -- eta-expanded so it inlines
```

Per-target foreign files: other backends read a sibling file in their own language with the same base name. Erlang (`purerl`, `backend-erl`): `Foo/MyModule.erl` defining module `foo_myModule@foreign`, with the exports matching the imports **(real, purerl README)**; Chez Scheme (`purescm`) and Lua use their own files (form not verified here). Untrusted JS values use library types: `Foreign` (decode with `simple-json`/`foreign`), `Nullable a` (`toMaybe`), `Promise a` (`toAffE`).

## 17. Language-specific forms

### Row and record operations (libraries over compiler-solved classes)

**(real signatures, `purescript-record`; sketch usages)**

```purescript
import Record as Record
import Type.Proxy (Proxy(..))

r = { x: 1, y: "y" }
a = Record.get    (Proxy :: Proxy "x") r         -- needs Cons "x" a t r
b = Record.set    (Proxy @"x") 2 r               -- VTA on Proxy's data parameter
c = Record.modify (Proxy :: _ "x") (_ + 1) r     -- `_` as a type wildcard for Proxy
d = Record.insert (Proxy :: _ "z") true r        -- needs Lacks "z" r
e = Record.delete (Proxy :: _ "y") r
f = Record.union  r { y: 2, z: true }            -- { x :: Int, y :: String, y :: Int, z :: Boolean }
g = Record.merge  r { y: 2, z: true }            -- Nub: { x :: Int, y :: String, z :: Boolean }

delete
  :: forall r1 r2 l a
   . IsSymbol l
  => Lacks l r1
  => Cons l a r1 r2
  => Proxy l
  -> Record r2
  -> Record r1

-- optional fields: the caller's row plus some unknown rest equals the full row
div :: forall attrs attrs_. Union attrs attrs_ Props_div => Record attrs -> JSX
```

### The compiler-solved classes

The type-level standard library, as declarations with their kinds and fundeps (comments in `Environment.hs`; `Prim` modules must be imported except `Prim` itself). **(real)**

```purescript
-- Prim.Row
class Union (left :: Row k) (right :: Row k) (union :: Row k)
  | left right -> union, right union -> left, union left -> right
class Nub (original :: Row k) (nubbed :: Row k) | original -> nubbed
class Lacks (label :: Symbol) (row :: Row k)
class Cons (label :: Symbol) (a :: k) (tail :: Row k) (row :: Row k)
  | label tail a -> row, label row -> tail a
-- Prim.RowList
class RowToList (row :: Row k) (list :: RowList k) | row -> list   -- sorted by label
-- Prim.Symbol
class Append (left :: Symbol) (right :: Symbol) (appended :: Symbol)
  | left right -> appended, right appended -> left, appended left -> right
class Compare (left :: Symbol) (right :: Symbol) (ordering :: Ordering) | left right -> ordering
class Cons (head :: Symbol) (tail :: Symbol) (symbol :: Symbol)
  | head tail -> symbol, symbol -> head tail
-- Prim.Int (0.15.0)
class Add (left :: Int) (right :: Int) (sum :: Int)
  | left right -> sum, left sum -> right, right sum -> left
class Mul (left :: Int) (right :: Int) (product :: Int) | left right -> product
class Compare (left :: Int) (right :: Int) (ordering :: Ordering) | left right -> ordering
class ToString (int :: Int) (string :: Symbol) | int -> string
-- Prim.Coerce, Prim.TypeError, Prim
class Coercible a b                     -- used by Safe.Coerce.coerce
class Fail (message :: Doc)
class Warn (message :: Doc)
class Partial
-- library classes the compiler solves
class IsSymbol (sym :: Symbol) where reflectSymbol :: Proxy sym -> String   -- Data.Symbol
class Reflectable v t | v -> t where reflectType :: Proxy v -> t            -- Data.Reflectable
```

### Recursion over a record with RowToList

The idiom behind every generic record function: convert, recurse on `Cons`/`Nil`, reflect each label. **(real, `purescript-record` `Record.purs`)**

```purescript
equal :: forall r rs. RowToList r rs => EqualFields rs r => Record r -> Record r -> Boolean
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

### Open variants

**(real, `purescript-variant` README)**

```purescript
someFoo :: forall v. Variant (foo :: Int | v)
someFoo = inj (Proxy :: Proxy "foo") 42

allToString :: Variant (foo :: Int, bar :: Boolean, baz :: String) -> String
allToString =
  case_
    # on _foo show
    # on _bar (if _ then "true" else "false")
    # on _baz (\str -> str)
```

## 18. A complete file

A small module using records and open rows, a kind-annotated fundep class with an instance chain, visible type application, a foreign import, `ado`, guards, `where`, `case _ of`, an operator alias and attached deriving. **(sketch)**

```purescript
module Inventory
  ( Item
  , Stock(..)
  , class Describe, describe
  , class UnitOf
  , unitOf
  , restock
  , (|+|)
  , summary
  , now
  ) where

import Prelude

import Data.Array (filter, length)
import Data.Foldable (sum)
import Data.Maybe (Maybe(..))
import Data.Symbol (class IsSymbol, reflectSymbol)
import Effect (Effect)
import Type.Proxy (Proxy(..))

-- | An item: open row, so callers may carry extra fields through.
type Item r = { sku :: String, count :: Int | r }

data Stock = InStock Int | Backordered | Discontinued
  derive (Eq, Ord)

-- | A type-level function from a measure's label to its unit:
-- | a fundep makes it a function, `else` makes it a match with a fallback.
class UnitOf (label :: Symbol) (u :: Symbol) | label -> u
instance UnitOf "weight" "kg"
else instance UnitOf "length" "m"
else instance UnitOf label "each"

unitOf :: forall @label u. UnitOf label u => IsSymbol u => String
unitOf = reflectSymbol (Proxy @u)

class Describe a where
  describe :: a -> String

instance Describe Stock where
  describe = case _ of
    InStock n
      | n > 100 -> "plenty"
      | otherwise -> show n <> " left"
    Backordered -> "backordered"
    Discontinued -> "gone"

restock :: forall r. Int -> Item r -> Item r
restock n item = item { count = item.count + n }

addCounts :: forall r s. Item r -> Item s -> Int
addCounts a b = a.count + b.count

infixl 6 addCounts as |+|

summary
  :: forall r
   . Array (Item r)
  -> Maybe { low :: Int, total :: Int, unit :: String }
summary items
  | length items == 0 = Nothing
  | otherwise = ado
      low <- Just (length (filter isLow items))
      total <- Just (sum (map _.count items))
      in { low, total, unit: unitOf @"weight" }     -- "kg", chosen at compile time
  where
  isLow { count } = count < 5

-- | Defined in Inventory.js:  export const now = () => Date.now();
foreign import now :: Effect Number
```

## 19. Syntax that changed recently or is unstable

**(real, compiler CHANGELOG unless noted)**

| Version | Change |
| --- | --- |
| 0.15.17 (2026-11) | attached `derive (C1, C2)` clauses on `data`/`newtype` |
| 0.15.13 | ambiguous class members (`class Foo a where bar :: Int`) allowed, disambiguated with VTA |
| 0.15.12 | instances requiring `Fail` may have an empty body |
| 0.15.10 (2023-07) | visible type applications: `forall @a`, `e @T`, `@_` |
| 0.15.3 | shebang lines |
| 0.15.0 (2022-04) | removed `#` row-kind syntax (`# Type` → `Row Type`) and the `kind` keyword (`foreign import kind`, `kind` imports/exports); constraints in `foreign import` are an error; operator sections obey precedence; type-level `Int` literals; FFI files are ES modules |
| 0.14.2 | instance names optional |
| 0.14.0 (2021-02) | polykinds and standalone kind signatures (`data T :: …`); `type role`; `Coercible`; bare negative literals no longer allowed as equation binders (use `(-1)`) |
| 0.13.0 (2019-05) | new CST parser and layout algorithm; `_` in numeric literals |
| 0.12.2 | qualified `do`/`ado` (`M.do`); `?hole` in types |
| 0.12.0 (2018-05) | `ado`; instance chains with `else`; `Prim.Row`/`RowList`/`Symbol` solvers; `Eff` replaced by `Effect` (library) |

Deprecated but still parsed: dedented expressions in case branches (warning `WarnDeprecatedCaseOfOffsideSyntax`; version of introduction not verified). Announced for a future 0.16 (migration guides; no release or date): removal of `IsSymbol` in favour of `Reflectable`, and removal of the compiler's FFI JavaScript parser. No feature flags or language pragmas exist; the npm `next` tag (`0.15.18-3`, 2026-11-15) has no unreleased syntax entries in the changelog.

## Sources

- Compiler grammar, lexer and layout: `src/Language/PureScript/CST/Parser.y`, `Lexer.hs`, `Layout.hs`, `Errors.hs`, `Utils.hs`; Prim class declarations `src/Language/PureScript/Environment.hs`; Prim docs `Docs/Prim.hs`; error text `Errors.hs` (`IntOutOfRange`); compiler tests `tests/purs/passing/{QualifiedDo,IfWildcard,VTAsClassHeads}.purs`, `tests/purs/failing/2567.purs` (`master`, 2026-11-15). https://github.com/purescript/purescript
- Compiler `CHANGELOG.md`, entries 0.11.0 to 0.15.17. https://github.com/purescript/purescript/blob/master/CHANGELOG.md
- Language reference: `language/Syntax.md`, `Types.md`, `Records.md`, `Pattern-Matching.md`, `Type-Classes.md`, `Modules.md`, `FFI.md`, `Roles.md`, `Differences-from-Haskell.md`; guides `Common-Operators.md`, `Custom-Type-Errors.md`, `FFI-Tips.md`; `migration-guides/0.14-Migration-Guide.md`, `0.15-Migration-Guide.md`. https://github.com/purescript/documentation
- PureScript by Example (community edition), ch. 4, 7, 8, 10, 13. https://book.purescript.org/
- Library sources for fixities and signatures: `purescript-prelude`, `purescript-control` (`Control/Alt.purs`), `purescript-tuples` (`Data/Tuple/Nested.purs`), `purescript-either` (`Data/Either/Nested.purs`), `purescript-lists` (`Data/List/Types.purs`), `purescript-arrays`, `purescript-typelevel-prelude` (`Type/Row.purs`), `purescript-record`, `purescript-variant`, `purescript-effect`, `purescript-aff`, `purescript-run`. GitHub `purescript/*`, `purescript-contrib/*`, `natefaubion/*`.
- purerl README (Erlang FFI files). https://github.com/purerl/purerl
- `purs-backend-es` README (inline directives). https://github.com/aristanetworks/purescript-backend-optimizer
- npm registry metadata for `purescript` (dist-tags `latest` 0.15.17, `next` 0.15.18-3), fetched 2026-12-20. https://registry.npmjs.org/purescript

**Not verified:** the version that introduced the dedented-case-branch deprecation; the foreign-file forms of the Chez Scheme and Lua backends.
