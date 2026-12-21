# Unison: syntax

This describes Unison as of UCM 2.0.2 (released 2026-11-22) with `@unison/base` 8.3.1; the parser on trunk (2026-12-20) has the same reserved words and term parser as the 2.0.2 tag.
Checked against the [language reference](https://www.unison-lang.org/docs/language-reference/), the language guide pages it links, and the parser sources on GitHub: [`ReservedWords.hs`](https://github.com/unisonweb/unison/blob/trunk/unison-syntax/src/Unison/Syntax/ReservedWords.hs), [`Lexer/Unison.hs`](https://github.com/unisonweb/unison/blob/trunk/unison-syntax/src/Unison/Syntax/Lexer/Unison.hs), [`TermParser.hs`](https://github.com/unisonweb/unison/blob/trunk/parser-typechecker/src/Unison/Syntax/TermParser.hs), [`TypeParser.hs`](https://github.com/unisonweb/unison/blob/trunk/parser-typechecker/src/Unison/Syntax/TypeParser.hs), [`DeclParser.hs`](https://github.com/unisonweb/unison/blob/trunk/parser-typechecker/src/Unison/Syntax/DeclParser.hs), [`FileParser.hs`](https://github.com/unisonweb/unison/blob/trunk/parser-typechecker/src/Unison/Syntax/FileParser.hs), [`Precedence.hs`](https://github.com/unisonweb/unison/blob/trunk/parser-typechecker/src/Unison/Syntax/Precedence.hs) and [`Parser/Doc.hs`](https://github.com/unisonweb/unison/blob/trunk/unison-syntax/src/Unison/Syntax/Parser/Doc.hs).

Labels: **(real)** is copied or lightly abridged from the cited doc or source; **(sketch)** is composed from documented forms and was not compiled. Anything not confirmed in a source is marked *(unverified)*. Back to [overview](overview.md); the type system behind the syntax is on [type-system](type-system.md).

Unison source is not stored as text. You write it in a **scratch file** (any `*.u` file in the directory UCM is watching), UCM parses and typechecks it on save, and `update` stores the definitions as hashed syntax trees. When UCM shows code back (`view`, `edit`), it pretty-prints it from the tree, so formatting, comments and `use` clauses you wrote are not preserved. Section 17 covers the UCM side.

---

## 1. Lexical structure

### Comments

```unison
-- a line comment. The reference: a line with a comment holds nothing else but whitespace
{- a block comment
   {- they nest -}
-}
--- a "fold": everything below this line in the scratch file is ignored
```

**(real, language-reference/comments)** Comments are dropped when a definition is added to the codebase. Persistent documentation is a `Doc` value written with `{{ … }}` (section 2 and section 17).

### Identifiers

```unison
foo   _bar4   qux'   set!   🐼name        -- regular identifiers
+   *   <>   >>=   |>   <|   ==>?          -- operators
List.map   Nat.+   lib.base.data.List     -- namespace-qualified
.base.List                                 -- absolutely qualified (legacy, from the root of the codebase)
List.map#ko93h54ens                        -- hash-qualified: picks one of several definitions with that name
```

**(real, language-reference/identifiers)**
- A regular identifier starts with a Unicode letter, an emoji (U+1F400–U+1FAFF) or `_`, then letters, digits, emoji, `_`, `!` or `'`.
- An operator consists entirely of `!$%^&*-=+<>~\/|:`.
- A qualified name is segments separated by `.`. A name resolves if it is a unique **suffix** of a fully qualified name in scope (`List.map` finds `lib.base.data.List.map`). If a free variable still does not resolve, **type-directed name resolution** picks the one definition with that unqualified name whose type fits.
- Type variables are regular identifiers starting with a lowercase letter.

### Layout

Unison is indentation-sensitive. Opening keywords start a **block** whose left edge is the column of its first statement; each statement starts exactly on that edge, a continuation line is indented further, and the first token to the left of the edge closes the block.

```unison
-- (real, language-reference/blocks-and-statements) valid
let
  x = 1
  y = 2
  x + y

let x = 1
    y = 2
    x + y

-- invalid: second statement not on the block's edge
let x = 1
  y = 2
  x + y
```

Block-opening tokens in the lexer: `=`, `->` (inside `match … with` and `cases`), `let`, `do`, `if`/`then`/`else`, `match`/`with`, `handle`/`with`, `cases`, `where`, `structural`/`unique`/`type`/`ability`, `@rewrite`, `==>`, and the brackets `(`, `[`, `{`. A `then` closes the `if` block, `else` the `then` block, `with` the `handle`/`match` block.

`;` is lexed as a statement separator and the layout algorithm inserts virtual ones; source code almost never writes it *(explicit use unverified)*.

A multi-line pipeline continues by indenting past the start of the expression:

```unison
-- (real, fundamentals/values-and-functions/function-application-operators)
aName = List.range 0 10
          |> map (pow 2)
          |> sum

-- 🚫 does not compile: |> is left of the block started after `=`
nope = List.range 0 10
  |> map (pow 2)
```

### Reserved words

The complete set, from `ReservedWords.hs` (identical in 2.0.2 and trunk):

```text
keywords:        @rewrite  alias  cases  do  else  false  forall  handle  if  let  match
                 namespace  termLink  then  true  typeLink  use  where  with  ∀
type modifiers:  structural  unique
declarations:    type  ability
reserved ops:    =  ->  :  &&  ||  |  !  '  ==>
delimiters:      (  )  [  ]  {  }  ,  ?  ;
also lexed as reserved:  .  (the dot in `forall a. …`)   @  (field access, as-patterns)
                 `  (code in docs)   {{ }}  (doc literals)
```

Quasi-keywords (ordinary identifiers that are keywords only in one position):

```text
otherwise                    -- in a pattern guard:   | otherwise -> …
term  case  signature        -- inside an @rewrite block
test  run                    -- before > on a watch line:  test> …   run> …
```

`alias` is reserved, but no current grammar rule uses it *(unverified that it has any meaning)*.

---

## 2. Literals

```unison
-- (sketch, every form from language-reference/literals and the lexer)
0   42   18446744073709551615         -- Nat: 64-bit unsigned
1_000_000                             -- underscores separate digits (lexer: digitsWithUnderscores)
0xff   0o17   0b1010                  -- hex, octal, binary Nat
+4   -4   +0   -0x10                  -- Int: 64-bit signed; the sign is REQUIRED (4 is a Nat)
1.5   -4.567   +0.25                  -- Float: IEEE double; a digit is required before the dot
6.02e23   1.0E-9   2e10               -- exponent forms (lexer); 2e10 lexes as a Float
true   false                          -- Boolean
?a   ?🔥   ?\t   ?\s                    -- Char: ? followed by one character or an escape
"Hello, world!"                       -- Text
"tab\there \"quoted\""                -- Text with escapes
0xsdeadbeef   0xs                     -- Bytes: an even number of hex digits after 0xs
()                                    -- Unit, the empty tuple
(1, "hello")   (1, 2.0, ?c)           -- tuples
[]   ["x"]   [1, 2, 3]                -- List literal (type [Nat] = List Nat)
{ x: 1, y: "a" }   { }                -- anonymous record (2.0), empty record
x y -> x + y + 1                      -- lambda (section 4)
#ko93h54ens                           -- hash literal: a reference to a stored definition
termLink List.map                     -- a Link.Term value
typeLink Optional                     -- a Link.Type value
{{ A *doc* literal with a {List.map} link }}   -- a Doc value (section 17)
```

Escape sequences in `Text` and `Char` (real, language-reference/escape-sequences): `\0 \a \b \f \n \r \t \v \s` (space) `\\ \' \"`.

Multi-line text uses triple quotes. The first newline is skipped and common leading indentation is stripped; more quotes at the opening fence let the body contain `"""`:

```unison
-- (real, language-reference/literals)
multi =
  """
    This is a
    multiline text
  """
-- (sketch, from the lexer's quotedRaw rule: n extra quotes need n+3 to close)
nested = """"  contains """ inside  """"
```

There is no string interpolation, no regex literal, no map/set literal (`Map.fromList [(1, "a")]`, `Set.fromList [...]` are library calls), no range literal (`List.range 0 10`, `Nat.range 0 10` are functions), no duration or symbol literal.

---

## 3. Bindings and declarations

Every binding is immutable. A top-level binding is a **term declaration**: an optional signature line, then the definition.

```unison
-- (real, language-reference/term-declarations)
timesTwo : Nat -> Nat
timesTwo x = x * 2

answer = 42                      -- no signature: the type is inferred
```

Top-level values must be pure. An effectful top-level value is written as a delayed computation (section 4):

```unison
msg = printLine "hello"          -- ✗ type error: top level must be pure
msg = do printLine "hello"       -- ✓ msg : '{IO, Exception} ()
```

Local bindings are statements in a block. They can have their own signatures, are not hashed, and are visible only below and inside the block.

```unison
-- (real, language-reference/blocks-and-statements)
use Nat +
x = 4
y = x + 2
f a = a + y
f 10                             -- ⧨ 16

-- (sketch) local signature, local function, shadowing
area r =
  pi : Float
  pi = 3.14159
  sq z = z Float.* z
  r = r Float.+ 0.0              -- a later binding may shadow an earlier name
  pi Float.* sq r
```

Destructuring binds work for tuples, single-constructor data and records. Function parameters cannot be patterns; use `cases` instead.

```unison
-- (real, language-reference/destructuring-binds; records from fundamentals/data-types/record-types)
(first, second) = (1, 2)
(Box a) = boxA
{ x: xv } = { x: 1, y: 2 }       -- binds any subset of fields
-- addTwo (one, two) = …         ✗ not allowed; write  addTwo = cases (one, two) -> …
-- one +: tail = list            ✗ list patterns only in match/cases
```

There are no mutable variables. Mutable cells are values: `Ref {IO} a` from `IO.ref`, or `Ref {Scope s} a` from `Scope.ref` (section 12).

---

## 4. Functions

```unison
-- (sketch) definition forms
square : Nat -> Nat
square x = x * x                       -- parameters are names separated by spaces

add3 : Nat -> Nat -> Nat -> Nat
add3 a b c = a + b + c                 -- every function is curried, arity 1

describe : Optional Nat -> Text
describe = cases                       -- pattern-matching function (section 7)
  None   -> "none"
  Some n -> Nat.toText n

compare2 = cases                       -- cases with two scrutinees takes two arguments
  0, 0 -> "both zero"
  _, _ -> "not both"
```

Lambdas, closures and partial application:

```unison
-- (real, fundamentals/values-and-functions/_lambda-syntax)
List.map (elem -> elem + 1) a
List.foldLeft (acc a -> a Nat.+ acc) 0 [1, 2, 3, 4]       -- two parameters
List.map (_ -> 10) a                                      -- ignored parameter
List.map (cases (a, b) -> a Nat.+ b) [(1, 2), (3, 4)]     -- destructuring lambda
List.map
  (i -> let                                               -- multi-line body
    x = i + 1
    x + 1) [1, 2, 3]

-- (sketch)
inc = Nat.+ 1        -- ✗ there are no operator sections
inc = (Nat.+) 1      -- ✓ partial application of an operator in prefix position
```

Operators are functions. Define them prefix or infix; call them either way.

```unison
-- (real, language-reference/operator-definitions)
(**) x y = Float.pow x y
x ** y = pow x y
(MyNamespace.**) x y = Float.pow x y
x MyNamespace.** y = pow x y

2.0 ** 3.0     (**) 2.0 3.0           -- both calls are valid
```

Pipelines and composition are ordinary operators from base (real, function-application-operators page):

```unison
|>  : a -> (a ->{𝕖} b) ->{𝕖} b                     -- x |> f
<|  : (a ->{𝕖} b) -> a ->{𝕖} b                     -- f <| x
<<  : (b ->{𝕖} c) -> (a ->{𝕖} b) -> a ->{𝕖} c      -- f << g  ("f after g")
>>  : (a ->{𝕖} b) -> (b ->{𝕖} c) -> a ->{𝕖} c      -- g >> f

Nat.range 0 10 |> List.map (x -> x Nat.* 100) |> List.foldLeft (Nat.+) 0   -- ⧨ 4500
```

### Delayed computations: `'`, `do`, `!`, `()`

A delayed computation (a "thunk") is a function from `()`. `'T` is the type `() -> T`.

```unison
-- (real, at-a-glance) three ways to write the same thunk
main : '{IO, Exception} ()
main = do printLine "hello world"
main _ = printLine "hello world"
main = '(printLine "hello world")

-- forcing: x() or !x
greet = do
  name = console.readLine()            -- force by applying to ()
  printLine ("Hello " ++ name)
greet = do
  name = !console.readLine             -- older prefix form
  printLine ("Hello " ++ name)
```

Precedence (real, delayed-computations/syntactic-precedence): `'` and `!` bind tighter than application (`'f x` is `(_ -> f) x`; `!x + y` is `x () + y`) but looser than block keywords (`do x` and `'let x` are `_ -> let x`). `do do x` is `_ _ -> x`; `!!x` is `x () ()`; `!'x` and `'!x` are `x`. `f()` with no space is a force at the highest precedence: `forkAt pool() blah` is `forkAt (pool ()) blah` (TermParser comment).

### Recursion

```unison
-- (real, fundamentals/control-flow/looping) a local tail-recursive loop
tailRecursive.myTotal list =
  use Nat +
  loop : [Nat] -> Nat -> Nat
  loop innerList currentTotal = match innerList with
    []           -> currentTotal
    head +: tail -> loop tail (head + currentTotal)
  loop list 0
```

Any definition may refer to itself; mutually recursive top-level definitions are hashed as one cycle. Tail calls, including mutual ones, do not grow the stack. Signatures are not required on recursive functions. There are no named, optional, default, variadic or implicit parameters (implicits exist only in the unmerged PR #6238, section 19).

---

## 5. Types

```unison
-- (sketch) annotation forms
x : Nat                                  -- signature
(f : P -> Q) y                           -- inline annotation e : T needs parentheses here

Nat  Int  Float  Boolean  Text  Char  Bytes  ()       -- built-in types
[Nat]  List Nat                          -- the same type
(Nat, Text)   (Nat, Text, Boolean)       -- tuples; (A, B) is Tuple A (Tuple B ())
Optional Nat   Either Text Nat           -- type application, left-associative
Nat -> Nat -> Nat                        -- function, right-associative
Nat ->{IO, Exception} ()                 -- function with an ability row
Nat ->{} Nat                             -- explicitly pure
(a ->{e} b) -> [a] ->{e} [b]             -- ability variable e
'{IO} Text                               -- thunk: () ->{IO} Text
'Text                                    -- the parser reads this as '{} Text (TypeParser comment)
{Store Nat} Nat                          -- a computation type: a value that needs Store Nat
Request {Abort} a   Request (Store v) a  -- what a handler receives
forall a b. (a -> b) -> [a] -> [b]       -- explicit quantifier; ∀ is the same
{ x: Nat, y: Text }                      -- record type (2.0)
{ name: Text | r }                       -- record type with a row variable
#5isltsdct9fhcrvu ##Nat                  -- types by hash: Optional Nat
```

Free lowercase type variables are implicitly universally quantified. Type variables from a signature scope over the body (real, language-reference/scoped-type-variables):

```unison
ex1 : x -> y -> x
ex1 a b =
  temp : x                 -- the same x as in the signature
  temp = a
  a

ex2 : x -> y -> x
ex2 a b =
  id : ∀ x . x -> x        -- forall re-binds x, shadowing the outer one
  id v = v
  temp = id 42
  id a
```

Higher-rank types are allowed in arguments and fields (`Scope.run : (∀ s. '{g, Scope s} r) ->{g} r`; `unique type Functor f = Functor (forall a b. (a -> b) -> f a -> f b)`).

Kinds exist (`Type`, `k1 -> k2`, and abilities) but have no syntax. There are no type aliases *(unverified: no alias form found in the parser)*, no newtype keyword (use a one-constructor `unique type`), no union or intersection types, no literal or singleton types, no optional type sugar (`Optional a` is a library type), no type-level operators or computation. Constraints and bounds do not exist because there are no typeclasses.

---

## 6. Data type declarations

### Algebraic data types

```unison
-- (real, at-a-glance and language-reference/user-defined-data-types)
type LivingThings = Animal | Plant | Fungi | Protists | Monera

structural type Tree a
  = Empty
  | Node a (Tree a) (Tree a)

type UserId = Email Text | Phone Nat
```

The general form (real, from the reference):

```text
<unique|structural<[<regular-identifier>]?>?> type TypeConstructor p1 p2 … pn
  = DataConstructor_1
  | DataConstructor_2
  ..
  | DataConstructor_n
```

- `unique` (the default when no modifier is written) mixes a generated GUID into the type's hash, so two same-shaped types stay distinct.
- `structural` makes the type its shape: `structural type Maybe x = Nothing | Just x` *is* `Optional`.
- `unique[someguid] type Blah = …` pins the GUID (DeclParser comment), so re-adding the declaration elsewhere gives the same hash.
- Constructors become terms and patterns under the type's namespace: `Tree.Node : a -> Tree a -> Tree a -> Tree a`.

### GADTs (since 1.5)

```unison
-- (real, fundamentals/data-types/gadts)
type Expr a where
  NatLit : Nat -> Expr Nat
  BoolLit : Boolean -> Expr Boolean
  Add : Expr Nat -> Expr Nat -> Expr Nat
  If : Expr Boolean -> Expr a -> Expr a -> Expr a

type Equ a b where
  Refl : Equ a a
```

`structural`/`unique` apply to `where` declarations too. A match that relies on index refinement needs a signature (`eval : Expr a -> a`).

### Records

```unison
-- (real, fundamentals/data-types/record-types) 2.0 anonymous records as a constructor payload
type Person = Person {age: Nat, name: Text}
Person {age: 30, name: "Alice"}

-- (real, old-record-types) deprecated declaration-based form; generates
-- Volunteer.age, Volunteer.age.set, Volunteer.age.modify, …
unique type Volunteer
  = { preferredName : Text,
    age : Nat }
```

### Abilities

```unison
-- (real, language-reference/ability-declaration)
structural ability Store a where
  get : {Store a} a
  put : a ->{Store a} ()

-- (real, fundamentals/abilities/writing-abilities) no modifier = unique
ability KVStore a b where
  get : a ->{KVStore a b} Optional b
  put : a -> b ->{KVStore a b} ()

-- (real, ability-declaration) indexed ability, since 1.5
unique ability Eff a where
  emitNat : Nat ->{Eff Nat} ()
  emitBool : Boolean ->{Eff Boolean} ()
```

General form: `unique|structural ability A p_1 … p_n where` followed by `Request_i : Type_i` lines. Inside the declaration the ability itself may be left off an operation's row (`get : v` in the reference's own `Store v` example).

### What is absent

No classes, interfaces, traits, type classes, instances, objects, modules-as-types or `deriving`. Equality, ordering, hashing and serialization are universal builtins (`Universal.==`, `Universal.ordering`, `murmurHash`, `Value.serialize`) rather than derived per type ([metaprogramming](metaprogramming.md#2-derived-behavior-universal-builtins-instead-of-deriving)). Records of functions stand in for interfaces.

---

## 7. Patterns

```unison
-- (sketch, each form from language-reference/match-expressions-and-pattern-matching)
match e with
  _                    -> …     -- blank
  4                    -> …     -- literal: Boolean, Nat, Int, Float, Char, Text
  ?a                   -> …     -- Char literal
  "GET"                -> …     -- Text literal
  x                    -> …     -- variable
  x@(Some _)           -> …     -- as-pattern  v@p
  Some x               -> …     -- constructor; arity must match exactly
  Optional.None        -> …     -- qualified or hash-qualified constructor
  (a, _, c)            -> …     -- tuple; (p) is just p; () matches unit
  [a, b]               -> …     -- list of exactly two
  []                   -> …     -- empty list
  h +: t               -> …     -- head and tail
  init :+ last         -> …     -- init and last
  first +: mid :+ last -> …     -- both ends
  [a, b] ++ rest       -> …     -- concatenation; one side needs a known length
  start ++ [y, z]      -> …
  { x: 0 }             -> …     -- record (2.0): any subset of fields, literals allowed
  Person {age: age}    -> …     -- record payload inside a constructor
  n | n > 10           -> …     -- guard
  n                             -- several guards on one pattern
    | n == 0    -> …
    | otherwise -> …            -- `otherwise` is the catch-all guard
```

```unison
-- (real, list-patterns)
lastTwo : [a] -> Optional (a, a)
lastTwo = cases
  start ++ [a, a2] -> Some (a, a2)
  _                -> None

-- (real, guard-patterns) evaluates to 6
match 1 + 2 with
  x
    | x == 4     -> 0
    | x + 1 == 4 -> 6
  _              -> 42
```

Ability (request) patterns appear only in handlers (section 11):

```unison
{ r }                      -- the computation finished with value r (required case)
{ Store.get -> k }         -- an operation with no arguments; k is the continuation
{ KVStore.put k v -> resume }
{ Abort.abort -> _ }       -- ignore the continuation
```

No or-patterns, range patterns, type-test patterns, view patterns or nested-list `+:` chains (`a +: b +: rest` does not work; use `[a, b] ++ rest`). A non-exhaustive match: the reference says it fails at run time "in this version"; the GADT guide documents an exhaustiveness checker used with index refinement *(how far coverage checking reaches is unverified)*.

---

## 8. Expressions and control flow

```unison
-- if: else is required; each branch is a block
if n < 2 then n else n + sumUpTo (n - 1)
if
    true
  then
    "codeblock here"
  else
    "another codeblock"
if a then x else if b then y else z      -- else-if is just a nested if (sketch)

-- match
match List.at 3 xs with
  Optional.None -> 0
  Some x        -> x

-- cases = lambda + match
foo = cases
  0 -> "zero"
  _ -> "not zero"

-- let: a block anywhere an expression is expected
f (let
  x = 1
  x + 1)

-- blocks: statements, then the result expression
total =
  use Nat +
  a = 1
  b = 2
  a + b

-- && and || are syntax, short-circuiting
ok = a && (b || c)

-- type annotation on an expression
(42 : Nat)
```

**(real/sketch mix from the reference pages above.)** Block keywords bind tighter than application (`f if b then p else q` is `f (if b then p else q)`), and blocks consume eagerly (`if b then p else q + r` is `if b then p else (q + r)`).

Not in the language: `while`, `for`, `loop`, `break`, `continue`, `return`, comprehensions, ternaries, `do`-notation for monads. Iteration is recursion or library folds (`List.foldLeft`, `List.map`, `Stream`, `Each`); early exit is an ability (`Abort`, `Throw`, `Exception`); `do` means "delay", not monadic sequencing, because effects already sequence in direct style.

---

## 9. Operators

Precedence is fixed by the operator's unqualified name (`Nat.+` has the precedence of `+`). Higher binds tighter. **(real, `Precedence.hs` and syntactic-precedence page.)**

| Level | Operators |
| --- | --- |
| prefix | `'`  `!`  (and `f()` force) |
| application | `f x y` (left-associative) |
| 6 | `^`  `^^`  `**` |
| 5 | `*`  `/`  `%` |
| 4 | `+`  `-` |
| 3 | `<`  `>`  `>=`  `<=` |
| 2 | `==`  `===`  `!=`  `!==` |
| 1 | `&&`  `&` |
| 0 | `\|\|`  `\|` |
| none | every other operator (`\|>`, `<\|`, `++`, `+:`, `:+`, `>>`, `<<`, `<\|>` …) |

All infix operators are **left-associative**. An operator with no precedence "has lower precedence than any operator to its left and higher precedence than any operator to its right", so `1 + 2 * 3 $ 4 + 5` parses as `((1 + (2 * 3)) $ 4) + 5`. Below infix: control constructs (`if`, `match`, `handle`), then statements, then annotations. `&&` and `||` are reserved syntax with short-circuit semantics, not functions. The pretty-printer reinserts the minimal parentheses for the current rules, so a precedence change re-displays old code correctly.

Commonly used operators and where they live:

```unison
Nat.+  Nat.-  Nat.*  Nat./  Nat.%     -- Nat.- clamps at 0:  0 - n == 0
Int.+  Float./  Nat.pow                -- per-type arithmetic, resolved by suffix + type
==  !=  <  >  <=  >=                    -- per-type comparisons (Nat.==, Text.==, …)
===  !==                                -- Universal.== / universal inequality (any type)
++                                      -- Text.++ and List.++
+:  :+                                  -- List cons / snoc ("the colon is on the side of the collection")
|>  <|  >>  <<                          -- pipelines and composition
r@field   r@field.set v   r@{f: @f + 1} -- record access and update (2.0, section 17)
```

User-defined operators: any name made of operator characters (section 4). There are no fixity declarations.

---

## 10. Errors

Errors are abilities or data types. Nothing is thrown outside the type system except `bug` and run-time faults.

```unison
-- (real, at-a-glance) Exception, the ability IO programs use
nonZero : Nat ->{Exception} Nat
nonZero = cases
  n
    | n Nat.== 0  -> Exception.raise (Generic.failure "Zero was found" n)
    | otherwise   -> n

catch do nonZero 0
-- ⧨ Either.Left (Failure (typeLink Generic) "Zero was found" (Any 0))

-- (sketch, signatures from base 8.3.1)
Abort.abort : {Abort} a                                   -- stop, no payload
toOptional! : '{g, Abort} a ->{g} Optional a
Throw.throw : e ->{Throw e} a                             -- stop with a typed payload
Throw.toEither : '{g, Throw e} a ->{g} Either e a
bug "unreachable"                                         -- aborts; only IO.catchAll sees it

-- data-type errors
safeDiv : Nat -> Nat -> Optional Nat
parse   : Text -> Either Text Config
```

Cleanup (real, base 8.3.1): `Exception.finally : '{g, Exception} () -> '{g, Exception} a ->{g, Exception} a` and `bracket provision final run`. Structured scopes with finalizers: `Threads.scope`, `finalizer : (Outcome ->{…} ()) ->{Threads} ()` ([memory](memory.md#9-resources-that-are-not-memory)).

There is no `try`/`catch` syntax, no `?` propagation operator and no `defer`: propagation is automatic because an ability in the row simply flows to the caller, and catching is calling a handler function. Assertions are library functions (`test.ensure`, `test.ensureEqual` inside tests; `bug` elsewhere).

---

## 11. Effects, async and concurrency

### Ability rows on arrows

```unison
-- (real, abilities-and-ability-handlers)
doesNotWork : Text ->{Exception,IO} Text ->{} Nat   -- ✗ the inner arrow is pure, body prints
doesWork    : Text ->{IO, Exception} Text -> Nat    -- ✓ effects happen after the first argument
doesWork arg1 =
  printLine "Works great!"
  arg2 -> 42

-- (real, type-system page) row variables pass a caller's effects through
stopIfTrue : (a ->{g} Boolean) -> a ->{g, Abort} a
```

A bare `A -> B` is ability-polymorphic; `{}` is pure; the inferred row is the union of everything the body calls.

### Handlers

`handle e with h` runs `e : {A} T` with `h : Request A T -> R`. The handler is usually written with `cases` over request patterns, and resumes by calling the continuation inside another `handle`.

```unison
-- (real, language-reference/abilities-and-ability-handlers)
storeHandler : v -> Request (Store v) a -> a
storeHandler storedValue = cases
  {Store.get -> k} ->
    handle k storedValue with storeHandler storedValue
  {Store.put v -> k} ->
    handle k () with storeHandler v
  {a} -> a

-- (real, ability-handlers) an aborting handler drops the continuation
toDefault!.handler : '{g} a -> Request {Abort} a ->{g} a
toDefault!.handler default = cases
  { a }                -> a
  { Abort.abort -> _ } -> default()

-- (real, effects page, from writing-abilities) the usual shape: a local impl + handle … with
inMemory : '{g, KVStore k v} r ->{g} r
inMemory prog =
  impl : Map k v -> Request {KVStore k v} r -> r
  impl m = cases
    { pure }                      -> pure
    { KVStore.get k -> resume }   -> handle resume (Map.get k m) with impl m
    { KVStore.put k v -> resume } -> handle resume () with impl (Map.insert k v m)
  handle prog() with impl Map.empty
```

A continuation may be called zero, one or many times (multi-shot). An operation's signature cannot require a second ability, and one ability cannot appear twice in a row at different types ([effects](effects.md#limits-worth-knowing)).

### Built-in and library abilities

```unison
IO  Exception                     -- the only abilities `run` provides
Abort  Throw e  Store a  Ask a    -- base, with handlers toOptional!, toEither, withInitialValue, provide
Random  Each  Label  Stream a     -- generators and tests (splitmix 42, Each.repeat, Stream.toList)
STM  Threads  Scope s             -- concurrency and local mutation
Remote  Cloud  Storage  Http  Log -- @unison/cloud
```

### Concurrency

```unison
-- (sketch, signatures from base 8.3.1 / memory page)
IO.forkComp.v2 : '{IO} a ->{IO} ThreadId          -- a GHC green thread
MVar.new       : a ->{IO} MVar a
STM.atomically : '{STM} a ->{IO} a
TVar.write     : TVar a -> a ->{STM} ()
Threads.fork   : '{IO, Exception, Random, Threads} a ->{IO, Threads} '{IO, Exception, Threads} a

-- (real, at-a-glance) distributed: fork to a location, await the task
forkedTasks : '{Remote} Nat
forkedTasks = do
  task1 = Remote.fork here! do
    1 + 1
  task2 = Remote.fork here! do
    2 + 2
  Remote.await task1 + Remote.await task2
```

There is no `async`/`await` syntax, no generators, no channels or actors as syntax, and no cancellation syntax: all of these are abilities and functions (`Stream`, `Threads.cancel`, `Remote.await`). Resource scopes are handler functions (`Threads.scope`, `Scope.run`, `bracket`).

---

## 12. Ownership and memory syntax

None. No move, borrow, reference, lifetime, linearity, mode, `unsafe` block or pointer syntax; memory is garbage-collected ([memory](memory.md)). What exists is ability-typed mutation:

```unison
-- (real, base 8.3.1, memory page)
IO.ref    : a ->{IO} Ref {IO} a
Scope.ref : a ->{Scope s} Ref {Scope s} a
Ref.read  : Ref g a ->{g} a
Ref.write : Ref g a -> a ->{g} ()
Scope.run : (∀ s. '{g, Scope s} r) ->{g} r          -- ST-style region: refs cannot escape

Scope.run do
  ref = Scope.ref 42
  Ref.write ref 43
  Scope.ref.modify ref Nat.increment
  Ref.read ref                                      -- ⧨ 44

mutable.Array.freeze! : mutable.Array g a ->{g} data.Array a   -- no copy; writing after is UB
```

FFI pointers (`FFI.Ptr`, `ForeignPtr`, pinned byte arrays) are values in `{IO}` (section 16).

---

## 13. Modules and visibility

There are no modules, files-as-modules, export lists or visibility modifiers. Code lives in **namespaces**: dotted name prefixes in the codebase. A **project** has **branches**; dependencies are installed under the project's `lib` namespace.

```unison
-- (real, language-reference/namespace-declaration) one per scratch file, first line
namespace exercise.part1

foo = "abc"                      -- added as exercise.part1.foo

-- (real, language-reference/use-clauses)
use Nat                          -- every name under Nat, unqualified, in this scope
use Nat + *                      -- only these names
use List +: :+ intersperse
use .base.List                   -- absolute (legacy)

-- use clauses are lexically scoped: top of file, or inside any block
square x =
  use Nat *
  x * x
```

Defining a name with a dot puts it in that namespace: `Tree.size = …`, `square.tests.ex1 = …`. There is no visibility control: any definition can be referenced by name or hash.

Packaging is UCM commands, not syntax: `lib.install @unison/base/releases/8.3.1`, `push`, `release.draft 1.0.0` (section 17).

---

## 14. Metaprogramming syntax

No macros, quotes, splices, attributes, decorators, pragmas, compile-time blocks or `derive` in released Unison. The syntax that does exist:

```unison
-- hash and link literals (section 17)
termLink List.map            -- : Link.Term
typeLink Optional            -- : Link.Type

-- (real, base 8.3.1 Rewrites.examples) typed rewrite rules: @rewrite blocks with
-- `term`, `case` and `signature` rules separated by ==>
eitherToOptional e a = @rewrite
  term Left e ==> None
  term Right a ==> Some a
  case Left e ==> None
  case Right a ==> Some a
  signature e a . Either e a ==> Optional a

etaReduce f = @rewrite term x -> f x ==> f
```

Rules are applied by UCM (`rewrite.find`, `rewrite work.u:rules.r1 work.u`), not by the compiler. Reflection is library functions over values: `Value.value`, `Value.serialize`, `Code.lookup`, `Debug.toText` ([metaprogramming](metaprogramming.md#3-code-as-data-at-runtime)). Doc literals evaluate code at render time (`@eval{…}`, section 17).

Unmerged prototypes, not in any release: `[| e |]` quotes and `${ e }` splices (PR #6251), `class`/`given`/`=>` implicits (PR #6238), and `specialize` (trunk only, a function, not syntax) — see section 19.

---

## 15. Specification and proof syntax

None: no contracts, invariants, refinements, theorems or ghost code. The nearest things:

```unison
-- tests are terms of type [Result], declared with a test> watch (section 17)
test> square.tests.ex1 = check (square 4 == 16)

-- property tests via abilities
test> square.tests.prop1 = verify do
  Each.repeat 100
  a = Random.natIn 0 100
  ensure (square a * square a == square (a * a))

-- GADT equality witnesses are proof-like but checked only by the type system
type Equ a b where
  Refl : Equ a a
```

---

## 16. Foreign interface

A C FFI over libffi, all in `{IO}`; calls are described by **spec** values built with combinators. There is no `extern` declaration syntax.

```unison
-- (real, abridged, trunk unison-src/transcripts-manual/dll-ffi-unix.md)
libtest = do openDLL "unison-src/transcripts-manual/dll-ffi/libtest.so"

testu64Spec = arr uint64 (base uint64 uint64)        -- uint64 -> uint64 -> uint64, pure
getpSpec    = baseIO void ptr                         -- void -> ptr, in IO
incSpec     = baseIO uint32 uint32
applySpec   = arr (functionPtr incSpec) (baseIO uint32 uint32)

doTest = do
  dll = libtest()
  tu64 = getDLLSym dll "testu64" testu64Spec
  tu64 1 2

doCallbackTest = do
  dll = libtest()
  apply = getDLLSym dll "apply_fn" applySpec
  inc : Nat ->{IO} Nat
  inc x = Nat.increment x
  cb = newCallback incSpec inc                        -- a Unison function as a C pointer (2.0)
  r = apply cb 41
  freeCallback cb
  r
```

Spec types seen in the transcript: `uint8 … uint64`, `int8 … int64`, `float`, `double`, `void`, `ptr`, `pinnedByteArray`, `functionPtr spec`. Variadic specs since 1.5; callbacks since 2.0; `FFI.Func` is the callback type (a rename to `FFI.FunctionPtr` was reverted in 2.0.2). Other interop is IO builtins (files, sockets, processes, HTTP). There is no JavaScript, JVM or Wasm target.

---

## 17. Language-specific forms

### Scratch files and watch expressions

```unison
-- scratch.u  (real, tour/_scratch-files and usage-topics/testing)
square : Nat -> Nat
square x =
  use Nat *
  x * x

> square 4                 -- a watch: evaluated on save, result printed, cached by hash
> List.reverse [1,2,3,4]
> z = square 3             -- a watch may also be a binding

test> square.tests.ex1 = check (square 4 == 16)   -- a test watch; stored by update

run> do printLine "hello"  -- a run watch: forces a '{IO, Exception} a on every save, never cached

---
anything below a --- fold line is ignored
```

UCM's response to the first watch (real):

```text
6 | > square 4
      ⧩
      16
```

Watch kinds are the word glued to `>` (`WatchKind.hs`): no word is a regular watch, `test>` a test, `run>` a run watch (added June 2026, present in 2.0.2). Regular and `run>` watches are not stored; `test>` watches are. A regular watch must be pure (no unhandled abilities).

### Documentation literals

`{{ … }}` is an expression of type `Doc`. A doc directly above a definition becomes `name.doc`.

````unison
-- (real, abridged, usage-topics/documentation and language-reference/documentation-literals)
{{
  # Adding elements to lists

  {+:} adds an element to the front of a list. ``repeat n text`` is typechecked inline code.
  See {type Optional}, [a named link]({Some}) and [the site](https://unison-lang.org).

  @signature{repeat}  @inlineSignature{repeat}  @source{repeat}  @foldedSource{repeat}
  @signatures{repeat, Nat.+}  @eval{someDefinition}

  ```
  (repeat 2 "rose is a ") ++ "rose"
  ```

  @typecheck ```
  cube : Nat -> Nat
  cube x = x * x * x
  ```

  {{ repeat.doc.examples }}

  *italic* _italic_ __bold__ **bold** ~~strike~~ `code` ''code''
  * bullet
  1. numbered

  ``` mermaid
  sequenceDiagram
  Client->>Server: SYN
  ```
}}
repeat : Nat -> Text -> Text
repeat n text = …
````

```text
{name}  {type T}                  link to a term / type, resolved by hash
[label]({name})  [label](https://…)   named link / external link
``expr``                          inline typechecked code (n backticks are closed by n)
``` … ```  (on its own lines)     code evaluated at render time; source and result shown
``` lang … ```                    verbatim block (mermaid, latex, any name)
@typecheck ``` … ```              typechecked, not evaluated
@source{a, b}  @foldedSource{a}   full / folded source of definitions
@signature{a}  @signatures{a, b}  @inlineSignature{a}   type signatures
@eval{x}                          inline evaluation of an existing definition
{{ d }}                           transclude another Doc value
{{ docTable [[…], […]] }}         table from nested lists of docs
# H   * item   - item   1. item   markdown-like structure
```

### Hash references

```unison
-- (real, language-reference/literal-hash-references and hashes)
#a0v829              -- a term or type by (a prefix of) its SHA3-512 hash, base32hex
#x.n                 -- member n of a mutually recursive cycle #x
#x#c                 -- data constructor c of type #x
#x.n#c               -- constructor c of type n in cycle #x
##Nat   ##Text.++    -- builtins
foo#a0v829           -- a hash-qualified name, to pick among same-named definitions
#ko93h54ens increment [1,2]     -- usable anywhere a name is; short hashes must be unambiguous
```

### Records (2.0)

```unison
-- (real, fundamentals/data-types/record-types)
person = {age: 99, name: "Bob"}
person@name                              -- get; binds tighter than application, chains: r@a@b
person@age.set 42                        -- set one field
person@{age: @age + 1, name: "Bobby"}    -- record-set block; @age is the old value
e@employee@{salary: @salary + 100}       -- nested update
{x: 5}@{x: Nat.toText @x}                -- an update may change a field's type
List.map (@name) volunteers              -- (@f) getter as a function
List.zipWith (@age.set) vs [41, 42]      -- (@f.set) setter as a function
setName : {name: Text | r} -> v -> {name: v | r}
```

### UCM commands

UCM is the editor, build tool and package manager. Prompts are `project/branch>`.

```text
scratch/main> project.create hello-world      hello-world/main> branch myFeature
hello-world/main> update                      -- store/replace everything in the last typechecked file
hello-world/main> update aTerm                -- (older `add` adds only new definitions)
hello-world/main> run helloWorld Rebecca      -- force a '{IO, Exception} a; extra words are args
hello-world/main> compile helloWorld helloFile   →  $ ucm run.compiled helloFile.uc
hello-world/main> test   /   test square.tests   /   io.test t   /   io.test.all
hello-world/main> view List.map    edit square    edit.dependents square    edit.new
hello-world/main> find : [a] -> [a]   find.all   text.find "99"   docs repeat   display x
hello-world/main> move square sq    move.namespace a b    alias.term a b    delete x
hello-world/main> dependents square    dependencies square    todo    diff.update
hello-world/main> merge /myFeature    merge.commit    history    reflog    reset 3    undo
hello-world/main> lib.install @unison/base/releases/8.3.1    upgrade old new    upgrade.commit
hello-world/main> auth.login    push    pull    clone @unison/json/topic json/my-topic
hello-world/main> release.draft 1.0.0    ls    ui    rewrite.find :rule
$ ucm --jit on        $ ucm bundle main        $ ucm mcp        $ ucm transcript t.md
```

### Transcripts

Markdown files whose fenced blocks UCM runs top to bottom, writing `t.output.md` (real, tooling/transcripts):

````markdown
``` ucm :hide
scratch/main> builtins.mergeio
```

``` unison
myTerm = "hi"
```

``` ucm
scratch/main> add myTerm
scratch/main> edit myTerm
scratch/main> load scratch.u
```

``` ucm :error
scratch/main> add failureExpected
```

``` unison :error :bug
aTerm = "imagine this should fail but succeeds mysteriously"
```
````

Fence tags: `:hide` (omit output), `:error` (failure expected; continue), `:bug` (marks a known bug). Run modes: `ucm transcript t.md` (fresh codebase), `--save-codebase`, `--save-codebase-to dir`, `ucm transcript.fork t.md --codebase dir`, `ucm transcript.in-place t.md --codebase dir`.

### Cloud deploys

Deploying is a function call in the `Cloud` ability (real, effects page, from Unison Cloud docs):

```unison
deploy : '{IO, Exception} URI
deploy = Cloud.main do
  h = deployHttp Environment.default() helloWorld
  ServiceName.assign (ServiceName.named "hello-world") h
-- hello-world/main> run deploy
```

---

## 18. A complete file

```unison
-- (sketch) inventory.u — not compiled; names from base 8.3.1
namespace inventory

{{ A stock level per SKU. Quantities never go negative because they are {type Nat}. }}
type Stock = Stock (Map Text Nat)

{{ What can go wrong when changing stock. }}
type StockError = Unknown Text | Insufficient Text Nat Nat

{{ The operations a program may perform on stock, independent of storage. }}
ability Inventory where
  level  : Text ->{Inventory} Optional Nat
  adjust : Text -> Nat ->{Inventory} ()

reserve : Text -> Nat ->{Inventory, Throw StockError} Nat
reserve sku qty =
  use Nat < -
  match level sku with
    None -> Throw.throw (Unknown sku)
    Some have
      | have < qty -> Throw.throw (Insufficient sku have qty)
      | otherwise  ->
        adjust sku (have - qty)
        have - qty

reserveAll : [(Text, Nat)] ->{Inventory, Throw StockError} [Nat]
reserveAll = List.map (cases (sku, qty) -> reserve sku qty)

{{ Runs an {type Inventory} program against an in-memory map and returns the final stock. }}
inMemory : Stock -> '{g, Inventory} r ->{g} (r, Stock)
inMemory start prog =
  go : Map Text Nat -> Request {Inventory} r -> (r, Stock)
  go m = cases
    { r }                        -> (r, Stock m)
    { level sku -> k }           -> handle k (Map.get sku m) with go m
    { adjust sku n -> k }        -> handle k () with go (Map.insert sku n m)
  match start with Stock m0 -> handle prog() with go m0

sample : Stock
sample = Stock (Map.fromList [("apple", 5), ("pear", 1)])

> inMemory sample do Throw.toEither do reserveAll [("apple", 2), ("pear", 1)]

test> reserve.tests.insufficient =
  result = inMemory sample do Throw.toEither do reserve "pear" 3
  match result with
    (Left (Insufficient _ 1 3), _) -> [Ok "rejected"]
    _                              -> [Fail "should have failed"]

main : '{IO, Exception} ()
main = do
  (out, Stock final) = inMemory sample do Throw.toEither do reserve "apple" 4
  match out with
    Right left -> printLine ("apple left: " ++ Nat.toText left)
    Left err   -> printLine "reservation failed"
  printLine (Nat.toText (Map.size final) ++ " SKUs")

---
scratch notes below the fold are ignored
```

---

## 19. Syntax that changed recently or is unstable

| Form | Status |
| --- | --- |
| `{ x: 1 }`, `r@x`, `r@x.set`, `r@{x: @x + 1}`, `(@x)`, `{ … \| r }`, record patterns | New in 2.0 (Nov 2026, PRs #6143, #6305) |
| `type P = { a : Nat, … }` with generated `P.a.set`/`.modify` | Deprecated by 2.0, "still fully supported" |
| `type T a where C : … -> T X` (GADTs), indexed abilities | Since 1.5 |
| `run>` watches | Added June 2026; in 2.0.2 |
| `x()` and `do` as the usual force/delay | Current style; `!x` and `'let` still parse ("You can still use 'let if you really want") *(the versions that introduced them are unverified)* |
| `unique` as the default modifier | Current; the reference page still says abilities "need to be defined with either `structural` or `unique`", which the guide's `ability KVStore a b where` contradicts |
| `.base.List` absolute names | Legacy since projects; names resolve from the project root, libraries under `lib` |
| `FFI.Func` | `FFI.FunctionPtr` rename reverted in 2.0.2 (#6356) |
| `[\| e \|]`, `${ e }`, `Meta.*` builtins | PR #6251 prototype, auto-closed 2026-12-19, never merged |
| `class`, `given`, `=>` implicits | PR #6238 prototype, unmerged |
| `specialize`, `specialize.boundary`, `runtime.ir` | On trunk after 2.0.2, not in a release |
| `ucm --jit on`, `ucm bundle` | Runtime flags in 2.0, opt-in/experimental; no syntax change |

---

## Sources

All read 2026-12-20.

- Language reference (`https://www.unison-lang.org/docs/language-reference/…`): basic-lexical-forms, identifiers, namespace-qualified-identifiers, literals, escape-sequences, comments, literal-hash-references, hashes, documentation-literals, blocks-and-statements, expressions, function-application, syntactic-precedence-operators-prefix-function-application, boolean-expressions, conditional-expressions, delayed-computations (+ syntactic-precedence), destructuring-binds, match-expressions-and-pattern-matching and the pattern pages, operator-definitions, term-definition, term-declarations, type-signatures, top-level-declaration, user-defined-data-types, structural-types, unique-types, ability-declaration, use-clauses, namespace-declaration, name-resolution-and-the-environment, types and its subpages, type-annotations, parenthesized-expressions, abilities-and-ability-handlers, ability-handlers, pattern-matching-on-ability-constructors. (`type-directed-name-resolution` returns 404; its content is on name-resolution-and-the-environment.)
- Guide pages (`https://www.unison-lang.org/docs/…`): at-a-glance, fundamentals/values-and-functions/{function-application-operators, defining-operators, _lambda-syntax}, fundamentals/data-types/{record-types, old-record-types, gadts}, fundamentals/control-flow/{looping, pattern-matching2}, fundamentals/abilities/writing-abilities, usage-topics/{testing, documentation}, tooling/transcripts, tour/_scratch-files, ucm-commands.
- unisonweb/unison sources (trunk, compared with tag `release/2.0.2`): `unison-syntax/src/Unison/Syntax/ReservedWords.hs`, `Lexer/Unison.hs`, `Parser/Doc.hs`; `parser-typechecker/src/Unison/Syntax/{TermParser, TypeParser, DeclParser, FileParser, Precedence}.hs`; `unison-core/src/Unison/WatchKind.hs` and its commit history; `unison-src/transcripts-manual/dll-ffi-unix.md`.
- Release notes 2.0.2 (https://github.com/unisonweb/unison/releases/tag/release/2.0.2); GitHub releases list.
- Unison Share API, `@unison/base` 8.3.1: `data.Map.upsert`, `data.Map.getOrElse`, `data.List.sortBy`, `abilities.Throw.toEither`, `abilities.Abort.toOptional!`, `Text.words`, `Optional.getOrElse` (signatures used in sketches).
- This folder: [type-system](type-system.md), [effects](effects.md), [memory](memory.md), [metaprogramming](metaprogramming.md), [runtime](runtime.md), [tooling](tooling.md).
