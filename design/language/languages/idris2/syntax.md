# Idris 2: syntax

This describes Idris 2 **v0.8.0** (31 Oct 2025) plus the unreleased main branch at commit `0f3cee3` (2026-12-19); forms that exist only on main are marked "after v0.8.0".
Checked against the official documentation ([idris2.readthedocs.io](https://idris2.readthedocs.io/en/latest/), tutorial and reference sections, sources at that commit) and, where the docs are silent, the compiler's own lexer and parser ([`src/Parser/Lexer/Source.idr`](https://github.com/idris-lang/Idris2/blob/main/src/Parser/Lexer/Source.idr), [`src/Idris/Parser.idr`](https://github.com/idris-lang/Idris2/blob/main/src/Idris/Parser.idr)); there is no separate formal grammar document.

Blocks and lines are **(real)** when marked so (copied from the docs, the libraries or the compiler source); every unmarked block is a **(sketch)** composed here from documented forms, mostly fragments that would not compile on their own; anything not confirmed in the docs or the parser is marked "(unverified)". Back to [overview](overview.md).

## 1. Lexical structure

### Comments and documentation

```idris
-- line comment (two or more dashes, not followed by '}')
{- block comment {- which nests -} -}

||| Documentation comment, attached to the next declaration or constructor.
||| Markdown; the first paragraph is the summary.
||| @ n the number of things (documents the parameter named n)
add : (n, m : Nat) -> Nat
```

`:doc add` shows it in the REPL; `idris2 --mkdoc` renders a package's docs as HTML.

### Identifiers and naming rules **(real, lexer)**

```
identifier   ::= (letter | '_' | char > U+00A0) (alnum | '_' | '\'' | char > U+00A0)*
namespaced   ::= Upper(.Upper)* '.' identifier          -- Data.Vect.index is ONE token
hole         ::= '?' identifier                          -- ?rhs
record field ::= '.' identifier                          -- .name (postfix projection)
pragma       ::= '%' identifier                          -- %default, %foreign
operator     ::= one or more of  : + - * \ / = . ? | & > < ! @ $ % ^ ~ #
```

```idris
x, x', x_1, café, _tmp           -- ordinary names
Nat, MkPair, Main.Point.x        -- type/constructor names start upper case by convention
(::), (++), (<$>)                -- an operator in parentheses is an ordinary name
```

Rules that matter for reading code:

```idris
foo : Vect n a -> Nat   -- lower-case names that appear unapplied in a type (n, a) are bound
                        -- automatically as implicit arguments at quantity 0 (turn off: %unbound_implicits off)
data Foo = ...          -- type names must not start lower case (they would be read as implicits)
module Foo.Bar          -- module and namespace names must be capitalised; file must be Foo/Bar.idr
foo.bar.baz             -- three tokens: foo, .bar, .baz  (projection chain)
Foo.bar.baz             -- one token: the name baz in namespace Foo.bar ... (capitalised prefix)
f . g                   -- dot WITH spaces is function composition
```

Functions may also start with a capital letter; functions, constructors and types share one namespace.

### Layout

Indentation is significant; a semicolon may be used instead. New top-level declarations start at the same column; bodies of `where`, `let`, `do`, `case`, `mutual`, `failing`, `parameters`, `namespace` and `with` blocks must be indented further than the line that opens them, and every statement in a block starts in the same column.

```idris
greet : IO ()                                -- (real, tutorial)
greet = do putStr "What is your name? "
           name <- getLine                   -- same column as putStr
           putStrLn ("Hello " ++ name)

even : Nat -> Bool; even Z = True; even (S k) = not (even k)   -- (sketch) ';' as separator
```

Definitions must appear before use, except inside `mutual` blocks or after a forward declaration (§3).

### Keywords **(real, `keywords` in the lexer at `0f3cee3`)**

```
data       module     where      let        in         do         record
auto       default    implicit   failing    mutual     namespace  parameters
with       proof      impossible case       of         if         then
else       forall     rewrite    typebind   autobind   using      interface
implementation        open       import     public     export     private
infixl     infixr     infix      prefix     total      partial    covering
```

`implicit` and `open` are reserved but we found no construct in the current parser that uses them (unverified whether they are leftovers).

Contextual words (ordinary identifiers except in one position):

```
Type                         the type of types (an expression atom)
constructor                  inside record / interface bodies
as                           in  import M as N
Lazy  Inf  Delay  Force      laziness primitives, recognised by the parser
on  off                      arguments of switch pragmas
noHints uniqueSearch search external noNewtype   data/record options in [ ... ]
__LOC__ __FILE__ __LINE__ __COL__                magic location constants (since v0.7.0)
%lam %pi %imppi %let                             reserved for internal syntax
```

Reserved symbols that cannot be user operators:

```
%  \  :  =  :=  $=  |  |||  <-  ->  =>  ?  !  &  **  ..  ~  @
,  ;  _  `   and the brackets ( ) [ ] { } [| |] [< `( `{ `[ @{ .(
```

## 2. Literals

```idris
-- integers: decimal, hex, octal, binary, with '_' separators (since v0.4.0)
42        0xFF       0XFF       0o755      0b1010
10_000_000           0b1111_0101_0000      0xDEAD_BEEF
-7                   -- prefix '-' on a literal is folded into the literal; otherwise it is `negate`

-- integer literals are overloaded: elaborated as  fromInteger 42  (any Num, or any function named
-- by %integerLit), so the same literal is a Nat, Int, Bits8, Integer, Double, Fin n ...
the Bits8 255
the (Fin 3) 2                 -- checked: the (Fin 3) 5 is a compile error

-- floating point: digits '.' digits, optional exponent; overloaded through fromDouble
3.14      1.0e-3     6.02e23        -- no hex floats; '1.' and '.5' are not literals

-- characters
'a'   '\n'  '\t'  '\\'  '\''  '\x41'  '\o101'  '\65'  '\NUL'  '\ESC'  '\DEL'

-- strings (escapes as for chars, plus \" and \& as an empty separator)
"hello, world\n"
"name: \{user.name}, age \{show age}"          -- interpolation (since v0.5.0), via Interpolation
#"C:\path\with "quotes" and \{not interpolated}"#   -- raw string: escape becomes \#
#"\#{x} is interpolated here"#
##"use \##n for a newline"##
"""
    multi-line: the closing quotes' indentation is stripped from every line
      this line keeps 2 spaces
    """                                        -- since v0.4.0; opening """ must end the line

-- booleans and unit are ordinary prelude data
True   False   ()

-- lists, snoc-lists, tuples, dependent pairs
[]   [1, 2, 3]                    -- any type with constructors Nil and (::): List, Vect, Stream ...
[<]  [< 1, 2, 3]                  -- any type with Lin and (:<): SnocList (since v0.4.0)
(1, "a", 'c')                     -- nested pairs: (1, ("a", 'c'))
(2 ** [3, 4])                     -- dependent pair: value and something whose type mentions it
(_ ** [3, 4])                     -- first component inferred

-- ranges and streams (Range interface: Nat, Int, Integer, Char ...)
[1 .. 10]     [1, 3 .. 11]     [1 ..]           -- the last is an infinite Stream

-- records are built with their constructor; there is no record literal syntax
MkPoint 4.2 6.6
```

Other literal-like forms: `%World`/`%MkWorld` (the world token type and value, internal), quoted syntax `` `(e) ``, `` `[decls] ``, `` `{name} `` (§14). There are no map/set literals, regex, byte-string, duration or symbol/atom literals; those are library functions (`Data.SortedMap.fromList`, `Data.Buffer`). Literals for user types are obtained by naming any function in a pragma:

```idris
%integerLit fromInteger         -- (real, reference "Pragmas"): the defaults
%stringLit  fromString
%charLit    fromChar
%doubleLit  fromDouble
%TTImpLit   fromTTImp           -- reflection literals (§14)
%declsLit   fromDecls
%nameLit    fromName
```

## 3. Bindings and declarations

All bindings are immutable. Mutation goes through `IORef`, `IOArray` and `Buffer` in `IO` (§12).

```idris
-- top level: a type declaration ("claim") is required, then clauses
x : Int
x = 94

even, odd : Nat -> Bool                       -- (real) several names, one type

-- local functions in where (indented further; they see the outer names)
reverse : List a -> List a                    -- (real, tutorial)
reverse xs = revAcc [] xs where
  revAcc : List a -> List a -> List a
  revAcc acc [] = acc
  revAcc acc (x :: xs) = revAcc (x :: acc) xs

-- where blocks can also hold data, records, interfaces, implementations, namespaces
foo : Int -> Int
foo x = case isLT of { Yes => x*2; No => x*4 }
  where
    data MyLT = Yes | No
    isLT : MyLT
    isLT = if x < 20 then Yes else No

-- let ... in, with optional type and destructuring
mirror : List a -> List a
mirror xs = let xs' : List a = reverse xs in xs ++ xs'

showPerson p = let MkPerson name age = p in name ++ " is " ++ show age

Diag v = let ty : Type := v = v in ty         -- ':=' instead of '=' avoids ambiguity with equality types

foldMap f = let fo : m -> a -> m              -- (real) a local function inside let
                fo ac el = ac <+> f el
                initial := neutral            -- ':=' separates a value binding from fo's clauses
             in foldl fo initial

-- let with pattern alternatives (refutable pattern, then the fallback branches)
let True # s = login s password
      | False # s => do putStrLn "Wrong password"; disconnect s

-- quantities on let
let 1 h = acquire in ...                      -- h must be used exactly once
let 0 prf = lemma n in ...                    -- prf usable only in types/erased positions

-- erased (compile-time only) top-level definitions
0 Has : List (a -> Type) -> a -> Type         -- (real, Control.App)

-- forward declarations and mutual recursion
data V : Type                                  -- (real, tutorial)
T : V -> Type
data V : Type where
  N  : V
  Pi : (a : V) -> (b : T a -> V) -> V
T N = Nat
T (Pi a b) = (x : T a) -> T (b x)

mutual
  isEven : Nat -> Bool
  isEven Z = True
  isEven (S k) = isOdd k
  isOdd : Nat -> Bool
  isOdd Z = False
  isOdd (S k) = isEven k
```

Shadowing: an inner binder hides an outer one; in a `where` block a name re-bound by a pattern (`xs` above) hides the outer one. Names bound in the signature (`(xs : List a)`, implicits) are in scope in the body and in `where` blocks.

## 4. Functions

```idris
-- definition by pattern-matching clauses
plus : Nat -> Nat -> Nat
plus Z     y = y
plus (S k) y = S (plus k y)

-- named explicit arguments (names are documentation and allow dependency)
index : (i : Fin n) -> (xs : Vect n a) -> a

-- implicit arguments: { } in the type, inferred at call sites
index : {0 a : Type} -> {0 n : Nat} -> Fin n -> Vect n a -> a
index : forall a, n . Fin n -> Vect n a -> a     -- forall binds implicits at quantity 0
index {a=Int} {n=2} FZ [2, 3]                    -- passing implicits by name
vlen : {n : Nat} -> Vect n a -> Nat              -- an implicit kept at run time (quantity ω)
vlen {n} _ = n                                   -- bring an implicit into scope on the left
f {n = S k} xs = ...                             -- match on an implicit
f {x, y, _} = ...                                -- puns, '_' = "and any other implicits" (unverified for clauses)

-- auto implicits: filled by proof search; interface constraints are sugar for them
head : (xs : List a) -> {auto p : NonEmpty xs} -> a
sort : Ord a => List a -> List a
sortAndShow : (Ord a, Show a) => List a -> String
getAB : (t : B a) => (a, a)                       -- a named constraint (usable as t in the body)
sort @{myord} xs                                  -- pass an auto argument/implementation explicitly
head xs {p = ?proof}                              -- or by name

-- default implicits
fibonacci : {default 0 lag : Nat} -> {default 1 lead : Nat} -> (n : Nat) -> Nat

-- quantities on parameters: 0 erased, 1 linear, none = unrestricted
append  : {0 n, m : Nat} -> Vect n a -> Vect m a -> Vect (n + m) a
consume : (1 x : Handle) -> IO ()

-- lambdas
\x => x * 2
\x, y, z => x + y + z
\x : Int => x * 2
\(x, y) => x + y                                  -- pattern-matching lambda
\case                                             -- lambda-case: a case block on the argument
  Nothing => 0
  Just x  => x
\ Refl impossible                                 -- impossible lambda (since v0.8.0)
\ {x} => ...                                      -- implicit lambda (after v0.8.0)
\ 1 x => x                                        -- quantity on a lambda binder

-- partial application, sections, operators as functions
map (* 2) xs          map (2 *) xs          (+) 1 2          (`div` 2)
(.x)                                              -- projection section: \r => r.x
(.topLeft.y)                                      -- chained projection section
(, 1)   (1 ,)                                     -- tuple sections (parsed; unverified in docs)
f $ g $ h x                                       -- $ : right-assoc application, precedence 0
x |> f |> g                                       -- forward pipe (infixl 0);  f <| x  (infixr 0)
f . g                                             -- composition
the Int 3                                         -- type ascription is the function `the`

-- recursion: ordinary; mutual via `mutual` or forward declarations; no special loop syntax
-- totality modifiers on a definition
total    f : Nat -> Nat
covering g : Nat -> Nat                           -- the default
partial  fromMaybe : Maybe a -> a

-- other function options (pragmas before the claim)
%inline   %noinline   %tcinline   %hint   %defaulthint   %globalhint
%macro    %unsafe     %deprecate  %spec a  %extern  %foreign "..."  %export "..."
```

## 5. Types

```idris
-- annotations: name : Type
n : Nat

-- the type of types
Type                                         -- Type : Type (no universe levels today)

-- primitive types
Int  Integer  Int8 Int16 Int32 Int64  Bits8 Bits16 Bits32 Bits64  Double  Char  String
Ptr t   AnyPtr   GCPtr t   GCAnyPtr   %World

-- prelude data types used as "built-ins"
Bool   Nat   ()   Void   List a   Maybe a   Either e a   SnocList a   Stream a   IO a

-- function types (Π-types); arrows associate to the right
Nat -> Nat
(x : Nat) -> Vect x Int                      -- dependent function: result mentions the argument
(n, m : Nat) -> Nat                          -- several binders of one type
{n : Nat} -> ...      {auto p : P} -> ...    {default v x : T} -> ...
(0 x : T) -> ...      (1 x : T) -> ...       {0 n : Nat} -> ...
Show a => a -> String                        -- constraint arrow (an auto implicit)
forall a . a -> a

-- tuples, dependent pairs (Σ-types), unit, empty
(Int, String, Char)
(n : Nat ** Vect n Int)                      -- DPair Nat (\n => Vect n Int)
(n ** Vect n Int)                            -- type of n inferred
(a : Type ** b : a -> Type ** ...)           -- nested
()       Void

-- equality types
x = y                                        -- Equal x y, constructor Refl
x === y                                      -- homogeneous equality (both sides same type)
x ~=~ y                                      -- heterogeneous equality

-- laziness and codata
Lazy a     Inf a                             -- Delay/Force inserted automatically

-- optional, sums, collections: ordinary library types
Maybe a      Either e a      List a      Vect n a      SortedMap k v

-- aliases are just functions returning Type (public export them to make them transparent)
Point : Type
Point = (Int, Int)

-- type-level functions and type case
isSingleton : Bool -> Type
Unwrap : Type -> Type                        -- may pattern-match on types (type case)
Unwrap (List a) = a
Unwrap t = t

-- generics: parameters are just arguments of type Type (or anything else)
id : a -> a                                  -- a bound implicitly
map : Functor f => (a -> b) -> f a -> f b    -- f : Type -> Type (higher kinds are ordinary types)

-- linear function notation (library Data.Linear.Notation)
a -@ b                                       -- = (1 _ : a) -> b
!* a                                         -- "unrestricted" modality

-- holes and inferred terms in types
?hole     _     ?                            -- named hole, placeholder to infer, unnamed inference
```

There are no union or intersection types, no structural records, no row types, no literal types as a separate feature (use singletons or checked `fromInteger`/`fromString`), no subtyping, no newtype keyword (a single-constructor `data` with one field is compiled without a box unless `[noNewtype]`) and no kinds distinct from types. Generics are bounded by interface constraints (`Ord a =>`) or by any proposition (`{auto 0 p : LTE n 4}`).

## 6. Data type declarations

### `data`: ADTs, GADT-style families, inductive families

```idris
-- Haskell-style
data Nat = Z | S Nat                         -- (real, tutorial)
data List a = Nil | (::) a (List a)
data Ty = ||| Unit
          UNIT
        | ||| Functions
          ARR Ty Ty                          -- doc comments on constructors

-- GADT style: the type constructor's type, then each constructor's type
data Vect : Nat -> Type -> Type where        -- indexed by Nat, parameterised by Type
   Nil  : Vect Z a
   (::) : a -> Vect k a -> Vect (S k) a

-- constructor fields with quantities and implicits
data Lin : Type -> Type where
     MkLin : (1 _ : a) -> Lin a              -- field used linearly when the value is
data Subset : (type : Type) -> (pred : type -> Type) -> Type where
  Element : (value : type) -> (0 prf : pred value) -> Subset type pred   -- erased field

data Parity : Nat -> Type where
   Even : {n : _} -> Parity (n + n)          -- '_' : type inferred
   Odd  : {n : _} -> Parity (S (n + n))

-- codata: Inf marks possibly-infinite fields
data Stream : Type -> Type where
  (::) : (e : a) -> Inf (Stream a) -> Stream a

-- empty type, forward declaration, options, visibility and totality
data Void : Type where
data Even : Nat -> Type                      -- forward declaration, defined later
data Elem : a -> List a -> Type where
  [search x]                                 -- options: noHints, uniqueSearch, search x, external, noNewtype
  Here  : Elem x (x :: xs)
  There : Elem x xs -> Elem x (y :: xs)
public export total
data T = ...                                 -- visibility and totality before 'data'
```

### `record`

```idris
record Person where                          -- (real, tutorial)
    constructor MkPerson                     -- optional; if omitted the compiler generates a machine
                                             -- name (__mkPerson) you cannot write, so name it
    firstName, middleName, lastName : String
    age : Int

record SizedClass (size : Nat) where         -- parameters
    constructor SizedClassInfo
    students  : Vect size Person
    className : String

record DPair a (p : a -> Type) where         -- dependent fields
  constructor MkDPair
  fst : a
  snd : p fst

record Wrap (phantom : Type) (a : Type) where
  [search a]                                 -- data options on records (since v0.6.0)
  constructor MkWrap
  {auto 0 ok : Valid a}                      -- implicit / auto / default fields in braces
  1 handle : Handle                          -- quantity on a field
  unWrap : a

record B                                     -- forward-declared record (since v0.6.0)

-- generated: constructor, projections p.field / (.field) / field p, update syntax (§8)
%prefix_record_projections off               -- only dotted projections for following records
```

### Interfaces (type classes) and implementations

```idris
interface Show a where                       -- (real, tutorial "Interfaces")
    show : a -> String

interface Eq a where
    (==) : a -> a -> Bool
    (/=) : a -> a -> Bool
    x /= y = not (x == y)                    -- default definitions
    x == y = not (x /= y)

interface Eq a => Ord a where                -- superclass constraint
    compare : a -> a -> Ordering

interface Functor (0 f : Type -> Type) where -- typed parameter with quantity
    map : (m : a -> b) -> f a -> f b

interface Monad m => MonadState s (0 m : Type -> Type) | m where   -- determining parameter (like a fundep)
  get : m s
  put : s -> m ()

interface Storable (0 a : Type) (size : Nat) | a where   -- size kept at run time

interface A t => B t where
  constructor MkB                            -- explicit dictionary constructor
  getB : t

-- implementations (the `implementation` keyword is optional)
Show Nat where
    show Z = "Z"
    show (S k) = "s" ++ show k

Show a => Show (Vect n a) where              -- constrained implementation
    show xs = ...

[myord] Ord Nat where                        -- named implementation (may overlap others)
   compare Z (S n) = GT
   ...
[PlusNatMonoid] Monoid Nat using PlusNatSemi where   -- choose a named parent
  neutral = 0

implementation IsOdd Nat                     -- forward-declared implementation (since v0.6.0)

-- explicit use
sort @{myord} xs
natAB = getAB { t = MkB (S Z) }              -- pass an inline dictionary by name
```

Interfaces are records and implementations are values registered as hints; there are no orphan or overlap rules beyond "unnamed implementations may not overlap".

### Deriving

There is no `deriving` clause. Derivation is an elaborator script (§14):

```idris
%language ElabReflection                     -- (real, libs/base/Deriving/Show.idr)
treeShow : Show a => Show (Tree a)
treeShow = %runElab derive
```

### Modules as types

Not available: modules are namespaces, not first-class values. Records of functions and `parameters` blocks (§13) play that role.

## 7. Patterns

```idris
f 0          = ...          -- literal (Integer, Char, String, Double literals)
f 'a'        = ...
f "GET"      = ...
f x          = ...          -- variable (lower-case name)
f _          = ...          -- wildcard
f Z          = ...          -- nullary constructor (capitalised, or any name in scope as a constructor)
f (S k)      = ...          -- constructor with arguments
f (x :: xs)  = ...          -- infix constructor
f []         = ...          -- list syntax: Nil
f [x, y]     = ...          -- x :: y :: Nil
f [< xs, x]  = ...          -- snoc-list syntax (unverified as a pattern; documented for expressions)
f (x, y)     = ...          -- tuple (nested pairs)
f (n ** v)   = ...          -- dependent pair
f (MkPerson n _ _ age) = ...-- record: by constructor (no record-field pattern syntax)
f all@(x :: _) = ...        -- as-pattern
f {n} xs     = ...          -- bind an implicit
f {n = S k} xs = ...        -- match an implicit
f @{impl} x  = ...          -- bind an auto-implicit argument
f .(g x) y   = ...          -- dot pattern: a term forced by other patterns, not matched
f Refl       = ...          -- matching on an equality proof unifies its two sides

-- impossible clauses: checked to be uninhabited by unification
index : Fin n -> Vect n a -> a
index FZ     (x :: xs) = x
index (FS k) (x :: xs) = index k xs
index _      []        impossible            -- optional; coverage infers it

-- with: match on an intermediate value; '|' adds a column of patterns
natToBin : Nat -> List Bool                  -- (real, tutorial "Views")
natToBin Z = Nil
natToBin k with (parity k)
   natToBin (j + j)     | Even = False :: natToBin j      -- the left side is refined by the match
   natToBin (S (j + j)) | Odd  = True  :: natToBin j

filter p (x :: xs) with (p x)                -- '_' repeats the parent clause (since v0.5.0)
  _ | True  = x :: filter p xs
  _ | False = filter p xs

f x with (g x) | (h x)                       -- several with-problems at once
  f x | a | b = ...
f x with (g x) proof eq                      -- also bind eq : g x = result
  f x | r = ...
f x with 0 (g x) proof 0 eq                  -- quantities on the with value and proof (since v0.8.0)
f x with %syntactic (g x)                    -- abstract syntactically (faster, less general)

-- patterns in let, lambda, do and case, with fallback alternatives
let (a, b) = pair in ...
\(a, b) => ...
do Just x <- action
     | Nothing => pure ()
case e of
  Just x  => ...
  Nothing => ...
```

There are no or-patterns, guards (use `if`, `with` or `case`), range patterns, type-test patterns or view-pattern syntax (views are data types used with `with`). Matching on a type is allowed when the type is passed at quantity ω (`showType (List a) = ...`). Matching on an erased (quantity 0) argument is rejected unless another argument forces its value.

## 8. Expressions and control flow

```idris
-- application: juxtaposition, binds tighter than any operator
f x y          f (g x)          f $ g x

-- if/then/else (else is mandatory; the condition is a Bool)
if x == 8 * 8 + 30 then "Yes!" else "No!"

-- case
case list_lookup i xs of
  Nothing => def
  Just x  => x
case x of { 0 => "zero"; _ => "other" }     -- explicit braces and ';' (unverified for case blocks)

-- loops: none; use recursion, map/foldl/traverse, for_/traverse_ in a monad
for_ [1..10] $ \i => printLn i

-- comprehensions (any Monad with Alternative)
[ (x, y, z) | z <- [1..n], y <- [1..z], x <- [1..y], x*x + y*y == z*z ]

-- do-notation (desugars syntactically to >>= and >>, chosen by type)
do x <- action              -- bind
   x : Int <- action        -- bind with a type ascription (since v0.8.0)
   1 h <- open              -- bind with a quantity
   Just y <- maybeAction    -- pattern bind with alternatives
     | Nothing => pure ()
   let z = x + y            -- let (no 'in' inside do)
   rewrite prf              -- rewrite the goal for the rest of the block
   sideEffect               -- sequencing (>>)
   pure (x + z)

Prelude.do ...              -- qualified do: use Prelude's >>= and >>
M.do ...                    -- any namespace providing (>>=) / (>>)
let (>>=) = bindL           -- or rebind locally
    (>>)  = seqL in do ...

-- !-notation: lift a sub-computation to the nearest enclosing do / function body
m_add x y = pure (!x + !y)

-- idiom brackets:  [| f a b |]  =  pure f <*> a <*> b
eval (Add x y) = [| eval x + eval y |]
M.[| f a b |]               -- namespaced idiom brackets

-- record access and update
fred.firstName              firstName fred           (.firstName) fred
rect.topLeft.x
{ firstName := "Jim" } fred                          -- set
{ firstName := "Jim", age $= (+ 1) } fred            -- set and modify
{ topLeft.x := 3 } rect                              -- nested path
{ fst := S (fst xs), snd := (val :: snd xs) } xs     -- dependent fields updated together
addStudent p = { students $= (p ::) }                -- an update without a record is a function

-- name disambiguation
with BTree.insert (insert x empty)
with [BTree.insert, BTree.empty] (insert x empty)
with MyModule.(>>=) do ...
the (List Nat) []                                    -- by type

-- early return / break / continue: none (expression-oriented; use Either, Maybe, App exceptions)
-- ternary: none besides if/then/else
-- blocks: let ... in, where, do
```

## 9. Operators

### Built-in syntax (not overridable)

```
f x            application, tightest
x.field        postfix projection, tighter than application
!e             bang (lift), prefix, part of simple expressions
\x => e        lambda, extends as far right as possible
->  =>         function and constraint arrows, right-associative, lowest in types
=              equality type (in expressions: Equal); also definition
**             dependent pair separator
..             range
<-             bind (do, comprehensions, autobind operators)
|              alternatives, with-columns, comprehension separator
@              as-pattern;  @{ }  explicit auto argument
:  :=  $=      type annotation; let/field assignment; field modification
```

### Prelude and base fixities **(real, `Prelude/Ops.idr`, `Builtin.idr`, `Basics.idr`)**

Higher binds tighter. `infixl` left-, `infixr` right-, `infix` non-associative (brackets required).

| Prec | Assoc | Operators |
| --- | --- | --- |
| 9 | infixr | `.` `.:` (composition) |
| 9 | infixl | `*` `/` `` `div` `` `` `mod` `` |
| 8 | infixl | `+` `-` `<+>` (semigroup) `` `shiftL` `` `` `shiftR` `` (Data.Bits) |
| 7 | infixr | `::` `++` `:::` (List1) |
| 7 | infixl | `:<` `<><` (snoc-list "fish") `.&.` (bits) |
| 6 | infix | `==` `/=` `<` `<=` `>` `>=` `===` `~=~` |
| 6 | infixr | `<>>` (snoc-list "chips") |
| 6 | infixl | `` `xor` `` (bits) |
| 5 | infixr | `&&` `#` (linear pair / `Res`) |
| 5 | infixl | `.\|.` (bits) |
| 4 | infixr | `\|\|` `<$>` `$>` `<$` |
| 3 | infixl | `<*>` `*>` `<*` |
| 2 | infixr | `<\|>` |
| 1 | infixl | `>>=` `=<<` `>>` `>=>` `<=<` `<&>` |
| 1 | infixr | `~>` (Data.Morphisms) |
| 0 | infix | `<=>` (iff) |
| 0 | infixr | `$` `<\|` `-@` (Data.Linear) |
| 0 | infixl | `\|>` `` `on` `` `~~` `~=` `<~` (preorder reasoning) |
| prefix | 10 | `@@` (Syntax.WithProof) |
| prefix | 5 | `!*` (Data.Linear) |
| prefix | 1 | `\|~` (preorder reasoning) |

Unary minus is special-cased: `-e` becomes `negate e`, and `-5` on a signed integer literal becomes the negative literal.

### User-defined operators

```idris
infixl 8 +                                    -- fixity: infixl | infixr | infix | prefix, then precedence
infixr 7 ::, ++                               -- several operators at once
export infixl 7 <@>                           -- fixities have visibility (unlabelled = exported, warns since v0.8.0)
private infixr 5 +                            -- private fixity for this file only
infixl 9 `div`                                -- backticked names get fixities too
%hide A.infixl.(-)                            -- hide a conflicting imported fixity (since v0.7.0)

(<@>) : a -> a -> a                           -- define: parenthesised name
x <@> y = ...                                 -- or infix on the left-hand side
(+) n 3                                       -- use prefix
x `elem` xs                                   -- any name infix with backticks
Foo.Bar.(+)                                   -- qualified operator

typebind infixr 0 =@                          -- binder operators (since v0.8.0)
0 (=@) : (x : Type) -> (x -> Type) -> Type
(=@) x f = (1 v : x) -> f v
linearSingleton : (x : Nat) =@ Singleton x    -- (name : type) op body  ==>  type op (\name : type => body)

autobind infixr 0 =>>
(=>>) : Value -> (Value -> Value) -> Value
sig = (fstTy <- VStar) =>> (val <- fstTy) =>> VSigma fstTy val   -- (x <- e) op body ==> e op (\x => body)
```

There are no mixfix operators and no syntax extensions (Idris 1's `syntax` rules are gone).

## 10. Errors

There is no `throw`/`try` in the language and `IO` cannot throw. Errors are values, plus a library exception system.

```idris
-- Maybe / Either, with do-notation and pattern-bind alternatives
openFile : (f : String) -> (m : Mode) -> IO (Either FileError File)
readNumbers = do Just x <- readNumber
                   | Nothing => pure Nothing
                 Just y <- readNumber
                   | Nothing => pure Nothing
                 pure (Just (x, y))

-- monad transformers (base): EitherT, MaybeT, StateT ...;  Control.Monad.Error.Interface (MonadError)
-- Control.App: typed exception lists
throw  : HasErr err es => err -> App es a
catch  : HasErr err es => App es a -> (err -> App es a) -> App es a
handle : App (err :: e) a -> (onok : a -> App e b) -> (onerr : err -> App e b) -> App e b

-- crashing
idris_crash : String -> a                     -- %unsafe, partial: abort the program
partial fromMaybe : Maybe a -> a              -- a missing case is a run-time crash

-- assertions: no assert statement; use types, or So / Dec at run time
safeDiv : (x, y : Nat) -> {auto 0 ok : So (y /= 0)} -> Nat

-- cleanup: no defer/finally; bracket functions
withFile : HasIO io => String -> Mode -> (FileError -> io a) -> (File -> io (Either a b)) -> io (Either a b)
```

There is no `?`-style propagation operator; `do` with `Either`/`Maybe` and pattern binds play that role.

## 11. Effects, async and concurrency

No effect declarations, handlers, `async`/`await`, generators or cancellation syntax. Effects are types and libraries; the only syntax involved is `do`, `!`, idiom brackets and quantities.

```idris
main : IO ()                                  -- the program entry point
main = putStrLn "Hello world"

PrimIO a = (1 x : %World) -> IORes a          -- (real, prelude) IO is a linear world-passing function
primIO : HasIO io => (fn : (1 x : %World) -> IORes a) -> io a
liftIO : HasIO io => IO a -> io a             -- library code is polymorphic in HasIO io

-- Control.App capabilities as interfaces over an error list
hello : Console es => App es ()
storeProg : Has [Console, StoreI] e => App e ()
main = run hello

-- linear indexed monad (libs/linear)
runATM : L ()
runATM = do m <- initATM
            ok # m <- checkPIN m 1234          -- '#' pairs a value with a linear resource
            ...

-- threads, mutexes, channels (System.Concurrency; Chez and Racket backends)
t  <- fork (putStrLn "child")                 -- fork : (1 prog : IO ()) -> IO ThreadID
ch <- makeChannel
channelPut ch 42
v  <- channelGet ch
threadWait t

-- futures (contrib System.Future, Scheme only)
let f = fork (expensive x)                    -- Future a
await f

-- laziness as an "effect" in types
ifThenElse : Bool -> Lazy a -> Lazy a -> a    -- Delay/Force inserted automatically
Delay e    Force e                            -- explicit forms
%auto_lazy off                                -- stop automatic insertion
```

Resource scopes are library bracket functions (`withFile`, `newDoor`-style continuations); `onCollect : Ptr t -> (Ptr t -> IO ()) -> IO (GCPtr t)` attaches a GC finaliser.

## 12. Ownership and memory syntax

Idris 2 has no move/borrow/reference markers, lifetimes, allocation syntax or `unsafe` blocks. The memory-related surface is quantities and a few primitive types.

```idris
(0 x : a) -> b             -- erased: absent at run time
(1 x : a) -> b             -- linear: used exactly once
a -@ b                     -- library alias for (1 _ : a) -> b
{0 n : Nat}  {1 h : H}     -- on implicits
let 1 x = e                -- on let
1 x <- action              -- on do binds
MkLin : (1 _ : a) -> Lin a -- on constructor fields
1 handle : Handle          -- on record fields (sketch, from the field grammar)
0 f : Nat -> Type          -- on whole definitions: usable only in erased positions
parameters {0 m : Type -> Type}            -- on parameter blocks
interface Functor (0 f : Type -> Type)     -- on interface parameters

-- mutable cells (all in IO; any number of aliases)
r <- newIORef 0;   modifyIORef r (+1);   readIORef r
arr <- newArray 10;  writeArray arr 0 x  -- Data.IOArray
-- linear arrays (contrib Data.Linear.Array): in-place by API design
newArray : (size : Int) -> (1 _ : (1 _ : arr t) -> a) -> a

-- raw memory and escape hatches
Ptr t   AnyPtr   Buffer   Struct "point" [("x", Int), ("y", Int)]   -- System.FFI
believe_me : a -> b                         -- %unsafe
assert_linear : (1 f : a -> b) -> (1 val : a) -> b
unsafePerformIO : IO a -> a
```

Quantities are not mutable-reference permissions: `1` means "this function uses it once", not "nobody else holds it". Memory management is chosen by the backend (GC on Chez/JS, reference counting on RefC).

## 13. Modules and visibility

```idris
||| Optional module doc
module Data.Tree                             -- file must be Data/Tree.idr under the source dir
                                             -- no module line = module Main
import Data.Vect                             -- imports come before any declaration
import public Data.List                      -- re-export what this module imports
import Data.List as L                        -- access as L.x as well
import public Books.Hardback as Books        -- merge several modules into one namespace

-- visibility (default: private)
private  helper : Int -> Int                 -- not exported
export   insert : Ord a => a -> Tree a -> Tree a   -- type exported, definition hidden
public export
data Tree a = Leaf | Node (Tree a) a (Tree a)      -- type and constructors exported
public export
Point : Type                                 -- definition exported: reduces in importers' types
Point = (Int, Int)
-- for interfaces: export = name only; public export = name, methods, defaults
-- a definition may not refer to anything less visible than itself

-- explicit namespaces (also inside where blocks)
namespace X
  export
  test : Int -> Int
  test x = x * 2
namespace Y
  export
  test : String -> String
  test x = x ++ x                            -- Foo.X.test and Foo.Y.test, resolved by type

-- parameter blocks: add arguments to every declaration inside
parameters {0 m : Type -> Type} {auto mon : Monad m} (x : Nat)
  step : Nat -> m Nat
  step y = pure (x + y)
-- outside the block: step : {0 m : _} -> Monad m => Nat -> Nat -> m Nat

-- using blocks: declare implicit names (and constraints) once for several declarations
using (Show a)                               -- (sketch from the parser's `using (n : T, ...)` form; unverified)
  ...

-- hiding and unhiding names from imports
%hide Prelude.Nat
%unhide Prelude.Nat
```

Packages are described in `.ipkg` files (not Idris syntax):

```
package test                                  -- (real, docs "Packages")
version = 0.0.1
modules = Foo, Bar
depends = contrib >= 0.3.0 && < 0.4
sourcedir = "src"
main = Main
executable = test
```

## 14. Metaprogramming syntax

```idris
%language ElabReflection                     -- enable elaborator reflection (the only %language extension)

-- quotation (produce TTImp / Decl / Name values) and splicing
`(x + 1)                                     -- expression quote : TTImp
`[ foo : Int -> Int
   foo x = x + 1 ]                           -- declaration quote : List Decl
`{ Prelude.(+) }                             -- name quote : Name
add x y = `(~(x) + ~(y))                     -- ~e splices a TTImp into a quote

-- running elaboration scripts (Elab monad)
%runElab declareThings                       -- at top level: usually to declare definitions
mkMult = %runElab logDecls `(4)              -- in an expression: produce a term

%macro                                       -- calls run at compile time at each use site
fromTTImp : TTImp -> Elab NatExpr
%TTImpLit fromTTImp                          -- then `(1 + 2 + x) elaborates into a NatExpr

-- compile-time code replacement and specialisation
%transform "plus" plus j k = integerToNat (natToInteger j + natToInteger k)
%spec a
identity : List a -> List a
%inline    %noinline    %tcinline

-- builtins and representation hints
%builtin Natural MyNat                       -- compile a Nat-like type as Integer
%builtin NaturalToInteger natToInteger      -- (the three builtin kinds are the parser's whole list)
%builtin IntegerToNatural integerToNat

-- global switches
%default total | covering | partial
%auto_implicit_depth 50      %search_timeout 1000     %totality_depth 5
%ambiguity_depth 3           %nf_metavar_threshold 25 %unbound_implicits off
%prefix_record_projections off                         %auto_lazy off
%logging "elab" 5            %logging off
%name Vect xs, ys, zs                        -- names editors use for variables of a type
%allow_overloads name        %start e        %pair Pair fst snd     %rewrite Equal rewriteFn
%deprecate                                   -- before a definition
%cg chez extraRuntime=mycode.ss              -- codegen directive

-- expression-level
%search                                      -- "find a value of the expected type by proof search"
%World    %MkWorld                           -- the world token type and value
__LOC__   __FILE__   __LINE__   __COL__      -- source position strings (since v0.7.0)
```

There are no macros in the Lisp/Rust sense, no attributes/decorators besides pragmas, no user syntax extensions and no runtime reflection syntax. A type passed at quantity ω can be matched on at run time:

```idris
showType : Type -> String                    -- (real, "Multiplicities")
showType Int = "Int"
showType (List a) = "List of " ++ showType a
showType _ = "something else"
```

## 15. Specification and proof syntax

Propositions are types, proofs are total programs; there are no `requires`/`ensures` clauses, no tactics and no ghost blocks (erased code at quantity `0` plays that role).

```idris
-- totality requirements
total
plus_commutes : (n : Nat) -> (m : Nat) -> n + m = m + n
%default total

-- equality proofs
plusReducesL : (n : Nat) -> plus Z n = n
plusReducesL n = Refl                         -- holds by computation

plus_commutes_Z : (m : Nat) -> m = plus m Z
plus_commutes_Z Z = Refl
plus_commutes_Z (S k) = let rec = plus_commutes_Z k in
                        rewrite sym rec in Refl          -- rewrite prf in e

cong S prf      sym prf      trans p q      replace {p = disjointTy} prf ()

-- negation and impossibility
disjoint : (n : Nat) -> Z = S n -> Void
Uninhabited (Z = S n) where uninhabited Refl impossible
absurd : Uninhabited t => t -> a
Not p = p -> Void

-- decisions with evidence
decEq : DecEq a => (x, y : a) -> Dec (x = y)
case decEq x y of
  Yes prf => ...
  No contra => ...

-- refinements
Subset Nat (\n => LTE n 10)                   -- value + erased proof
(n : Nat ** LTE n 10)                         -- value + kept proof
head : (xs : List a) -> {auto 0 ok : NonEmpty xs} -> a

-- holes: unfinished proofs or programs (the file still checks)
plus_commutes (S k) m = ?inductive_step

-- escape hatches
assert_total (f x)      assert_smaller x y      believe_me prf

-- equational reasoning (Syntax.PreorderReasoning)
proof : a + 0 = a
proof = Calc $
  |~ a + 0
  ~~ a     ...( plusZeroRightNeutral a )

-- tests as syntax: code that must NOT type check
failing "When unifying"                       -- (real, reference "Failing blocks")
  noteq : 'a' === 'b'
  noteq = Refl
failing """
  multi-line expected error
  """                                         -- multi-line messages need """ (since v0.8.0)
  ...
```

## 16. Foreign interface

```idris
-- one Idris type, a list of backend specifiers; the first understood one is used
%foreign "C:add,libsmall"                     -- (real, docs "FFI Overview")
add : Int -> Int -> Int                       -- pure foreign function

%foreign "C:addWithMessage,libsmall"
prim__addWithMessage : String -> Int -> Int -> PrimIO Int     -- side effects: return PrimIO

addWithMessage : HasIO io => String -> Int -> Int -> io Int
addWithMessage s x y = primIO $ prim__addWithMessage s x y

libsmall : String -> String                   -- specifiers are ordinary String expressions
libsmall fn = "C:" ++ fn ++ ",libsmall"
%foreign (libsmall "add")
add : Int -> Int -> Int

%foreign "scheme,chez:foreign-alloc"          -- several backends on one declaration
         "scheme,racket:malloc"
         "C:malloc,libc"
allocMem : (bytes : Int) -> PrimIO AnyPtr

-- JavaScript: javascript: (both), node:, browser:; then lambda:, support:, stringIterator:
%foreign "javascript:lambda:(callback, delay)=>setTimeout(callback, delay)"
prim__setTimeout : (PrimIO ()) -> Int32 -> PrimIO ()
%foreign "browser:lambda: () => document.body"
prim__body : () -> PrimIO AnyPtr

-- add an implementation from another module (since v0.8.0)
%foreign_impl Prelude.IO.prim__fork "javascript:lambda:(proc) => { throw new Error() }"

-- export to the host (JavaScript backend only)
%export "javascript:addNat"
addNat : Nat -> Nat -> Nat

-- C structs and GC-managed pointers (System.FFI)
Point : Type
Point = Struct "point" [("x", Int), ("y", Int)]
getField pt "x"      setField pt "x" (the Int 40)
onCollect : Ptr t -> (Ptr t -> IO ()) -> IO (GCPtr t)

-- primitives the compiler implements
%extern prim__newIORef : forall a . a -> (1 x : %World) -> IORes (Mut a)
```

Allowed foreign types: `Int`, `Int8`–`Int64`, `Bits8`–`Bits64`, `Char`, `Double`, `String`, `Ptr t`, `AnyPtr`, `GCPtr`, `Buffer`, `Struct`, function types (callbacks), `()` and `PrimIO t` results. `%nomangle` is deprecated in favour of `%export`.

## 17. Language-specific forms

### Holes and interactive editing

```idris
main = putStrLn ?greeting                     -- named hole: a typed placeholder
f x = ?f_rhs                                  -- :t f_rhs shows the context with quantities
```

The editing commands are REPL/IDE commands, not syntax: `:t`, `:cs` (case split), `:ac` (add clause), `:am` (add missing), `:ps` (proof search), `:mw` (make with), `:ml` (make lemma), `:gd` (generate definition), `:r` (refine), `:total`, `:doc`, `:exec`.

### Dependent pairs, views and `Res`

```idris
filter : (a -> Bool) -> Vect n a -> (p ** Vect p a)       -- (real, tutorial)
filter p Nil = (_ ** [])
filter p (x :: xs) = case filter p xs of
                       (_ ** xs') => if p x then (_ ** x :: xs') else (_ ** xs')

data Res : (a : Type) -> (a -> Type) -> Type where       -- (real, Builtin)
  (#) : (val : a) -> (1 r : t val) -> Res a t
```

### Literate files

```
> main : IO ()                -- .lidr: Bird style, code lines start with '>'
> main = putStrLn "hi"
```

`.md`/`.markdown`/`.dj` use fenced `idris` blocks (and `<!-- idris ... -->` for hidden code); `.org` uses `#+begin_src idris`; Typst is supported since v0.8.0.

### REPL directives inside source

```idris
%logging "elab" 5 expr                        -- log one expression's elaboration
```

## 18. A complete file

**(sketch)**: a typed key-value store protocol with a state-indexed linear handle, an interface with a named implementation, a record, `with`-style matching, a proof, a `failing` test and an FFI stub. Not compiled.

```idris
||| A tiny session-checked store.
module Store

import Data.Vect
import Data.String

%default total

public export
data StoreState = LoggedOut | LoggedIn

export
data Store : StoreState -> Type where
     MkStore : (secret : String) -> Store st

public export
record Account where
  constructor MkAccount
  user  : String
  roles : Vect n String            -- n is an implicit field

%foreign "C:time,libc"
prim__time : Int -> PrimIO Int

export
now : HasIO io => io Int
now = primIO (prim__time 0)

export
connect : (1 k : (1 s : Store LoggedOut) -> IO ()) -> IO ()
connect k = k (MkStore "s3cr3t")

export
login : (1 s : Store LoggedOut) -> (pwd : String) ->
        Res Bool (\ok => Store (if ok then LoggedIn else LoggedOut))
login (MkStore sec) pwd = if pwd == sec then True # MkStore sec else False # MkStore sec

export
readSecret : (1 s : Store LoggedIn) -> Res String (const (Store LoggedIn))
readSecret (MkStore sec) = sec # MkStore sec

export
logout : (1 s : Store LoggedIn) -> Store LoggedOut
logout (MkStore sec) = MkStore sec

export
disconnect : (1 s : Store LoggedOut) -> IO ()
disconnect (MkStore _) = pure ()

session : String -> IO ()
session pwd = connect $ \s =>
  let ok # s = login s pwd in
  case ok of
    True  => let secret # s = readSecret s
                 s = logout s in
             do putStrLn "secret has \{show (length secret)} chars"
                disconnect s
    False => do putStrLn "wrong password"
                disconnect s

[byUser] Eq Account where
  a == b = a.user == b.user

lengthOK : (xs : Vect n a) -> length xs = n
lengthOK [] = Refl
lengthOK (x :: xs) = cong S (lengthOK xs)

failing "There are 0 uses of linear name"
  leak : IO ()
  leak = connect $ \s => putStrLn "forgot to disconnect"

covering
main : IO ()
main = do t <- now
          putStrLn "started at \{show t}"
          session !getLine
```

## 19. Syntax that changed recently or is unstable

| Form | Status |
| --- | --- |
| `\ {x} => e` (implicit lambda) | New after v0.8.0 (CHANGELOG_NEXT) |
| `%language Borrowing` | Removed after v0.8.0 (was accepted, never implemented); now an error |
| `typebind` / `autobind` operator modifiers | New in v0.8.0 |
| Fixity without `export`/`private` | Warns since v0.8.0; will become private by default |
| `parameters (a : t1, b : t2)` (comma form) | Deprecated in v0.8.0; use `parameters (a : t1) (b : t2)` / `{0 t : Type}` |
| Do-bind type ascription `x : T <- e` | New in v0.8.0 |
| Quantity on `with` value and `proof` | New in v0.8.0 |
| `failing` with a multi-line message | Must use `"""` since v0.8.0 |
| `%foreign_impl` | New in v0.8.0 |
| `\ pat impossible` (non-case lambda) | New in v0.8.0 |
| `__LOC__`, `__FILE__`, `__LINE__`, `__COL__` | New in v0.7.0 |
| `%unsafe`, private fixities, `%hide` for fixities | New in v0.7.0 |
| `fromTTImp`/`fromName`/`fromDecls` literals; `%macro` without `ElabReflection` | v0.7.0 |
| `record { f = v } r` update syntax | Deprecated in v0.6.0 (warning); use `{ f := v } r` |
| `{ a->b := v }` arrow paths in updates | Accepted for Idris 1 compatibility; dotted paths preferred |
| `%nomangle` | Deprecated in v0.6.0; use `%export` |
| Forward-declared records and implementations; data options on records | New in v0.6.0 |
| Raw strings `#"..."#`, interpolation `\{e}`, `_` ellipsis in `with`, `` `{n} `` name quotes | New in v0.5.0 |
| Multiline `"""` strings, snoc-list `[< ]`, `_` digit separators, new `parameters` syntax | New in v0.4.0 |
| Trailing lambda (`f \x => e` without `$` or parentheses) | Deprecated: "Use a $ or parens" |
| Idris 1 `syntax` rules, `dsl` blocks, `%provide` type providers, tactic proofs, `Type n` universes | Not in Idris 2 |
| Cumulative universes (`Type 1`, `Type 2`) | Documented as "NOT YET IN IDRIS 2" |

Future changes: Brady's **Yaffle** (a new core and elaborator, separate repository) may replace the current core; its surface syntax is not public, so nothing here is known to change because of it.

## Sources

- Idris 2 documentation at commit `0f3cee3`, same text as https://idris2.readthedocs.io/en/latest/: `tutorial/typesfuns`, `tutorial/interfaces`, `tutorial/modules`, `tutorial/miscellany`, `tutorial/views`, `tutorial/theorems`, `tutorial/multiplicities`, `tutorial/interactive`, `reference/operators`, `reference/strings`, `reference/records`, `reference/pragmas`, `reference/overloadedlit`, `reference/failing`, `reference/documenting`, `reference/literate`, `reference/builtins`, `reference/packages`, `ffi/ffi`, `app/*`.
- Compiler source at `0f3cee3` (https://github.com/idris-lang/Idris2): `src/Parser/Lexer/Source.idr` (keywords, reserved symbols, literal and string lexers), `src/Parser/Lexer/Common.idr` (comments, identifiers), `src/Libraries/Text/Lexer.idr` (numeric and char lexers), `src/Parser/Support/Escaping.idr` (escapes), `src/Idris/Parser.idr` (every expression, pattern and declaration form, pragmas, data options), `src/Idris/Desugar.idr` (unary minus).
- Libraries at `0f3cee3`: `libs/prelude/Prelude/Ops.idr`, `libs/prelude/Builtin.idr`, `libs/prelude/Prelude/Basics.idr`, `libs/prelude/Prelude/Types.idr`, `libs/base` fixity declarations, `libs/linear/Data/Linear/Notation.idr`, `libs/base/Deriving/Show.idr`.
- `CHANGELOG.md` (v0.4.0–v0.8.0 language and syntax sections) and `CHANGELOG_NEXT.md` (unreleased).
- GitHub releases page, https://github.com/idris-lang/Idris2/releases (v0.8.0 is the latest release, checked 2026-12-20).
- The other pages in this folder for semantics: [type-system](type-system.md), [metaprogramming](metaprogramming.md), [effects](effects.md), [runtime](runtime.md), [verification](verification.md).
