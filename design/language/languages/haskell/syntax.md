# Haskell (GHC) and Liquid Haskell: syntax

Describes GHC Haskell as accepted by GHC 9.14.2 (2026-12-01) under the `GHC2024` edition, with notes for GHC 10.0.1-rc1 (2026-12-15), and Liquid Haskell v0.9.14.1 annotations (`develop` docs, 2026-12-20).
Checked against the [Haskell 2010 Report](https://www.haskell.org/onlinereport/haskell2010/) (chapters 2–5, 8, 10: lexical syntax, expressions, declarations, modules, FFI, full grammar), the [GHC 9.14.2 User's Guide](https://downloads.haskell.org/ghc/latest/docs/users_guide/) (extension pages, pragmas, Template Haskell, FFI) and Liquid Haskell's [Writing Specifications](https://ucsd-progsys.github.io/liquidhaskell/specifications/) page. Back to [overview](overview.md).

Blocks are **(real)** when copied from the Report, the User's Guide or the LH docs, **(sketch)** when composed here from documented forms. A form that needs an extension names it, with "GHC2024" when the edition already enables it, and the GHC version that introduced it. Haskell 2010 forms need nothing.

# Part I: GHC Haskell

## 1. Lexical structure

### Comments and documentation

```haskell
-- a line comment: two or more dashes, then a non-symbol character
--> is NOT a comment: "-->" lexes as an operator (dashes followed by a symbol)
{- a block comment {- which nests -} -}

-- | Haddock: documents the declaration that follows
-- ^ Haddock: documents the preceding item (a field, argument or constructor)
{-| block-form Haddock comment -}
-- * Section heading   (inside an export list)
-- $chunkName          (named documentation chunk)
-- >>> 1 + 1           (a doctest example inside Haddock)
-- 2

{-# LANGUAGE GHC2024 #-}   -- a pragma: {-# … #-}; unknown pragmas are warned about and ignored
```

Literate Haskell files (`.lhs`) mark code with bird tracks (`> code`) or `\begin{code}` … `\end{code}`; everything else is comment. With `{-# LANGUAGE CPP #-}` the C preprocessor runs first (`#if MIN_VERSION_base(4,18,0)`).

### Identifiers and naming

```haskell
x  x'  x''  _x  camelCase  snake_case  x1      -- varid: starts lower-case or _
Just  Map.Map  T'                                 -- conid: starts upper-case (constructors, types, classes, modules)
(+)  (<$>)  (.&.)  (!!)                           -- varsym: operator made of symbol characters
(:|)  (:+:)                                       -- consym: operator starting with ':' is a constructor
Data.Map.lookup   M.insert   Prelude.+            -- qualified names: no spaces around the dot
x#  Int#  (+#)                                    -- MagicHash: '#' suffix allowed (primitive names)
```

The Report's sample lexical analyses: `f.g` is three tokens (`f . g`); `F.g` is the qualified name `g`; `F..` is the qualified operator `.`. `_` alone is the wildcard; a name starting with `_` suppresses unused-variable warnings and, in an expression, is a **typed hole** if unbound. Two namespaces exist: values (functions, data constructors) and types (type constructors, classes, type variables); `DataKinds` lets data constructors appear in types, disambiguated with a tick (`'Just`).

### Layout (indentation) and semicolons

Haskell is **layout-sensitive** after `where`, `let`, `do` and `of` (and in GHC also `\case`, `\cases`, `mdo`, `rec`, multi-way `if`): the column of the next token opens an implicit block; a line at the same column starts a new item (implicit `;`); a line further left closes the block (implicit `}`). Explicit braces and semicolons switch layout off for that block. (real, Report §2.7)

```haskell
f x = let a = 1; b = 2
          g y = exp2
       in exp1              -- a, b and g are all in the same layout block

-- the same rule, written explicitly
f x = let { a = 1; b = 2; g y = exp2 } in exp1
```

The Report's "parse-error(t)" rule also closes an implicit block when the next token would otherwise be a syntax error, which is why `let x = 1 in x` works on one line. `NondecreasingIndentation` (off in GHC2024) allows a nested block at the same column as its parent; `DoAndIfThenElse` (GHC2024) allows `then`/`else` at the `do` block's column.

### Whitespace-sensitive operators (GHC 9.0, proposal #229)

```haskell
f !x = …        -- prefix '!' (no space after): bang pattern
f ~x = …        -- prefix '~': lazy (irrefutable) pattern
show @Int 3     -- prefix '@': type application;   xs@(x:_) tight infix: as-pattern
$(gen 3)  $$c   -- prefix '$' / '$$' with TemplateHaskell: splice
r.field         -- tight infix '.' with OverloadedRecordDot: field selection
f -x            -- prefix '-' with LexicalNegation: negation
a ! b   a ~ b   a $ b   a . b   -- loose infix (spaces): ordinary operators
```

### Keywords

Reserved identifiers (Haskell 2010, always reserved): (real, Report §2.4)

```
case  class  data  default  deriving  do  else  foreign  if  import  in
infix  infixl  infixr  instance  let  module  newtype  of  then  type  where  _
```

Reserved operators: (real, Report §2.4)

```
..  :  ::  =  \  |  <-  ->  @  ~  =>
```

Keywords added by GHC, reserved only where their extension and position apply (contextual):

```
forall ∀                 types (always a keyword in types; since 9.10 never an identifier in terms either)
family                   after type/data: type family, data family, type instance (TypeFamilies)
role                     type role T nominal (RoleAnnotations, GHC2024)
pattern                  pattern synonyms (PatternSynonyms)
stock newtype anyclass via    deriving strategies (DerivingStrategies, GHC2024; DerivingVia)
mdo rec                  recursive do (RecursiveDo); rec also in Arrows
proc  -<  -<<            arrow notation (Arrows)
static                   static pointers (StaticPointers)
qualified as hiding      imports (special identifiers, usable as variable names elsewhere)
splice quote             explicit level imports (ExplicitLevelImports, 9.14)
group by using           generalised list comprehensions (TransformListComp)
type, data               also namespace specifiers in import/export lists and terms
                         (ExplicitNamespaces); `type data` declarations (TypeData)
ccall capi prim javascript stdcall safe unsafe interruptible export dynamic wrapper
                         foreign declarations only
signature dependency     Backpack .hsig files (not covered further)
```

Reserved symbols added by GHC: `%` before a multiplicity (`LinearTypes`), `(# #)` (`UnboxedTuples`/`UnboxedSums`), `[| |]` `[|| ||]` `[e| [d| [t| [p|` and `'f` `''T` (`TemplateHaskell`), `[name| |]` (`QuasiQuotes`), `(| |)` (`Arrows`), `?x` (`ImplicitParams`), `#x` (`OverloadedLabels`). `UnicodeSyntax` accepts `∷ ⇒ → ← ∀ ★ ⊸ ⤙ ⤚ ⤛ ⤜ ⦇ ⦈ ⟦ ⟧` for `:: => -> <- forall * %1-> -< >- -<< >>- (| |) [| |]`.

## 2. Literals

### Numbers

```haskell
42  0o52  0O52  0x2A  0X2a                 -- decimal, octal, hexadecimal (Haskell 2010)
0b101010                                   -- binary (BinaryLiterals, GHC2024)
1_000_000  0xff_00_00  0b1100_1011         -- underscores ignored (NumericUnderscores, GHC2024)
3.14  6.022e23  1e-3  2.5E+2               -- floating: digits required on both sides of '.'
0x1.8p3  0x0.1p-4                          -- hexadecimal float, exponent base 2 (HexFloatLiterals, GHC2024)
1.2e6 :: Int                               -- integral scientific notation (NumDecimals)
-5                                         -- Haskell 2010: negate (fromInteger 5); with NegativeLiterals
                                           --   or LexicalNegation one token: fromInteger (-5)
3#  3##  3.0#  3.0##                       -- Int#, Word#, Float#, Double# (MagicHash)
0xFF#Word8  -1#Int16                       -- sized unboxed literals (ExtendedLiterals, 9.8)
```

Numeric literals are **overloaded**: `42 :: Num a => a` means `fromInteger 42`, `3.14 :: Fractional a => a` means `fromRational 3.14`. Ambiguous uses are resolved by **defaulting** (`default (Integer, Double)`, see §17). There are no type suffixes on boxed literals; annotate instead (`42 :: Word8`).

### Characters and strings

```haskell
'a'  '\n'  '\t'  '\\'  '\''  '"'                         -- Char
'\65'  '\o101'  '\x41'                                   -- decimal, octal, hex code points
'\NUL'  '\SOH'  '\DEL'  '\^A'                            -- ASCII names and control escapes
"hello\nworld"  "tab\there"  "quote \" inside"           -- String = [Char]
"\1234\&5"                                               -- \& is an empty separator
"a long string \
    \continued after a gap"                              -- string gap: \ whitespace \ is ignored
"text" :: Text                                           -- OverloadedStrings: fromString "text"
"bytes"#                                                 -- Addr# literal (MagicHash)

x = """
    Multiline: common indentation is stripped,
      relative indentation kept.
    """                                                  -- MultilineStrings (9.12)
M."text"                                                 -- QualifiedStrings (GHC 10.0): M.fromString "text"
```

There is no string interpolation in the language; libraries provide it as quasi-quoters (`[i|Hello #{name}|]`, §14). Raw strings: none (multiline strings still process escapes).

### Other literal-like forms

```haskell
True  False                     -- Bool constructors, not literals
()                              -- unit: the only value of type ()
[1, 2, 3]   []   1 : 2 : []     -- lists (all three are the same kind of value)
(1, "a", True)   (,) 1 "a"      -- tuples; (,) and (,,) are the constructors
(, True)   (1, , 3)             -- tuple sections (TupleSections, GHC2024)
[1 .. 10]  [1, 3 .. 9]  [1 ..]  ['a' .. 'z']   -- arithmetic sequences (Enum)
P { name = "Ada", age = 36 }    -- record construction
#name                           -- overloaded label: fromLabel @"name" (OverloadedLabels)
[(1, "one")] :: Map Int Text    -- list syntax for other types (OverloadedLists, IsList)
(# 1#, 'c' #)   (# 1# | #)      -- unboxed tuple / unboxed sum (UnboxedTuples, UnboxedSums)
```

No literals for maps, sets, regexes, durations, symbols or bytes beyond the above. At the type level, `"x" :: Symbol`, `42 :: Natural` and `'c' :: Char` are literal types (`DataKinds`, §5).

## 3. Bindings and declarations

All bindings are immutable; mutation exists only through reference types in `IO`/`ST`/`STM` (`IORef`, `STRef`, `TVar`, `MVar`). (sketch)

```haskell
answer :: Int                   -- type signature (optional at top level, warned about by -Wall)
answer = 42                     -- top-level binding

a, b :: Int                     -- one signature for several names
(a, b) = (1, 2)                 -- pattern binding (lazy: matched when a or b is demanded)
Just c = lookup 1 table         -- refutable pattern binding: fails at run time if Nothing

area r = let sq = r * r         -- let … in: local bindings in an expression
         in pi * sq

perimeter w h = 2 * (w + h')    -- where: local bindings scoped over a whole equation (and its guards)
  where h' = h

infixl 6 <+>                    -- fixity declaration
x <+> y = x + y                 -- operator definition

go n = let !acc = n * 2 in acc  -- bang: force before the body (BangPatterns, GHC2024)
let %1 y = f x in …             -- linear let (LinearTypes, 9.10)
let ?cmp = compare in sortBy' xs -- binding an implicit parameter (ImplicitParams)
```

Scoping: `let` and `where` groups are **recursive** (every binding sees every other), so `let xs = 1 : xs` is an infinite list. Inner bindings **shadow** outer ones (`-Wname-shadowing` warns). There are no constants distinct from bindings; a top-level binding without arguments is a **CAF** (constant applicative form) evaluated at most once. In GHC2024, `MonoLocalBinds` stops generalising some local bindings; `MonomorphismRestriction` keeps argument-less bindings with class constraints monomorphic unless they have a signature.

## 4. Functions

### Definitions by equations

```haskell
fact :: Integer -> Integer
fact 0 = 1                           -- equations are tried top to bottom
fact n = n * fact (n - 1)

classify :: Int -> String
classify n
  | n < 0     = "negative"           -- guards
  | n == 0    = "zero"
  | otherwise = "positive"           -- otherwise = True

lookupBoth k m
  | Just v <- lookup k m, v > 0 = v  -- pattern guard binds v (PatternGuards, GHC2024)
  | let d = 0, otherwise = d         -- let in a guard

x `divides` y = y `mod` x == 0       -- infix definition with backticks
(f . g) x = f (g x)                  -- (this is how Prelude's (.) is defined)
```

### Parameters

All functions take one argument; several parameters are **currying** (`a -> b -> c` = `a -> (b -> c)`), so partial application is just applying fewer arguments. There are no named, optional, default or variadic parameters in the language; idioms replace them. (sketch)

```haskell
add :: Int -> Int -> Int
add x y = x + y
inc = add 1                          -- partial application

data Opts = Opts { retries :: Int, verbose :: Bool }   -- "named/optional" parameters: a record
defaultOpts = Opts { retries = 3, verbose = False }
run defaultOpts { verbose = True }

printf "%d %s\n" (1 :: Int) "x"      -- "variadic": a type-class trick in Text.Printf

sort' :: (?cmp :: a -> a -> Ordering) => [a] -> [a]   -- implicit parameter (ImplicitParams)
sort' = sortBy ?cmp

show @Int 3                          -- explicit type argument (TypeApplications, GHC2024)
id @t x = x :: t                     -- binding a type argument (TypeAbstractions, 9.10)

vshow :: forall a -> Show a => a -> String   -- required type argument (RequiredTypeArguments, 9.10)
vshow t x = show (x :: t)
s = vshow Int 42                     -- the type is passed like a value, erased at run time
s' = vshow (type Int) 42             -- 'type' disambiguates when a value named Int is in scope
```

### Lambdas, sections, operators as functions

```haskell
\x -> x + 1                      -- lambda
\x y -> x * y                    -- several arguments
\(a, b) -> a + b                 -- patterns in lambdas
\case { Just x -> x; Nothing -> 0 }       -- \case (LambdaCase, GHC2024)
\cases { 0 _ -> 1; n m -> n * m }         -- several scrutinees (9.4)

(+ 1)   (1 +)   (`div` 2)   (2 `div`)     -- sections: partially applied operators
(- 1)                            -- NOT a section in Haskell 2010: negative one; use (subtract 1)
                                 -- with LexicalNegation, (- 1) is a section and (-1) a number
(+) 1 2                          -- any operator in parentheses is a prefix function
1 `elem` [1, 2]                  -- any function in backticks is infix
(.field)                         -- field projection function (OverloadedRecordDot)
```

### Composition and pipelines

```haskell
(f . g) x == f (g x)             -- composition (right to left)
f $ g $ h x                      -- application with the lowest precedence: f (g (h x))
x & h & g & f                    -- reverse application, left to right (Data.Function)
xs <&> f                         -- flipped fmap (Data.Functor)
(f >>> g) x == g (f x)           -- left-to-right composition (Control.Arrow / Control.Category)
countWords = length . words      -- point-free style: no named argument
```

### Recursion

Any binding may be recursive, including local ones and mutually recursive groups; there is no `rec` keyword for functions and no tail-call annotation (GHC compiles tail calls as jumps). `fix f = let x = f x in x` (`Data.Function`) gives anonymous recursion.

## 5. Types

### Annotations and basic types

```haskell
x :: Int                         -- signature on a binding
(length xs :: Int)               -- annotation on an expression
\(n :: Int) -> n + 1             -- annotation on a pattern (ScopedTypeVariables, GHC2024)

Int  Word  Integer  Natural      -- machine int, machine word, bignum, non-negative bignum
Int8 Int16 Int32 Int64  Word8 … Word64
Double  Float  Rational          -- IEEE doubles/floats, exact ratios (Data.Ratio)
Char  Bool  ()  String           -- String is a synonym for [Char]
Text  ByteString                 -- not built in: packages text and bytestring
Int#  Word#  Double#  Addr#      -- unboxed primitive types (MagicHash, GHC.Exts)
```

### Functions, tuples, lists, optionals

```haskell
Int -> Int -> Bool               -- function type, right-associative
a %1 -> b                        -- linear function (LinearTypes); a ⊸ b with UnicodeSyntax
a %m -> b                        -- multiplicity-polymorphic function
(Int, String)   ()               -- tuples, unit
(# Int#, Double# #)   (# Int# | Bool #)   -- unboxed tuple / sum
[Int]                            -- list
Maybe Int                        -- optional: Nothing | Just 3
Either String Int                -- success or failure: Left "err" | Right 3
IO ()   STM Int   ST s Int       -- effect types
```

No union, intersection, structural record or literal-union types exist for values. Sums are declared (`data`); "nullable" is `Maybe`.

### Polymorphism, constraints, quantification

```haskell
id :: a -> a                                 -- implicitly universally quantified
id :: forall a. a -> a                       -- explicit (ExplicitForAll, GHC2024)
elem :: (Foldable t, Eq a) => a -> t a -> Bool    -- class constraints before =>
runST :: (forall s. ST s a) -> a             -- rank-2: forall to the left of an arrow (RankNTypes)
f :: forall {k} (a :: k). Proxy a -> ()      -- {k}: inferred, cannot be applied with @
g :: (a ~ Int) => a -> a                     -- type equality constraint;  ~~ is kind-heterogeneous
h :: (forall x. Show x => Show (f x)) => …   -- quantified constraint (QuantifiedConstraints)
xs :: [forall a. a -> a]                     -- impredicative instantiation (ImpredicativeTypes)
vshow :: forall a -> Show a => a -> String   -- visible, required quantifier (RequiredTypeArguments)
```

### Synonyms, newtypes, kinds

```haskell
type Name = String                           -- synonym: a new name, the same type
type Pair a = (a, a)                         -- parameterised synonym
type Const a _ = a                           -- wildcard binder (9.12)
type Stringy a = (Show a, IsString a)        -- constraint synonym (ConstraintKinds, GHC2024)

newtype Age = Age Int                        -- distinct type, same run-time representation

Type   Constraint   Type -> Type             -- kinds (import Data.Kind)
*                                            -- legacy spelling of Type (StarIsType, GHC2024)
type T :: (Type -> Type) -> Type             -- standalone kind signature (GHC2024)
data Proxy (a :: k) = Proxy                  -- kind annotation on a binder (KindSignatures, PolyKinds)
TYPE IntRep   TYPE (BoxedRep Unlifted)       -- representation-indexed kinds (GHC.Exts)
Multiplicity: One  Many                      -- the kind of m in a %m -> b
```

### Type-level data and operators

```haskell
'True  '[]  '[Int, Bool]  '(Int, Bool)  'Just  -- promoted constructors (DataKinds, GHC2024)
"name" :: Symbol   42 :: Natural   'c' :: Char  -- type-level literals (GHC.TypeLits)
n + 1   a * b   2 ^ n   CmpNat a b   AppendSymbol "a" "b"   -- type-level operators (GHC.TypeLits)
a :+: b   f :.: g                             -- user type operators (TypeOperators, GHC2024)
a :~: b                                       -- propositional equality (Data.Type.Equality)
F a                                           -- type family application (§6)
TypeError (Text "msg" :$$: ShowType t)        -- custom compile error (GHC.TypeError)
```

### Partial signatures and holes

```haskell
f :: _ -> Int                    -- wildcard: GHC infers this part (PartialTypeSignatures warns, or accepts)
g :: _a -> _a                    -- named wildcard (NamedWildCards, GHC2024)
h :: (Show a, _) => a -> String  -- extra-constraints wildcard
k = map _ xs                     -- typed hole in an expression: an error listing the expected type and fits
```

## 6. Data type declarations

### Algebraic data types and records

```haskell
data Bool = False | True                              -- enumeration
data Shape = Circle Double | Rect Double Double       -- sum of products
data Pair a b = Pair a b                              -- parameterised
data Void                                             -- no constructors (EmptyDataDecls, GHC2024)
data Person = Person
  { name :: String                                    -- record: fields generate selector functions
  , age  :: !Int                                      -- '!' strict field
  , tags :: ~[String]                                 -- '~' lazy field (meaningful under StrictData)
  , pos  :: {-# UNPACK #-} !Point                     -- stored inline, not as a pointer
  }
data Op = Int :+ Int | Int :* Int                     -- infix constructors (start with ':')
infixl 6 :+
data T = A | B deriving (Eq, Show)                    -- deriving clause
```

`DuplicateRecordFields` allows two types in one module to share a field name; `NoFieldSelectors` stops fields generating top-level functions (`FieldSelectors` is on in GHC2024).

### `newtype`

```haskell
newtype Meters = Meters Double deriving (Show, Eq, Ord, Num)   -- exactly one field, one constructor
newtype Parser a = Parser { runParser :: String -> Maybe (a, String) }
```

### GADTs and existential types

```haskell
data Expr :: Type -> Type where                       -- GADT syntax (GADTSyntax, GADTs: GHC2024)
  IntE  :: Int -> Expr Int
  If    :: Expr Bool -> Expr a -> Expr a -> Expr a
  Pair  :: { first :: Expr a, second :: Expr b } -> Expr (a, b)   -- GADT record syntax

data Showable = forall a. Show a => MkShowable a      -- existential (ExistentialQuantification, GHC2024)
data Showable' where MkShowable' :: Show a => a -> Showable'      -- the same, GADT style

data KindVal a where
  K :: forall k. forall (a :: k) -> k -> KindVal a    -- visible forall in a constructor (9.14)

type data Nat = Zero | Succ Nat                       -- constructors exist only as types (TypeData, 9.6)
```

### Type classes

```haskell
class Eq a => Ord a where                             -- Eq is a superclass
  compare :: a -> a -> Ordering
  (<=)    :: a -> a -> Bool
  x <= y = compare x y /= GT                          -- default method
  {-# MINIMAL compare | (<=) #-}                      -- which methods an instance must define
  infix 4 <=                                          -- fixity inside the class

class Container f where
  type Elem f :: Type                                 -- associated type family
  type Elem f = Int                                   -- associated type default
  data Index f                                        -- associated data family
  empty :: f
  default empty :: Monoid f => f                      -- default signature (DefaultSignatures)
  empty = mempty

class Convert a b | a -> b where convert :: a -> b    -- functional dependency (FunctionalDependencies)
class (forall x. Show x => Show (f x)) => ShowF f     -- quantified superclass (QuantifiedConstraints)
class C                                               -- nullary class (MultiParamTypeClasses)
```

### Instances

```haskell
instance Show Shape where
  show (Circle r) = "circle " ++ show r
  show (Rect w h) = "rect"

instance Show a => Show (Tree a) where                -- instance context
  showsPrec :: Int -> Tree a -> ShowS                 -- method signature (InstanceSigs, GHC2024)
  showsPrec = …

instance Container [Int] where                        -- FlexibleInstances (GHC2024)
  type Elem [Int] = Int
  data Index [Int] = ListIx Int
  empty = []

instance {-# OVERLAPPING #-} Show [Char] where …      -- also OVERLAPPABLE, OVERLAPS, INCOHERENT
```

### Deriving

```haskell
data T = T Int deriving (Eq, Ord, Show, Read, Enum, Bounded)     -- stock classes
data F a = F a deriving (Functor, Foldable, Traversable, Generic, Data, Lift)   -- GHC2024

newtype Age = Age Int
  deriving stock    Show                              -- strategies (DerivingStrategies, GHC2024)
  deriving newtype  (Num, Eq)                         -- reuse Int's instance (GeneralisedNewtypeDeriving)
  deriving anyclass ToJSON                            -- empty instance, defaults fill it (DeriveAnyClass)
  deriving (Semigroup) via (Sum Int)                  -- via a representation-equal type (DerivingVia)

deriving instance Show T                              -- standalone (StandaloneDeriving, GHC2024)
deriving stock instance Eq a => Eq (F a)
deriving via (Sum Int) instance Monoid Age
```

### Type families and data families

```haskell
type family Elem c                                    -- open family (TypeFamilies)
type instance Elem [e] = e

type family F a where                                 -- closed family: equations tried in order
  F Int  = Double
  F a    = String

type family Id a = r | r -> a                         -- injectivity annotation (TypeFamilyDependencies)
type family Length (xs :: [k]) :: Natural where       -- kind signatures on families
  Length '[]       = 0
  Length (_ ': xs) = 1 + Length xs

data family Vec a                                     -- data family: each instance is a new type
data instance Vec Bool = VBool BitArray
newtype instance Vec Int = VInt (UArray Int Int)
```

### Pattern synonyms, roles, modules as types

```haskell
pattern Arrow t1 t2 = App "->" [t1, t2]               -- bidirectional (PatternSynonyms)
pattern Head x <- (x : _)                             -- match-only
pattern Pos n <- ((\x -> (x > 0, x)) -> (True, n)) where Pos n = abs n   -- explicitly bidirectional
pattern Point{px, py} = (px, py)                      -- record pattern synonym
{-# COMPLETE Arrow, Int #-}                           -- tell the coverage checker these cover the type

type role Set nominal                                 -- role annotation (RoleAnnotations, GHC2024)
```

Objects and module types: none. Records of functions play the role of objects; Backpack signatures (`.hsig` files) are module types and are rarely used.

## 7. Patterns

Patterns appear in equations, lambdas, `case`, `let`/`where`, `do` binds, comprehension generators and guards. (sketch; grammar per Report §3.17 plus GHC extensions)

```haskell
f 0 = …                   -- literal (numeric patterns use ==, so need Eq and Num)
f 'a' = …   f "hi" = …    -- character and string literals
f x = …                   -- variable: binds anything
f _ = …                   -- wildcard
f Nothing = …             -- nullary constructor
f (Just x) = …            -- constructor with sub-patterns
f (x : xs) = …            -- infix constructor
f (Person { name = n }) = …         -- record pattern (other fields ignored)
f Person { name } = …               -- record pun (NamedFieldPuns, GHC2024)
f Person { .. } = name ++ show age  -- record wildcard: binds every field (RecordWildCards)
f (a, b, _) = …           -- tuple
f [a, b] = …              -- list of exactly two
f [] = …                  -- empty list
f all@(x : _) = …         -- as-pattern: binds the whole value too
f ~(a, b) = …             -- lazy (irrefutable): matched only when a or b is used
f !x = …                  -- bang: force to weak head normal form first (BangPatterns, GHC2024)
f (-1) = …                -- negative literal
f (n :: Int) = …          -- signature pattern (ScopedTypeVariables)
f (view -> Just x) = …    -- view pattern: apply view, match the result (ViewPatterns)
f (Cupcake; Cookie) = …   -- or-pattern; may not bind variables (OrPatterns, 9.12)
f (Just @t x) = …         -- bind a constructor's type argument (TypeAbstractions)
f (Typed Int n) = …       -- match a required type argument (9.14 GADT form)
f (# a, b #) = …          -- unboxed tuple
f $(genPat 3) = …         -- Template Haskell pattern splice
f [expr|'int:n|] = …      -- quasi-quoted pattern
f (n + 1) = …             -- n+k pattern (NPlusKPatterns; removed in Haskell 2010, off by default)
```

Guards attach to any pattern-matching equation or alternative:

```haskell
case e of
  Just x | x > 0, even x -> "positive even"       -- boolean guards, comma = and
         | Right y <- parse x -> show y            -- pattern guard
         | let z = x * 2, z > 10 -> "big"          -- let guard
  _ -> "other"
case v of {}                                       -- empty case: for uninhabited types (EmptyCase, GHC2024)
```

Patterns are **linear**: a variable may appear once (`f (x, x)` is illegal). There are no range patterns, type-test patterns or regex patterns.

## 8. Expressions and control flow

### Conditionals

```haskell
if n > 0 then "pos" else "non-pos"           -- an expression; else is mandatory
if | n < 0     -> "neg"                       -- multi-way if (MultiWayIf)
   | n == 0    -> "zero"
   | otherwise -> "pos"
case parse s of                               -- case: patterns, guards, layout block after 'of'
  Left err -> fail err
  Right v  -> pure v
```

There is no ternary operator other than `if`; `bool f t cond` (`Data.Bool`) is the function form.

### `let`, `where`, blocks

```haskell
let x = 1
    y = 2
in x + y                                      -- let is an expression

f x = y * 2 where y = x + 1                   -- where is attached to an equation
```

Blocks in the C sense do not exist; a `do` block or a `let` provides sequencing or scoping.

### `do` notation

`do` sequences actions in any `Monad`; it desugars to `>>=` and `>>`. (sketch)

```haskell
main :: IO ()
main = do
  name <- getLine                             -- bind the result of an action
  let greeting = "hi " ++ name                -- let statement (no 'in')
  putStrLn greeting                           -- an action whose result is discarded
  Just n <- pure (readMaybe name)             -- failable pattern: calls fail (MonadFail)
  pure ()                                     -- last statement is the block's value

-- desugars to:  getLine >>= \name -> let greeting = … in putStrLn greeting >> …

M.do { x <- u; M.return x }                   -- qualified do: uses M.>>= (QualifiedDo, 9.0)
mdo { xs <- Just (1 : xs); return xs }        -- recursive do (RecursiveDo)
do { rec { a <- f b; b <- g a }; pure a }     -- rec block
when (x > 0) do                               -- do block as an argument without $ (BlockArguments)
  print x
```

`ApplicativeDo` (no new syntax) desugars independent statements with `<*>` so a `do` block can run in an `Applicative`.

### Loops

There are no loop statements. Iteration is recursion or a library combinator. (sketch)

```haskell
sumTo n = go 0 1 where                         -- recursion with an accumulator
  go !acc i | i > n     = acc
            | otherwise = go (acc + i) (i + 1)

forM_ [1 .. 10] $ \i -> print i               -- for-each over a Foldable (Control.Monad)
for_ xs print                                  -- Data.Foldable
mapM_ print xs ; traverse_ print xs
replicateM_ 3 (putStrLn "hi")                  -- repeat n times
forever (getLine >>= putStrLn)                 -- infinite loop (exit by exception)
foldl' (+) 0 xs                                -- strict left fold
iterate (* 2) 1                                -- infinite list of iterates
until (> 100) (* 2) 1                          -- loop until a predicate holds
when (n > 0) act ; unless ok act               -- conditional actions
```

Early return, `break` and `continue`: none. Use a recursive function's base case, `Either`/`ExceptT` short-circuiting (§10), or `Maybe` with `do`.

### Comprehensions

```haskell
[x * 2 | x <- xs, even x]                          -- generator, filter
[(x, y) | x <- [1 .. 3], y <- "ab"]                -- nested generators
[y | x <- xs, let y = x + 1, y > 2]                -- let in a comprehension
[(x, y) | x <- xs | y <- ys]                       -- parallel (zip) (ParallelListComp)
[x | Just x <- ms]                                 -- failed pattern matches are skipped
[ (the dept, sum salary)                           -- SQL-like (TransformListComp)
| (name, dept, salary) <- employees
, then group by dept using groupWith
, then sortWith by (sum salary) ]
[x + y | x <- Just 1, y <- Just 2]                 -- any monad (MonadComprehensions)
```

### Arrow notation

```haskell
{-# LANGUAGE Arrows #-}
addA f g = proc x -> do      -- proc pattern -> command
  y <- f -< x                -- feed x into arrow f
  z <- g -< x
  returnA -< y + z
```

## 9. Operators

All operators are ordinary functions with a declared **fixity**: `infixl`, `infixr` or `infix` and a precedence 0–9 (9 binds tightest; function application binds tighter than any operator, effectively 10). Undeclared operators are `infixl 9`. Prefix minus is the only prefix operator in Haskell 2010 and has precedence 6. Table 4.1 of the Report (real), extended with common `base` operators (sketch from `base` documentation):

| Prec | Left (`infixl`) | Non-assoc (`infix`) | Right (`infixr`) |
| --- | --- | --- | --- |
| 9 | `!!`, `!?` | | `.` |
| 8 | `shiftL`, `shiftR` (`Data.Bits`) | | `^`, `^^`, `**` |
| 7 | `*`, `/`, `div`, `mod`, `rem`, `quot`, `%`, `.&.` | | |
| 6 | `+`, `-`, `xor` | | `<>` |
| 5 | `.\|.` | | `:`, `++`, `:\|` |
| 4 | `<$>`, `<$`, `$>`, `<*>`, `*>`, `<*` | `==`, `/=`, `<`, `<=`, `>`, `>=`, `elem`, `notElem` | |
| 3 | `<\|>` | | `&&`, `***`, `&&&` |
| 2 | | | `\|\|`, `+++`, `\|\|\|` |
| 1 | `>>`, `>>=`, `&`, `<&>` | | `=<<`, `>=>`, `<=<`, `>>>`, `<<<` |
| 0 | `on` | | `$`, `$!`, `seq` |

Type-level: `->` is `infixr -1` (looser than anything); `~` and `:~:` are `infix 4`; `=>` separates constraints.

User-defined operators and fixity:

```haskell
infixr 5 +++                              -- declare before or after the definition, same scope
(+++) :: [a] -> [a] -> [a]
xs +++ ys = foldr (:) ys xs

infixl 4 `combine`                        -- fixity for a backticked function
data a :+: b = L a | R b                  -- type operator (TypeOperators)
infixr 5 :+:
(!) :: Map k v -> k -> v                  -- prefix-looking definition of an infix operator
```

Operator characters: `! # $ % & * + . / < = > ? @ \ ^ | - ~ :` and Unicode symbols. Reserved operator spellings (`..`, `:`, `::`, `=`, `\`, `|`, `<-`, `->`, `@`, `~`, `=>`) cannot be redefined; an operator starting with `:` is a constructor.

## 10. Errors

Haskell has two separate mechanisms: **values** for expected failures and **exceptions** for everything else. Exceptions never appear in types. (sketch)

```haskell
-- values
safeDiv :: Int -> Int -> Maybe Int
safeDiv _ 0 = Nothing
safeDiv a b = Just (a `div` b)

parseAge :: String -> Either String Int
parseAge s = case readMaybe s of
  Nothing -> Left ("not a number: " ++ s)
  Just n | n < 0     -> Left "negative"
         | otherwise -> Right n

do a <- parseAge x; b <- parseAge y; pure (a + b)   -- do short-circuits on the first Left
traverse parseAge ["1", "2", "x"]                   -- Left "not a number: x"
either show show r ; maybe 0 (+ 1) m ; fromMaybe 0 m

-- ExceptT / effect-library errors (mtl style)
throwError NotFound ; action `catchError` handler

-- exceptions (Control.Exception)
error "impossible"                   -- ErrorCall, from pure code (with a call stack)
undefined                            -- ⊥ of any type
throwIO (userError "boom")           -- throw in IO
throw MyException                    -- throw from pure code (imprecise)
r <- try (readFile p) :: IO (Either IOException String)
action `catch` \(e :: ArithException) -> pure 0
handle (\(SomeException e) -> …) action
bracket (openFile p ReadMode) hClose (\h -> hGetLine h)   -- acquire / release / use
action `finally` cleanup ; action `onException` rollback
mask $ \restore -> do …              -- defer asynchronous exceptions
evaluate (force x)                   -- force a value so pure exceptions surface here

data MyException = MyException deriving Show
instance Exception MyException       -- user exception types

assert (n >= 0) result               -- Control.Exception.assert: checked unless -O / -fignore-asserts
head :: HasCallStack => [a] -> a     -- HasCallStack: error messages carry the caller's location
```

There is no `?` operator, `try` keyword or `defer`; `do` over `Either`/`Maybe`/`ExceptT` plays the role of `?`, and `bracket`/`finally` play the role of `defer`/`finally`.

## 11. Effects, async and concurrency

There is no effect-declaration syntax in GHC: effects are types (`IO`, `ST s`, `STM`, transformer stacks, library `Eff es`) and everything below is library API on top of `do` notation. (sketch)

```haskell
-- IO and local state
ref <- newIORef 0 ; modifyIORef' ref (+ 1) ; readIORef ref
runST $ do { r <- newSTRef 0; modifySTRef' r (+ 1); readSTRef r }   -- pure result, rank-2 scoped

-- threads and channels
tid <- forkIO (worker chan)          -- green thread
mv  <- newEmptyMVar ; putMVar mv 1 ; takeMVar mv     -- one-slot blocking box
ch  <- newChan ; writeChan ch x ; readChan ch
killThread tid ; throwTo tid ThreadKilled             -- cancellation = asynchronous exception
threadDelay 1000000                                   -- microseconds

-- STM (Control.Concurrent.STM)
atomically $ do
  v <- readTVar tv
  when (v < n) retry                 -- block until a read TVar changes
  writeTVar tv (v - n)
atomically (a `orElse` b)            -- alternative transaction

-- structured concurrency (async package)
withAsync job $ \a -> wait a
(x, y) <- concurrently getA getB
r <- race (threadDelay 1000000) getA                  -- loser cancelled
mapConcurrently fetch urls

-- pure parallelism
a `par` (b `pseq` a + b)             -- spark a, evaluate b, then combine (Control.Parallel)

-- effect libraries (example: effectful)
data FileSystem :: Effect where      -- an effect is a GADT
  ReadFile :: FilePath -> FileSystem m String
readF :: FileSystem :> es => FilePath -> Eff es String   -- requirement as a constraint
runFileSystemIO :: IOE :> es => Eff (FileSystem : es) a -> Eff es a
```

Generators and `async`/`await` keywords: none (laziness and streaming libraries such as `conduit` and `streamly` serve as generators; the wasm backend's async JS FFI is the only `await`, inside foreign-import strings, §16). Resource scopes: `bracket`, `withFile`, `ResourceT`.

## 12. Ownership and memory syntax

GHC is garbage-collected and has no ownership, borrowing or lifetime syntax. The memory-relevant syntax is about evaluation, representation and linearity. (sketch)

```haskell
data P = P !Double {-# UNPACK #-} !Int   -- strict and unpacked fields
{-# LANGUAGE StrictData #-}              -- fields strict by default in this module (~ opts out)
{-# LANGUAGE Strict #-}                  -- bindings strict by default too
f !x = …   let !y = e in …               -- bang patterns
x `seq` y   f $! x   deepseq / force     -- forcing

a %1 -> b      a ⊸ b      a %m -> b      -- linear and multiplicity-polymorphic arrows
let %1 x = u in …                         -- linear let (9.10)
data R = R { x %'Many :: Int, y :: Char } -- unrestricted field in linear code (9.14)
Ur a                                     -- "unrestricted" wrapper (linear-base library)

Int#   (# a, b #)   TYPE IntRep          -- unboxed values (never thunks, never ⊥)
type data / UnliftedDatatypes / UnliftedNewtypes   -- unlifted user types

Ptr a  FunPtr f  ForeignPtr a  StablePtr a        -- foreign memory (Foreign.*)
alloca $ \p -> …   malloc / free   mallocForeignPtr
unsafePerformIO   unsafeCoerce   unsafeFreeze   unsafeIndex   -- escape hatches
{-# LANGUAGE Safe #-}  {-# LANGUAGE Trustworthy #-}  {-# LANGUAGE Unsafe #-}   -- Safe Haskell
```

There are no `unsafe` blocks; unsafety is a property of the functions used and of the module's Safe Haskell mode.

## 13. Modules and visibility

```haskell
module Data.Stack                         -- module name = file path Data/Stack.hs
  ( Stack                                 -- export the type, not its constructors (abstract)
  , Tree (..)                             -- the type with all constructors and fields
  , Shape (Circle, Rect)                  -- selected constructors
  , push, pop                             -- functions
  , type (++)                             -- type operator (ExplicitNamespaces)
  , pattern Arrow                         -- pattern synonym (specifier deprecated in 9.14 for `data`)
  , module Data.Stack.Internal            -- re-export everything imported from a module
  -- * Section heading for Haddock
  ) where

import Data.List                          -- everything exported by the module
import Data.List (sortBy, nub)            -- only these
import Data.List hiding (insert)          -- everything except
import qualified Data.Map as Map          -- only as Map.lookup
import Data.Map qualified as Map          -- the same (ImportQualifiedPost, GHC2024)
import Data.Map (Map)                     -- common pairing: unqualified type, qualified functions
import Data.Text as T                     -- unqualified and as T.
import "containers" Data.Map              -- package-qualified (PackageImports)
import {-# SOURCE #-} A                   -- import through an A.hs-boot file (mutual recursion)
import safe Data.List                     -- require a Safe module (Safe Haskell)
import splice A (gen)                     -- compile-time-only import (ExplicitLevelImports, 9.14)
import quote B (runtimeVal)               -- only inside quotes
import Prelude ()                         -- import nothing from Prelude (replaces the implicit import)
```

A module without a header is `module Main (main) where`; the program entry point is `main :: IO ()`. Visibility is only the export list: no `public`/`private` modifiers, and an omitted export list exports everything defined at top level. Instances are always exported and imported (they cannot be hidden). Packages are declared in `.cabal` files (`build-depends`, `exposed-modules`, `default-language: GHC2024`, `default-extensions`); there are no namespaces beyond hierarchical module names.

## 14. Metaprogramming syntax

### Template Haskell quotes and splices

(real, User's Guide §6.13.1)

```haskell
{-# LANGUAGE TemplateHaskell #-}          -- TemplateHaskellQuotes: quotes only, no splices
[| 1 + 2 |]    [e| 1 + 2 |]               -- expression quote :: Quote m => m Exp
[d| f x = x |]                            -- declaration quote :: m [Dec]
[t| Maybe Int |]                          -- type quote :: m Type
[p| (x, _) |]                             -- pattern quote :: m Pat
[|| 1 + 2 ||]   [e|| … ||]                -- typed quote :: Quote m => Code m Int
$(gen 3)   $gen                           -- splice (no space after $): expression, pattern, type or decls
$$(code)   $$code                         -- typed splice
'map  'Just                               -- quoted value/constructor name :: Name
''Maybe  ''Show                           -- quoted type/class name
plusC = [| $oneC + $twoC |]               -- splices nested in quotes
makeLenses ''User                         -- top-level declaration splice (the $( ) may be omitted)
$(return [])                              -- an empty splice: splits the module into declaration groups
x = $(lift (fib 20))                      -- compute at compile time and embed the value
```

### Quasi-quotes

```haskell
{-# LANGUAGE QuasiQuotes #-}
[sql| SELECT * FROM users WHERE id = ? |]    -- [quoter| raw text |]: quoteExp/quotePat/quoteType/quoteDec
[expr|1 + 2|]                                -- user parser from the User's Guide example
```

No escaping inside: the text ends at the first `|]`.

### Pragmas

(sketch; list per User's Guide §6.20)

```haskell
{-# LANGUAGE GHC2024, LambdaCase #-}        -- editions and extensions (file top)
{-# OPTIONS_GHC -Wall -fplugin=LiquidHaskell #-}
{-# INLINE f #-}   {-# INLINABLE f #-}   {-# NOINLINE f #-}   {-# OPAQUE f #-}
{-# INLINE [2] f #-}   {-# NOINLINE [~1] f #-}                  -- phase control
{-# INLINE CONLIKE f #-}
{-# SPECIALISE f :: Int -> Int #-}                              -- also SPECIALIZE
{-# SPECIALISE f @Int False :: Int -> Char #-}                  -- expression form (9.14)
{-# SPECIALISE instance Eq (Foo Int) #-}
{-# RULES "map/map" forall f g xs. map f (map g xs) = map (f . g) xs #-}
{-# UNPACK #-}   {-# NOUNPACK #-}                               -- on fields
{-# COMPLETE P, Q #-}                                           -- pattern-synonym coverage
{-# OVERLAPPING #-} {-# OVERLAPPABLE #-} {-# OVERLAPS #-} {-# INCOHERENT #-}   -- on instances
{-# MINIMAL a | (b, c) #-}                                      -- in classes
{-# WARNING f "use g" #-}   {-# DEPRECATED f "use g" #-}
{-# SOURCE #-}                                                  -- in imports
{-# SCC "label" #-}                                             -- profiling cost centre
{-# ANN f "anything" #-}                                        -- annotation for plugins
{-# LINE 42 "Foo.vhs" #-}   {-# COLUMN 7 #-}
```

### Deriving, generics, reflection, static code

```haskell
data User = User { … } deriving (Generic)            -- shape as a type: Rep User
instance ToJSON User                                  -- default methods use Generic
deriving anyclass (ToJSON, FromJSON)                  -- the same, in the deriving clause
typeRep @Int   typeOf x   eqTypeRep r1 r2             -- Type.Reflection
natVal (Proxy @3)   symbolVal (Proxy @"x")            -- type-level literal to value
ref = static inc                                      -- StaticPtr (StaticPointers)
```

Compiler plugins are enabled with `-fplugin=Module` (command line, `OPTIONS_GHC` or `.cabal`); there is no in-source macro system besides TH and CPP.

## 15. Specification and proof syntax

GHC has no contract, invariant or proof syntax. The pieces that play those roles: (sketch)

```haskell
data a :~: b where Refl :: a :~: a                   -- type equality evidence (Data.Type.Equality)
castWith :: (a :~: b) -> a -> b
symm :: a :~: b -> b :~: a ; symm Refl = Refl       -- a "proof" by pattern matching (only sound if forced)

assert (sorted xs) (binarySearch x xs)               -- runtime assertion, disabled with -O
instance TypeError (Text "no Show for functions") => Show (a -> b)   -- compile-time rejection

-- Haddock doctests, run by doctest / cabal-docspec
-- >>> reverse [1, 2, 3]
-- [3,2,1]

prop_reverse :: [Int] -> Bool                        -- QuickCheck property (a convention: prop_ prefix)
prop_reverse xs = reverse (reverse xs) == xs

inspect $ 'lhs === 'rhs                              -- inspection-testing: check optimised Core (plugin)
```

Refinement types, termination metrics, lemmas and proofs are Liquid Haskell's: see [Part II](#part-ii-liquid-haskell).

## 16. Foreign interface

(sketch from the User's Guide §6.17 and Report chapter 8 forms)

```haskell
{-# LANGUAGE ForeignFunctionInterface #-}             -- GHC2024; CApiFFI for capi
foreign import ccall unsafe "math.h sin" c_sin :: CDouble -> CDouble
foreign import ccall safe "write" c_write :: CInt -> Ptr CChar -> CSize -> IO CSsize
foreign import ccall interruptible "sleep" c_sleep :: CUInt -> IO CUInt   -- InterruptibleFFI
foreign import capi "header.h f" f :: CInt -> IO CInt                  -- compile through the C header
foreign import capi "pi.h value pi" c_pi :: CDouble                    -- a C constant or macro
foreign import ccall "&free" p_free :: FunPtr (Ptr a -> IO ())         -- address of a C function
foreign import ccall "wrapper" mkCb :: (CInt -> IO ()) -> IO (FunPtr (CInt -> IO ()))
foreign import ccall "dynamic" callCb :: FunPtr (CInt -> IO ()) -> CInt -> IO ()
foreign import prim "foo" foo :: ByteArray# -> (# Int#, Int# #)        -- Cmm (GHCForeignImportPrim)
foreign export ccall "hs_fib" fib :: CInt -> CInt                      -- callable from C

-- JavaScript backend (tech preview)
foreign import javascript "((x,y) => { return x + y; })" js_add :: Int -> Int -> Int
-- WebAssembly backend (tech preview), async JS FFI
foreign import javascript safe "const r = await fetch($1); return r.text();"
  js_fetch :: JSString -> IO JSString
foreign export javascript "my_fib" fib :: Word -> Word
```

`safe` (default) lets other Haskell threads run during the call; `unsafe` is cheaper and guarantees no GC during the call. Newtypes around marshallable types are unwrapped automatically.

## 17. Language-specific forms

### Records: dot access, puns, updates

```haskell
{-# LANGUAGE OverloadedRecordDot, DuplicateRecordFields #-}
data Person  = Person  { name :: String }
data Company = Company { name :: String, owner :: Person }
c.name ++ c.owner.name                      -- getField @"name" c  (OverloadedRecordDot, 9.2)
map (.name) people                          -- projection section
p { name = "Grace" }                        -- record update (Haskell 2010)
c { owner.name = "x" }                      -- nested update (OverloadedRecordUpdate: EXPERIMENTAL,
                                            --   needs RebindableSyntax and user getField/setField)
let Person{..} = p in name                  -- wildcard binding
```

### Type-class defaulting and rebindable syntax

```haskell
default (Integer, Double)                   -- which types ambiguous numeric constraints try
default Monoid ([Int])                      -- per-class default (NamedDefaults, 9.12)
{-# LANGUAGE RebindableSyntax #-}           -- do, if, literals use whatever >>=, ifThenElse,
                                            --   fromInteger are in scope
```

### Implicit parameters and labels

```haskell
f :: (?logger :: String -> IO ()) => Int -> IO ()
f n = ?logger (show n)
let ?logger = putStrLn in f 3               -- dynamic scoping with static types (ImplicitParams)
#name :: Label "name"                       -- OverloadedLabels: fromLabel @"name"
```

### Typed holes and deferred errors

```haskell
foo xs = map _f xs              -- error reports the hole's type and candidate fits
{-# OPTIONS_GHC -fdefer-type-errors #-}     -- type errors become runtime exceptions
```

### GHCi commands (the REPL)

```
:t expr   :type +d expr   :k Type   :i Name   :browse Module   :load File   :reload
:set -XGADTs   :doc name   :break f   :step   :stepout (9.14)   :q
```

## 18. A complete file

(sketch: not compiled; every form is documented above)

```haskell
{-# LANGUAGE GHC2024, OverloadedStrings, OverloadedRecordDot, DerivingVia #-}
-- | A tiny typed key-value store with a command interpreter.
module Store
  ( Store, Command (..), Reply (..)
  , newStore, run
  ) where

import Control.Concurrent.STM (STM, TVar, newTVarIO, readTVar, writeTVar, atomically)
import Data.Map.Strict qualified as Map
import Data.Monoid (Sum (..))
import Data.Text (Text)

newtype Version = Version Int
  deriving stock Show
  deriving (Semigroup, Monoid) via (Sum Int)

data Entry = Entry { value :: !Text, version :: !Version }
  deriving stock Show

newtype Store = Store (TVar (Map.Map Text Entry))

-- | Commands are a GADT: each fixes the type of its reply.
data Command r where
  Get    :: Text -> Command (Maybe Text)
  Put    :: Text -> Text -> Command Version
  Delete :: Text -> Command Bool

data Reply = forall r. Show r => Reply r

newStore :: IO Store
newStore = Store <$> newTVarIO Map.empty

step :: Store -> Command r -> STM r
step (Store tv) = \case
  Get k -> fmap (.value) . Map.lookup k <$> readTVar tv
  Put k v -> do
    m <- readTVar tv
    let ver = maybe (Version 1) (\e -> e.version <> Version 1) (Map.lookup k m)
    writeTVar tv (Map.insert k Entry { value = v, version = ver } m)
    pure ver
  Delete k -> do
    m <- readTVar tv
    case Map.lookup k m of
      Nothing -> pure False
      Just _  -> True <$ writeTVar tv (Map.delete k m)

run :: Store -> [Text] -> IO (Either Text Reply)
run st ws = case ws of
  ["get", k]    -> exec (Get k)
  ["put", k, v] -> exec (Put k v)
  ["del", k]    -> exec (Delete k)
  []            -> pure (Left "empty command")
  (w : _)       -> pure (Left ("unknown: " <> w))
  where
    exec :: Show r => Command r -> IO (Either Text Reply)
    exec c = Right . Reply <$> atomically (step st c)
```

## 19. Syntax that changed recently or is unstable

| Form | Status |
| --- | --- |
| `GHC2024` default edition | GHC 10.0 (was `GHC2021`); `GHC2024` itself since 9.10 |
| `QualifiedStrings` (`M."text"`) | New in GHC 10.0 (rc1); detail not verified beyond the announcement |
| `static e` free variables must be top-level | GHC 10.0 (proposal #732) |
| `ExplicitLevelImports` (`import splice`, `import quote`) | 9.14.1 |
| `data` namespace specifier in import/export lists; `pattern` specifier deprecated (`-Wpattern-namespace-specifier`) | 9.14 |
| Expression `SPECIALISE` pragmas; the comma-list form deprecated, removal planned for 9.18 | 9.14 |
| Visible `forall` in GADT constructors | 9.14 |
| Type applications in patterns need `TypeAbstractions` (no longer implied by `ScopedTypeVariables` + `TypeApplications`) | 9.14 |
| `OverloadedRecordUpdate` `setField` argument order flipped | 9.14 (still **Experimental**) |
| `OrPatterns`, `MultilineStrings`, `NamedDefaults`, type syntax in expressions (`f (Int -> Bool)`), `_` binders in type declarations | 9.12 |
| `RequiredTypeArguments`; `@`-binders in lambdas and equations (`TypeAbstractions`); linear `let`; `forall` never an identifier | 9.10 (experimental) |
| `ExtendedLiterals`, `TypeAbstractions` | 9.8 (`TypeAbstractions` **Experimental**) |
| `TypeData`; `TypeInType` deprecated | 9.6 |
| `\cases` | 9.4 |
| `OverloadedRecordDot` | 9.2 |
| `LinearTypes`, `LexicalNegation`, `QualifiedDo`, whitespace-sensitive `! ~ @ $ -` (proposal #229) | 9.0 (`LinearTypes` still **Experimental**) |
| Deprecated or removed: `NPlusKPatterns`, `DatatypeContexts`, `Rank2Types` (alias of `RankNTypes`), `NullaryTypeClasses`, `TypeInType`, `*` for `Type` (warned by `-Wstar-is-type`), `OverlappingInstances`/`IncoherentInstances` flags (use per-instance pragmas) | — |

# Part II: Liquid Haskell

Liquid Haskell's syntax lives inside `{-@ … @-}` comments, which GHC ignores; the plugin (`-fplugin=LiquidHaskell`) parses them. Sections follow Part I's list; a section with nothing specific to LH says so.

## LH 1. Lexical structure

```haskell
{-@ incr :: x:Int -> {v:Int | v > x} @-}      -- an annotation: {-@ … @-}, before or after the code
{-@ LIQUID "--ple" @-}                        -- a per-module option
{-@ LIQUID "--reflection" @-}
```

Annotations use Haskell's lexical rules. Type-alias **value** parameters are upper case (`Gt N`), type parameters lower case. Infix logical operators may not contain `.`. Keywords at the start of an annotation (all contextual): `type`, `predicate` (deprecated), `measure`, `class measure`, `instance measure`, `inline`, `reflect`, `opaque-reflect`, `private-reflect`, `assume`, `assume reflect … as`, `data`, `data size`, `data variance`, `autosize`, `stratified`, `qualif`, `include`, `invariant` (unsound, deprecated), `using … as`, `lazy`, `lazyvar`, `ignore`, `fail`, `rewrite`, `rewriteWith`, `relational`, `automatic-instances`, `infixl`/`infixr`/`infix`.

## LH 2. Literals

Logic constants are non-negative integers, `true`, `false`; other literals come from Haskell values reflected or measured into the logic. (real, docs "Formal Grammar")

```
c := 0, 1, 2, ...
```

## LH 3. Bindings and declarations

```haskell
{-@ f :: RefinedType @-}                       -- refined signature for the Haskell binding f (checked)
{-@ assume f :: RefinedType @-}                -- trusted, not checked
{-@ assume Lib.foo :: {v:a | false} -> a @-}   -- spec for a dependency, in a Lib_LHAssumptions module
{-@ ignore foo @-}                             -- skip verifying foo
{-@ fail unsafe @-}                            -- assert that unsafe does NOT verify
```

## LH 4. Functions

```haskell
{-@ incr :: x:{v:Int | v > 0} -> {v:Int | v > x} @-}   -- named argument x used in the result
{-@ plus1 :: x:_ -> {v:_ | v > x} @-}                  -- type hole: Haskell type from the signature
{-@ fMono :: f:(Nat -> Int) -> fUp:(z:Nat -> {f z <= f (z+1)})
          -> x:Nat -> y:{Nat | x < y} -> {f x <= f y} / [y] @-}   -- higher-order, with a termination metric
```

## LH 5. Types

```haskell
{v:Int | v > 0}                     -- refinement type: base type plus predicate over v
{0 == 1}                            -- shorthand for {v:() | 0 == 1}: a proposition (proof type)
Nat                                 -- predefined alias {v:Int | 0 <= v}
{v:Int | _}                         -- refinement hole: predicate inferred
{-@ type Pos = {v:Int | 0 < v} @-}                  -- refinement type alias
{-@ type Gt N = {v:Int | N < v} @-}                 -- value parameter (upper case)
{-@ type GeNum a N = {v:a | N <= v} @-}             -- type and value parameters
{-@ type SortedList a = [a]<{\fld v -> v >= fld}> @-}   -- instantiating an abstract refinement
(x::Int, {v:Int | x <= v})          -- dependent pair
L a / [llen xs]                     -- termination metric suffix on a function type
L a / [m, n]                        -- lexicographic metric
Ix Val t                            -- stratified-type index (ProofCombinators)
```

## LH 6. Data type declarations

```haskell
{-@ data LL a = BXYZ { size  :: {v:Int | v > 0}
                     , elems :: {v:[a] | len v = size} } @-}   -- refined fields; fields become measures

{-@ data Map k a <l :: k -> k -> Bool, r :: k -> k -> Bool>   -- abstract refinement parameters
      = Tip
      | Bin (sz :: Size) (key :: k) (value :: a)
            (left  :: Map <l, r> (k <l key>) a)
            (right :: Map <l, r> (k <r key>) a) @-}

{-@ data L [llen] a = Nil | Cons { x :: a, xs :: L a } @-}     -- default termination metric
{-@ data size (Tree a) tsize @-}                              -- decreasing size for recursive fields
{-@ data variance Foo invariant bivariant covariant contravariant @-}
{-@ autosize L @-}                                            -- generate a size measure
{-@ stratified Val @-}                                        -- allow a non-positive type, indexed by Ix

{-@ measure llen @-}                                          -- lift a Haskell function into the logic
llen :: [a] -> Int
llen []     = 0
llen (_:xs) = 1 + llen xs

{-@ measure isValue :: Expr -> Bool                           -- measure written in the annotation
    isValue (Const i) = true
    isValue (Var x)   = false @-}

{-@ class measure size :: a -> Int @-}                        -- generic measure
{-@ instance measure size :: [a] -> Int
    size ([])   = 0
    size (x:xs) = 1 + (size xs) @-}

{-@ inline max @-}                                            -- non-recursive definition usable in specs
{-@ reflect fib @-}                                           -- recursive definition usable in proofs
{-@ opaque-reflect even @-}                                   -- uninterpreted in the logic
{-@ private-reflect MyMod.privFn @-}
{-@ assume reflect filter as myfilter @-}                     -- trust: filter behaves as myfilter

{-@ class Sized s where                                       -- legacy refined class
      size :: forall a. x:s a -> {v:Int | v = size x} @-}
{-@ instance Compare Int where cmax :: Odd -> Odd -> Odd @-}  -- legacy refined instance
{-@ LIQUID "--typeclass" @-}                                  -- newer mode: laws as refined methods
class MyEq a => MyVEq a where
  {-@ lawRefl :: v:a -> {eq v v == True} @-}
  lawRefl :: a -> ()
```

## LH 7. Patterns

No LH-specific pattern syntax; Haskell patterns are used, and each branch adds its match and guard to the verification context.

## LH 8. Expressions (the refinement logic)

(real, docs "Formal Grammar of Refinement Predicates")

```
e := v | c | (e + e) | (e - e) | (c * e) | (v e1 e2 ... en) | (if p then e else e)
r := == | /= | >= | <= | > | <
p := (e r e) | (v e1 e2 ... en) | (p && p) | (p || p) | (p => p) | (not p) | true | false
```

Multiplication only by a constant; measures, reflected and inlined functions appear as applications (`len xs`, `fib i`); SMT theories add sets (`Set_cup`, `Set_sng`, `Set_mem`, `Set_emp`). `{-@ predicate Lt X Y = X < Y @-}` (deprecated, use `inline`) names a predicate.

## LH 9. Operators

```haskell
{-@ infixl 9 +++ @-}          -- make a measured/reflected operator infix inside specs
{-@ infixr 1 ==> @-}          -- repeat a Haskell type operator's fixity for use in specs
```

Logical operators are the grammar above; relational signatures add `:=>` (below).

## LH 10. Errors

Verification failures are reported as `Liquid Type Mismatch` with the inferred type, the required type and the context (see the [overview](overview.md#liquid-haskell-refinement-types-as-a-plugin)). `{-@ fail f @-}` turns "must fail" into a checked expectation. Totality: `error` has the precondition `false`, so reaching it must be provably impossible.

## LH 11–12. Effects, concurrency, ownership

None beyond Haskell's. `IO` code is checked for refinements of the values it handles; there is no LH syntax for effects or memory.

## LH 13. Modules

Specifications travel with their module and are imported with it. Aliases are imported transitively; a qualified import requires qualified alias names. Specifications for a package without them go in a module `M_LHAssumptions` in another package. `{-@ include <path/to/file.hquals> @-}` imports qualifier files.

## LH 14. Metaprogramming

```haskell
{-# LANGUAGE QuasiQuotes #-}
import LiquidHaskell
[lq| nats :: [{v:Int | 0 <= v}] |]      -- generates the plain Haskell signature too (experimental)
[lq| type Nat = {v:Int | 0 <= v} |]
{-@ qualif Foo(v:Int, a:Int) { v = a + 100 } @-}   -- a qualifier: a template for inferred refinements
```

## LH 15. Specification and proof syntax

```haskell
-- termination
{-@ reverseAcc :: L a -> xs:L a -> L a / [llen xs] @-}
{-@ ack :: m:Int -> n:Int -> Nat / [m, n] @-}
{-@ isEven :: n:Nat -> Bool / [n, 0] @-}      -- mutual recursion: ghost component orders the pair
{-@ isOdd  :: n:Nat -> Bool / [n, 1] @-}
{-@ lazy foo @-}                              -- skip termination (unsound if foo diverges)
{-@ lazyvar help @-}                          -- check a where-binding only where it is used

-- proofs: functions returning () whose refinement is the theorem
{-@ reflect fib @-}
{-@ fibUp :: i:Nat -> {fib i <= fib (i+1)} @-}
fibUp i
  | i == 0    = fib 0 <. fib 1 *** QED                -- Language.Haskell.Liquid.ProofCombinators
  | i == 1    = fib 1 <=. fib 1 + fib 0 <=. fib 2 *** QED
  | otherwise =   fib i
              ==. fib (i-1) + fib (i-2)
              <=. fib i     + fib (i-2) ∵ fibUp (i-1)  -- ∵ cites a lemma for this step
              <=. fib (i+1)
              *** QED
f x = e ? lemma x                             -- '?' adds lemma's postcondition to e's context
trivial                                        -- a step the SMT solver proves alone

-- automation
{-@ LIQUID "--ple" @-}                        -- proof by logical evaluation, whole module
{-@ LIQUID "--ple-local" @-}  {-@ automatic-instances theorem @-}   -- PLE per function
{-@ rewrite assoc @-}   {-@ rewriteWith assoc2 [assoc] @-}           -- oriented equations (experimental)

-- invariants
{-@ using ([a]) as {v:[a] | len v > 0} @-}    -- local invariant, proved at constructors
{-@ invariant {v:[a] | len v >= 0} @-}        -- global invariant: documented as unsound

-- relational specification (experimental): two runs of incr
{-@ relational incr ~ incr :: { x1:Int -> Int
                              ~ x2:Int -> Int
                              | x1 < x2 :=> r1 x1 < r2 x2 } @-}
```

## LH 16–17. Foreign interface and other forms

No LH-specific forms; foreign functions are given `assume` signatures. Inductive predicates are refined GADTs ("very_experimental").

## Sources

All read 2026-12-20.

- Haskell 2010 Report, https://www.haskell.org/onlinereport/haskell2010/: chapter 2 (lexical structure, keywords, literals, layout), 3 (expressions and patterns), 4 (declarations, Table 4.1 fixities), 5 (modules), 8 (FFI), 10 (syntax reference).
- GHC 9.14.2 User's Guide, https://downloads.haskell.org/ghc/latest/docs/users_guide/: `exts/control` (GHC2024 contents), `exts/table` (all 132 extensions), and the extension pages for or-patterns, extended literals, lambda-case, multi-way if, block arguments, negative literals, lexical negation, multiline strings, numeric underscores, binary and hex-float literals, `NumDecimals`, tuple sections, pattern synonyms, view patterns, record wildcards and puns, implicit parameters, qualified do, recursive do, arrows, type abstractions, type data, explicit namespaces, named defaults, unicode syntax, overloaded record dot, linear types, FFI, Template Haskell (§6.13), pragmas (§6.20).
- GHC release notes 9.10.1, 9.12.1, 9.14.1 (new syntax per version); GHC 10.0.1-alpha1 and rc1 announcements (edition default, `QualifiedStrings`, static forms), via this folder's [metaprogramming](metaprogramming.md) and [tooling](tooling.md) pages.
- Liquid Haskell `docs/mkDocs/docs/specifications.md` and `options.md` (`develop` branch, https://github.com/ucsd-progsys/liquidhaskell): every annotation form, the predicate grammar, termination metrics, holes, relational types, lemmas; "Haskell as a Theorem Prover" (2016) for the proof combinators.
- `base` documentation for the fixities of operators beyond Report Table 4.1 (from general knowledge of `base-4.22`; not re-read line by line).
- Not verified: the exact syntax of GHC 10.0's `QualifiedStrings` beyond the announcement's one-line example; Backpack `.hsig` syntax; the fixities of library operators other than the Report's table.
