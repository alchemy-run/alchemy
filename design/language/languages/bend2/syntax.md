# Bend 2: syntax

Describes Bend 2.0.41 (2026-12-10) as of repository head `6dda209` (2026-12-18). Checked against the grammar and SUGARS table in the header of [`bend2/bend.ts`](https://github.com/bendlang/bend/blob/main/bend2/bend.ts) and its parser (`parse_*`, `KEYWORDS`, `INFIX`), the "Syntax Reference" of [`guide/GUIDE.md`](https://github.com/bendlang/bend/blob/main/guide/GUIDE.md), and the parser tests under [`tests/parse/`](https://github.com/bendlang/bend/tree/main/tests/parse). Part II covers Bend 1 (on HVM2), whose syntax was different.

Labels: **(real)** is copied or lightly abridged from the named file; **(sketch)** is composed here from documented forms and not compiled; **(unverified)** marks a reading of the parser source that no test or doc confirms. Bend 2 has no formal grammar outside the `bend.ts` header comment, which is quoted where it helps. Back to [overview](overview.md).

---

# Part I: Bend 2

## 1. Lexical structure

### Comments

```python
# a line comment: everything from # to the end of the line
def main() -> U32:   # trailing comments are fine
  0
```

`#` is the only comment form (`parse_skip`). There are no block comments and no doc-comment syntax; Base documents defs with ordinary `#` lines above them. The repository's test harness reads lines starting `#|` as a test's expected output (`gates/test.ts`); to the language they are comments.

### Identifiers

```python
x  acc  fuel2  _tmp            # head: A-Z a-z _ ; then letters, digits, _ and .
List.map  Spec.LE  U32.show    # a dot is a name character, not an operator
Tool.Mouse                     # constructors may be dotted too
Vec.2d                         # refused: every segment after a dot starts with a letter or _
foo$bar                        # refused: $ is not name material (machine names use it)
```

**(real, `tests/parse/decl_name_words.bend`, `reserved_dollar_name.bend`)** A name is "words joined by dots". Dots carry no meaning to the parser: `U32.show` is one name, and a module alias `M.` resolves only because `M` is an import alias (§13). There are no naming rules by case: uppercase binders are fine (`Y => ...`), and constructors are bare names (`Nat.Succ{..}` is refused; write `Succ{..}`). A declared name must be fresh, and a module may not redeclare a Base name.

### Layout and whitespace

```python
def f.go(z):                   # (real, tests/parse/elif_alignment.bend)
  match z:
   case True{}: 5
        case False{}:
      6
```

Bend is mostly layout-free: tabs indent like spaces, a body may sit on the same line as its header (`def main(): Unit{}`), and the arms above parse even though they do not line up. The column rules that do exist:

```python
f (x)          # a call suffix may be spaced on one line ...
f
(x)            # ... but a newline ends the call spine: this is f, then (x)
match x:       # case arms are collected while they sit at or right of the first arm's column
x = 1; y = 2   # ";" separates statements on one line; a newline does too
do IO<Unit>:   # in a do block, a term followed by ";" or by a line at the block's column is a step
```

Statements live in bodies: a def body, a case body, a lambda body or a rewrite tail; `( .. )` holds one body or a tuple. A let is a body, not a term, so a let in argument position takes parens: `use2((a = n; a), 2n)` **(real, `tests/parse/let_in_argument.bend`)**.

Operators need spaces on both sides (§9): `1n +n 2n` is refused, because `+` glued to a name heads a binder.

### Keywords

```
def  type  law  match  case  do  return  for  exs  where  is  import      # reserved
Type  Data  Kind  Quant                                                  # reserved (built-in terms)
as                                                                       # contextual: only on an import line
unsafe                                                                   # contextual: only after @
```

**(real, `bend.ts` `KEYWORDS` and header)** "Every word the parser dispatches on is reserved and names nothing." `if`, `else`, `let`, `true`, `nan` are ordinary names. `as` binds like any name elsewhere: `apply(as => as, Ok{})` parses **(real, `tests/parse/contextual_keyword.bend`)**.

## 2. Literals

```python
42            # U32 (decimal only, 0 .. 4294967295)
0             # U32
3n            # Nat (the n suffix), 0n .. 4294967295n
3n+e          # Nat: e plus 3; no spaces; e runs to the end of the term
1n+p          # in a pattern: a successor; 1n++p binds p reusable (+p)
1.5           # F32 (rounded once to binary32 at parse)
2.5e-3  1.0e3  1.5e+2   # F32 with exponent
'c'  'π'  '\n'  '\u{1F600}'   # Char: Chr{code: U32}
"hi\n\t\"q\""                 # String: a linked list SCon{Char, ..SNil{}}
Unit{}  True{}  False{}       # unit and booleans are constructors from Base
None{}  Some{x}  Done{v}  Fail{e}   # Maybe and Result constructors
[1, 2, 3]  []                 # List: Con{1, Con{2, Con{3, Nil{}}}}
h <> t                        # List cons, also a pattern
(a, b)  (a, b, c)             # tuples: Tuple{a, Tuple{b, c}} (right-nested pairs)
[0 : U32*8n]                  # Array: 8 slots of 0 (count must be a power of two)
[0 : U32^3n]                  # Array: depth 3, i.e. 2^3 slots
&0  &1  &2                    # quantity literals (type Quant)
```

**(sketch, every form from the `bend.ts` SUGARS table and `tests/parse/*`)** Notes, each checked in the parser or a test:

| Form | Rule |
| --- | --- |
| Integers | Decimal only; no hex, octal, binary, separators or suffixes other than `n` (`0x` is refused, `tests/parse/hex_no_digits.bend`) |
| Negative numbers | None: there are no prefix operators; `-5` at the start of a statement heads an erased let. Write `(0 - 5 : U32)` or `(0.0 - 1.0 : F32)` |
| `Nat` | Unary `Zero{}`/`Succ{..}` in the theory, one `Lit` node in the checker; past `256n` it is `U32.to_nat(n)` underneath. `1n+5` is `Succ{5}` with a `U32` field, a type error |
| `F32` | `NUMBER.NUMBER([eE][+-]?NUMBER)?`; no `nan`/`inf` tokens (build them by arithmetic) |
| Escapes | `\n \t \r \0 \\ \' \"` and `\u{hex}`; any other is a parse error |
| Strings | No raw strings, no interpolation, no multi-line syntax. The lexer reads any character up to the closing `"`, so a literal newline inside quotes is likely accepted **(unverified)** |
| Collections | Lists, tuples and arrays only. `Map` and `Set` are Base types without literals (`Map.new`, `Map.set`, ...) |
| Absent | Booleans and unit as keywords, null, ranges, regex, byte strings, durations, symbols/atoms |

## 3. Bindings and declarations

```python
x = v                 # a let: x is affine (use at most once)
+x = v                # a reusable let (x's type must be Data)
-x = v                # an erased let: x may appear only in types and proofs
x : T = v             # a typed let: binds x to {v : T}  (since 2.0.22)
-n : Nat = 5n         # typed and erased
(a, b) = v            # destructure a pair/tuple
K{x, y} = v           # destructure a one-constructor datatype
Pq11{_, y} = p        # _ discards a field
a b c = f(1) g(2) h(3)   # a parallel let: n names, n values, evaluated as forked tasks
a[5] <- 42            # array write as a statement: a = a[5] <- 42
x = 1; y = 2; x       # several statements on one line
```

**(sketch from the GUIDE "Statements" block, `tests/parse/typed_let_sugar.bend`, `wildcard_repeat.bend`, `fork_arity_cap_000.bend`)**

| Topic | Rule |
| --- | --- |
| Mutability | None. All bindings are immutable; only `Array` slots change, and a write rebinds the array name |
| Constants | A zero-argument def: `def answer() -> U32:` then `42`; called as `answer()` |
| Shadowing | A name may be rebound; errors mark a hidden binder `(shadowed)` (2.0.41). `+x = x` re-binds `x` reusable |
| Scope | Lexical; a let scopes over the rest of its body. Top-level names are file-global |
| Typed let with a pattern | Refused: "a let with a pattern takes no type (destructure in the body)" |
| Erased let | Binds erased names only: `-y +z = a b` is a parse error (2.0.20) |
| Order | A live call may only reach defs written above it (or itself); datatypes and type-level defs may refer to each other in any order (2.0.27) |

## 4. Functions

### Definition forms

```python
def f(x: A, -y: B, +z: C) -> T:       # a typed def; body follows, indented
  ...
def main(): Unit{}                    # body on the header line (when a law gives the type)
def two() -> U32:                     # zero parameters
  2
def dec(x: Nat, h: Nat, t: List<&2, Nat>,
  r: List<&2, Nat>) -> List<&2, Nat>: # a telescope may span lines
  ...
law add:                              # a law gives the type ...
  for a: Nat
  for b: Nat
  Nat
def add(a, b):                        # ... and a def with bare names fills it (no -> allowed)
  ...
def Laws.sorted(xs):                  # fills law `sorted` of the module aliased Laws
  ...
@unsafe def serve(s: Socket) -> IO(Unit):   # skips termination and may call defs below
  ...
def loop?(x: U32) -> U32:             # sugar for @unsafe def loop (since 2.0.27)
  loop(x)
```

**(sketch from GUIDE Syntax Reference, `bend.ts` `Def ::=`)** The header grammar, verbatim from `bend.ts`:

```
Def  ::= ("@unsafe")? "def" Name "?"? "(" [Bind ","?] ")" ("->" Term)? ":" (Body | ["import" STRING]+)
Bind ::= Quant Name ":" Term | "~" Name ":" Term | Name
Quant ::= "-" | "" | "+"
```

### Parameters

```python
def g(-A: Type, x: A) -> A:        # -A: erased (dead), x: affine (default), +x: reusable
def length(a, -A: Kind(a), xs: List<a, A>) -> Nat:   # a bare name `a` is -a: Quant
def twice(~f: U32 -> U32, x: U32) -> U32:            # ~f: a template parameter (§14)
def fst(p, _, _):                                    # _ is a repeatable unused parameter
```

There are no named arguments, optional parameters, defaults, variadics or implicit arguments: every argument is passed positionally, erased ones included. `replicate(U32, 3n, 7)` passes the erased `-A` explicitly **(real, GUIDE)**. Template parameters come first and a template call may write or omit `~` on them: `twice(~inc, 1)` and `app(Nat.add(1n), 3n)` both work **(real, `tests/comptime/no_tilde.bend`)**.

### Return

The body's last term is the result; there is no `return` keyword outside `do` blocks (§8). A def's result type follows `->`; a def filling a law takes none.

### Lambdas, closures, application

```python
x => (x + k : U32)            # a lambda: one binder, then a body
+x => (x * x : U32)           # a reusable lambda binder
a => b => Nat.add(a, b)       # currying: one binder per arrow
f(x)                          # a call
f(a, b)                       # sugar for f(a)(b): every function is curried
U32.add(2)                    # partial application: a closure
f!(x)                         # run this call (and its parallel lets) on the GPU (§11)
t(~g, x)                      # pass g to a template parameter
{(x => x) : U32 -> U32}(1)    # an annotated lambda applied where it stands (2.0.17)
```

**(sketch from GUIDE, `tests/comptime/fold.bend`, `tests/parse/plus_binder_lambda_do.bend`)** A closure is affine: it may be called at most once, even if it captures only `Data`; top-level defs may be called freely (§12).

| Feature | Bend 2 |
| --- | --- |
| Pipelines (`|>`) | None |
| Operators as functions | Use the named def: `U32.add`, `Nat.add`, `String.append`, `Bool.and`; there are no operator sections |
| Recursion | Direct self-recursion on a structurally smaller argument (§15). No mutual recursion in safe code; tail calls compile to loops |
| Local defs | None; lift to a top-level def |

## 5. Types

Types are terms: any of these may appear where a value does, and a def may return one.

```python
Type   Data   Kind(q)            # kinds: Type = Kind(&1) (affine), Data = Kind(&2) (copyable)
Quant  &0  &1  &2  a <&> b       # quantities; <&> is their minimum (meet)
A -> B                           # function type (sugar for @_:A -> B); right-associative
@x: A -> B                       # dependent function type (B may mention x)
@-x: A -> B                      # erased dependent function (x dead in the body)
@+x: A -> B                      # the binder quantity may be + too (parse_quant)
A & B                            # pair type: Pair(A, B)
&x: A -> B                       # dependent pair: Exists(A, x => B)
A | B                            # sum: Or(A, B) = Either<&1, &1, A, B>
List<U32>                        # a datatype applied; leading quantities filled with &1
List<&2, U32>                    # quantity written out
+List<U32>                       # + sets the leading quantities to &2: a copyable list
{a == b : T}                     # propositional equality
{a != b : T}                     # {a == b : T} -> Empty
{x : T}                          # an annotation (a term, not a type)
```

**(real, GUIDE "Types" block, extended from `bend.ts` SUGARS)** Precedence: `&` and `|` are right-associative, share one level and bind tighter than `->`. The domain of a written `@`/`&` binder stops at the first bare `->`, so an arrow there needs parens; a compound first type argument needs parens too: `X<(A & B), C>` **(real, `bend.ts` header)**.

| Kind of type | Bend 2 |
| --- | --- |
| Primitives (Base) | `Nat`, `U32`, `F32`, `Char`, `String`, `Bool`, `Unit`, `Empty`, `Cmp`; no `U64`, `I64`, `F64` |
| Records / structs | One-constructor datatypes with positional fields (§6) |
| Tuples | `A & B`, nested to the right |
| Sums | Datatypes; `A | B`; `Either` |
| Unions, intersections | None. A "literal union" is a computed `Or` of equalities (see [type-system](type-system.md#6-literal-unions-and-enumerations)) |
| Literal types | None at the surface; a singleton is `{x == v : T}` |
| Optionals | `Maybe<A>` (`None{}`/`Some{x}`), `Result<E, A>` (`Fail{e}`/`Done{v}`) |
| Function types | `A -> B`, `@x:A -> B`; always kind `Type` |
| Collections | `List<A>`, `Array<T>` (kind `Type`, one owner), `Map<V>` (string keys) |
| Aliases | A def returning `Type`: `def Pair(-A: Type, -B: Type) -> Type:` |
| Newtypes | A one-constructor datatype |
| Generics | Type parameters are ordinary (usually erased) parameters: `-A: Type`, `-A: Kind(a)` |
| Bounds / constraints | Only kinds: `-A: Data` demands a copyable type. No type classes or traits |
| Type-level operators | Ordinary defs over types and values (`Word(n)`, `IO(A)`), plus `<&>` on quantities |

Base's own definitions show the style **(real, `bend2/base.bend`)**:

```python
type Sigma<a, b, -A: Kind(a), -B: @-x: A -> Kind(b)> is Kind(a <&> b):
  Tuple{fst: A, snd: B(fst)}

def Pair(-A: Type, -B: Type) -> Type:
  Sigma<&1, &1, A, _ => B>

def IO(-A: Type) -> Type:
  @-R: Type ->
  @k: (A -> IO.OP<R>) ->
  IO.OP<R>
```

## 6. Data type declarations

```python
type Shape is Data:              # every datatype declares its kind after `is`
  Circle{r: U32}                 # one constructor per line, fields in braces
  Square{s: U32}

type Tree is Type:               # Type: affine values
  Leaf{x: U32}
  Node{l: Tree, r: Tree}

type List<a, -A: Kind(a)> is Kind(a):    # parameters in <..>; leading quantity params first
  Nil{}
  Con{head: A, tail: List<a, A>}

type Void is Data:               # zero constructors: the next def/type/law ends it

type Box<A: Type> is Type:       # a non-erased parameter
  MkBox{x: A}
```

**(real, GUIDE, `base.bend`, `tests/parse/empty_datatype.bend`, `let_in_argument.bend`)** The header grammar: `ADT ::= "type" Name ("<" [Bind ","?] ">")? "is" Term ":" [Ctr]`, `Ctr ::= Name "{" [Bind ","?] "}"`.

Fields are binders, so they take quantities and may depend on earlier fields:

```python
type Leak<-R: Type> is Data:
  MkLeak{L, -A: Kind(L), same: {A == R : Type}, value: A}   # a quantity field, an erased field,
                                                            # a proof field, a dependent field
# rejected (Leak exploit): expected Data, observed Kind(L)   (real, tests/grade/reject_leak.bend)
```

Indexed families have no GADT syntax: a constructor takes no result annotation (`I0{} : Ix(0n)` is refused). Indices are pinned with equality fields instead **(real, `demos/proof_typed_eval/main.bend`)**:

```python
type Expr<-t: Ty> is Data:
  Num{n: Nat, eq: {TNum{} == t : Ty}}
  Add{a: Expr<TNum{}>, b: Expr<TNum{}>, eq: {TNum{} == t : Ty}}
  If{c: Expr<TBool{}>, a: Expr<t>, b: Expr<t>}
```

Opaque types are laws with no constructor **(real, `base.bend`)**:

```python
law File:            # a handle: kind Type, no constructor, so it cannot be forged
  Type

law Chan:            # a parameterized opaque type of kind Data
  for -A: Type
  Data
```

| Construct | Bend 2 |
| --- | --- |
| Classes, interfaces, traits, protocols | None ("No type classes, no traits", README). A record of functions passed as a template works as a static dictionary (`App{view, tick}`) |
| Instances / impls | None; overloading is by name: `(a + b : U32)` calls `U32.add` |
| Objects | None |
| Modules as types | None |
| Deriving | None. Show, equality and ordering are hand-written per type |
| Field access | None: no `x.field`. Match or destructure |

## 7. Patterns

```python
match x:
  case Circle{+r}:          # constructor pattern; +r makes the field reusable
    ...
  case Con{Close{}, rest}:  # nested constructor patterns
    ...
  case h <> t:              # list cons
    ...
  case []:                  # empty list (also Nil{})
    ...
  case [a, b]:              # a list literal pattern
    ...
  case (a, b):              # tuple (a Tuple constructor)
    ...
  case 0n:                  # Nat literal
    ...
  case 1n+p:                # successor: x = 1 + p (no spaces allowed)
    ...
  case 1n++p:               # successor with a reusable predecessor
    ...
  case 5n:                  # any Nat literal; others fall to a later arm
    ...
  case "hi":                # String literal (also 'c', U32 and F32 literals)
    ...
  case K{x, _}:             # _ discards
    ...
  case s:                   # a variable catches everything left
    ...
```

**(sketch from GUIDE, `tests/parse/cons_plus_pattern.bend`, `string_pattern_sugar.bend`, `list_literal_sugar.bend`)**

```python
match x h:                  # several scrutinees, one pattern per scrutinee per arm
  case 0n b:
    Inl{Unit{}}
  case 1n+a 0n:
    Inr{Unit{}}
  case 1n+a 1n+b:
    le_case(a, b)
```

**(real, `demos/proof_insertion_sort/main.bend`)** Rules (`bend.ts` "Flatten" comment): first matching row wins; uncovered cases become an empty match; a match scrutinizes only a parameter or a pattern-bound variable, never a computed value (`match f(x):` is refused) and never a let-bound one; scrutinees follow binder order; a `let` may not precede a `match` on a parameter. A bare constructor name in a pattern must be braced (`Zero{}`, not `Zero`).

| Pattern form | Bend 2 |
| --- | --- |
| Literal, variable, wildcard, constructor, tuple, list | Yes |
| Record field names | No: fields are positional |
| Or-patterns, guards, as-patterns, ranges, type tests, view patterns | None: "guards, or/as and column heuristics are out by design" (`bend.ts`) |
| Empty match | `match e:` with no arms, where `e : Empty` (or an empty type) |

## 8. Expressions and control flow

### Branching

```python
match b:                    # there is no if/else: branch on Bool
  case True{}:
    1
  case False{}:
    0

\{True: 1n; False: 0n}      # lambda-match: a function by cases (core form)
\{Zero: 1n; Nat.double}     # with a fallback term for the rest
\{}                         # the empty lambda-match (ex falso)
```

**(real, `tests/parse/match_pointfree.bend`, `if_statement_only.bend`)** `if` was removed because it desugared to an applied lambda-match, a banned form; `if b: 1` now fails to parse. A lambda-match is accepted as a function argument (`hof(\{Zero: 9n; Succ: Nat.double}, 4n)`) or under an annotation; applied directly it is refused with "an annotated term (cannot infer)". The core grammar: `Mat ::= "\" "{" Name ":" Term ";"? Term "}"`, `Efq ::= "\" "{" "}"`.

### Loops

None. Repetition is recursion (tail calls compile to loops); a loop bounded by the outside world counts down a `Nat` fuel argument (`http_serve(fuel, l)` in the [overview](overview.md#try-reading-this)). No `for`/`while`, comprehensions, `break`, `continue` or early return.

### Blocks and lets in expressions

```python
(x = a; y = b; x + y : Nat)          # a parenthesized body: lets, then a value, with an annotation
use2((a = n; a), 2n)                 # a let inside an argument takes parens
```

**(real, `tests/parse/op_let.bend`, `let_in_argument.bend`)**

### do-notation

```python
do IO<Unit>:                          # do M<args.., R>: over M.bind and M.pure
  name : String <- IO.try(String, IO.get_env("USER"))   # bind: name, type, <-, action (type mandatory)
  +n : U32 <- IO.pure(U32, 7)         # a reusable bind
  k : U32 = 3                         # a pure let inside the block (type mandatory)
  IO.print(name)                      # a step: Unit <- term, if a line at the block's column follows
  twice("a"); IO.print("b")           # ";" also ends a step
  Unit <- IO.print("x")               # DoExec: TYPE <- action, result discarded (parse_term_do_stmt)
  return (n + k : U32)                # M.pure(.., e)

do Maybe<&2, U32>:                    # any type with .bind and .pure
  x : U32 <- U32.read(a)              # a None here ends the block with None
  return x
```

**(sketch from GUIDE "Monads", `tests/parse/do_step_lines.bend`, `plus_binder_lambda_do.bend`; the DoExec reading is from the parser source)** Grammar, verbatim from `bend.ts`:

```
DoBlock ::= "do" Name "<" [Term ","?] ">" ":" [DoStmt]
DoStmt  ::= Name ":" Term "=" Term ";"? DoStmt      # DoLet
          | Term "<-" Term ";"? DoStmt              # DoExec
          | Name ":" Term "<-" Term ";"? DoStmt     # DoBind
          | Term (";" | NEWLINE) DoStmt             # DoStep
          | "return" Term                           # DoPure
          | Term                                    # DoRetr
```

`do M<ls.., R>:` desugars `x : A <- v` to `M.bind(ls.., A, R, v, x => ..)` and `return e` to `M.pure(ls.., R, e)`; the leading arguments (quantities) pass through, and `do M<>:` drops `R`. A `do` block is a term, so it nests: `n : U32 <- do IO<U32>: ...`.

| Construct | Bend 2 |
| --- | --- |
| Ternary, `switch`, `with`/`let-in` keyword | None (`match`, lets, `do`) |
| Pipelines | None |
| Holes in expressions | `?name` prints the goal; `?TODO` leaves it open (§15) |

## 9. Operators

Operators are sugar for named defs. An arithmetic operator has no namespace of its own: the `: T` before the closing paren around it names `T` as the namespace, so `(a + b * c : U32)` is `U32.add(a, U32.mul(b, c))`. Since 2.0.17 the annotation reaches only operators in its own parenthesized expression, not inside call arguments, lambda bodies, fields, list elements, arms or `~` arguments; a bare arithmetic operator is refused with the repair. `&&`, `||`, `++`, `<>`, `&`, `|` are fixed and work anywhere.

Precedence table, loosest first, from `INFIX` in `bend.ts` **(real)**:

| Level | Operators | Assoc. | Meaning |
| --- | --- | --- | --- |
| -1 | `<-` | | array write `a[i] <- v`, do-bind |
| 0 | `->` | right | function type |
| 0 | `=>` | | lambda (postfix on a binder) |
| 1 | `&`  `\|` | right | `Pair(A, B)`, `Or(A, B)` (types) |
| 2 | `\|\|` | left | `Bool.or` |
| 3 | `&&` | left | `Bool.and` |
| 4 | `<`  `<=`  `>`  `>=` | left | `T.is_lt`, `T.is_le`, `T.is_gt`, `T.is_ge` (return `Bool`) |
| 5 | `<>`  `++`  `<&>` | right | `Con`, `String.append`, quantity meet |
| 6 | `.\|.` | left | `T.or` (bitwise) |
| 7 | `.^.` | left | `T.xor` |
| 8 | `.&.` | left | `T.and` |
| 9 | `<<`  `>>` | left | `T.shln`, `T.shrn` (shift count is a `Nat`) |
| 10 | `+`  `-` | left | `T.add`, `T.sub` |
| 11 | `*`  `/`  `%` | left | `T.mul`, `T.div`, `T.mod` |
| postfix | `f(..)`  `f!(..)`  `a[i]` | | call, GPU call, array read (`U32` index) |

```python
a = (2 + 3 * 4 : U32)              # 14  (* over +)
b = (2 + 2 << 1n : U32)            # 8   (+ over <<)
c = (6 .&. 3 << 1n : U32)          # 6   (<< over .&.)
d = (4 .^. 6 .&. 3 : U32)          # 6   (.&. over .^.)
e = (1 .|. 6 .^. 4 : U32)          # 3   (.^. over .|.)
g = True{} && False{} || True{}    # && over ||
"a" ++ "b"                         # anywhere, no annotation
```

**(real, `tests/parse/operator_precedence.bend`)**

Not operators: `==` and `!=` exist only inside the equality braces `{a == b : T}`; value equality is a call, `U32.is_eq(a, b)`. `%` followed by a non-space heads a rewrite (§15). There are no unary operators (no negation, no `!` not), no compound assignment, no user-defined operators. Lexing rules: a glued `>`-headed operator never fires, so `List<List<A>>` closes; after a term, `<` followed later by `>` or `,` is a type-argument list, otherwise less-than; "the old dotted float family (`+. -. *. /. <. ==.`) is no operator" (`tests/parse/chain_old_spellings_001.bend`).

## 10. Errors

No exceptions, `throw`, `try`/`catch`, `?` operator, `defer` or `finally`. Errors are values in `Result` or `Maybe`, sequenced with `do`:

```python
def add_strs(a: String, b: String) -> Maybe<&2, U32>:
  do Maybe<&2, U32>:
    x : U32 <- U32.read(a)    # None short-circuits the block
    y : U32 <- U32.read(b)
    return (x + y : U32)
```

**(real, GUIDE)** In `IO`, a fallible effect answers `Result<&1, &1, U32 & String, A>` (an errno-style code and message):

```python
l : Listener <- IO.try(Listener, TCP.listen("127.0.0.1", 8080))   # unwrap or exit with the error
s : Socket <- IO.pass(Socket, r)                                   # lift a Result already in hand
IO.die(U32, 2, "bad input")                                        # exit with your own code and message
IO.exit(0)                                                         # exit
```

**(sketch from GUIDE, `base.bend` signatures)** Impossible branches are closed by an empty `match` on an `Empty` value or `Empty.absurd(A, e)`. Out of memory, an unbalanced array and a share count past 2^24−1 are fail-stops, never recoverable. Assertions are laws (§15); there is no runtime `assert`.

## 11. Effects, async and concurrency

```python
# pure parallelism
a b = sum(l) sum(r)            # parallel let: fork both calls, join
pow2!(20n)                     # bang: this call and its parallel lets run on the GPU

# IO concurrency (one event loop, like Node.js)
chan : Chan(String) <- IO.fork(String, greet(name))   # start a computation, get its result channel
text : String <- IO.join(String, chan)                # wait for it
IO.spawn(Unit, http_talk(s))                          # fire and forget
r : Maybe<A> <- IO.within(A, 500, act)                # race a deadline; the action keeps running
IO.sleep(1000)
# underneath: Chan.new, Chan.send, Chan.recv, Chan.close

# a foreign effect: a def whose body is one import per backend
def Clock.now() -> IO(U32):
  import "./clock.c"
  import "./clock.js"
```

**(sketch from GUIDE "Parallelism" and "IO and Concurrency", `effects.md`)** `IO(A)` is a library type (a continuation over `IO.OP`), so effects have no dedicated syntax beyond `do` and foreign imports.

| Construct | Bend 2 |
| --- | --- |
| Algebraic effects, handlers, effect rows | None |
| `async`/`await`, generators, coroutines | None |
| Actors, `select` | None; `Chan` plus `IO.within` |
| Cancellation | None: "the losing effect still runs to its end" (WONTFIX) |
| Resource scopes | None; handles are closed by an effect that consumes them |

## 12. Ownership and memory syntax

```python
def f(-A: Type, x: A, +y: Nat) -> A:   # -: erased (&0)   plain: affine (&1)   +: copyable (&2)
case Circle{+r}:                       # + on a pattern binder makes a field reusable (2.0.8)
+x = v                                 # + on a let
+x => e                                # + on a lambda binder
+n : U32 <- act                        # + on a do binder
~f: U32 -> U32                         # template: a compile-time, closed argument (§14)
Kind(a)  Type  Data  a <&> b           # kinds carry copyability; a <&> b is the meet
+List<U32>                             # the copyable instance of a quantity-polymorphic type
```

| Concept | Bend 2 syntax |
| --- | --- |
| Move | Implicit: every use of an affine binder is a move; a second use is an error, `f (consumed more than once)` |
| Copy | `+` on the binder, only at kind `Data`; the compiler adds reference counts where needed |
| Borrow | No syntax: the compiler infers borrows for arguments a callee only reads |
| Lifetimes, regions, reference types, pointers | None |
| Allocation | Implicit in constructor application (`Node{l, r}`); `[v : T*n]` allocates an array |
| Deallocation | Implicit: a `match` frees the node it opens; an unused affine value is dropped |
| In-place mutation | `a[i] <- v` on `Array<U32>`; `Array.set`, `Array.swap`, `Array.get` for other element types |
| Unsafe | `@unsafe def` / `def f?` (no `unsafe` blocks); `@unsafe` Base defs `Array.fork`, `Array.join`, `Array.get_unchecked` |

Arrays thread through every read: `a[5]` returns `Array<U32> & U32`, and a read of a non-`Data` element needs `Array.swap` **(real, GUIDE)**. See [memory](memory.md) for what each mark compiles to.

## 13. Modules and visibility

```python
import Base                                  # the prelude (the empty namespace)
import ./math.bend as M                      # a local file; its defs are M.x
import ../shared/util.bend as U              # relative paths may climb (stays inside the project)
import 0x<hash>/main.bend as P               # a hub package by content hash
import bend-tensors@0.0.0.1/bend_tensors.bend as T   # a hub package by name@version (since 2.0.26)
```

**(sketch from GUIDE "Modules", CHANGELOG 2.0.26/2.0.39; `<hash>` stands for a real hash)** `Import ::= "import" "Base" | "import" Path "as" Name` (Path ends in `.bend`). A module is a file; its namespace is its real path without `.bend`. Module path segments are plain names (letters, digits, `_`, `-`, no digit first); `math.extra.bend` is refused. The alias is local to the importing file.

| Topic | Bend 2 |
| --- | --- |
| Exports | Everything top-level; no `export`, `pub`, `private` |
| Namespaces | Dotted names (`U32.show`, `Spec.LE`) are just names; an alias prefix resolves to the aliased file |
| Filling across modules | `def Laws.name(..)` fills a law declared in the file aliased `Laws` |
| Packages | `bend main.bend --publish [name@version]` uploads a file and its imports; versions are four numbers; a `LICENSE` beside the file is included |
| Selective imports, re-exports, wildcard imports | None |

## 14. Metaprogramming syntax

```python
def twice(~f: U32 -> U32, x: U32) -> U32:     # ~ heads the telescope: a template
  f(f(x))

twice(~(x => (x + 1 : U32)), 40)              # a closed argument, substituted at compile time
twice(~inc, 1)                                # a top-level def as the argument
app!(~inc, 3n)                                # a template call may also offload

def List.map(~A: Type, ~B: Type, ~f: A -> B, xs: List<A>) -> List<B>:   # (real, base.bend)
  match xs:
    case Nil{}:
      Nil{}
    case h <> t:
      f(h) <> List.map(~A, ~B, ~f, t)

law twice:                                    # a law may take ~ parameters (2.0.17)
  for ~f: Nat -> Nat
  for x: Nat
  Nat
```

**(sketch from GUIDE "Templates", `tests/comptime/{law,offload}.bend`)** Rules: `~` binders come first; a `~` argument must be closed (top-level names only, no caller locals); each distinct argument tree mints an instance `T~n`; the body is checked once against opaque parameters; a template may call only templates above it; a template cannot be foreign; self-instantiation stops at 64 levels.

| Construct | Bend 2 |
| --- | --- |
| Macros, quote/splice, syntax objects | None ("no macros beyond compile-time templates") |
| Attributes / decorators / pragmas | `@unsafe` only ("the one decorator", `parse_book`) |
| Compile-time evaluation | A `main` that returns a value (not `IO`) is normalized by the checker and printed; any `{==}` proof forces evaluation |
| Derive, reflection | None |
| Overloading sugar | Operators by the `: T` namespace; `do M<..>` by the name `M` |

## 15. Specification and proof syntax

```python
law add_zero:                         # a claim: a name and a type
  for x: Nat                          # a universally quantified parameter (also for -x, for +x, for ~k)
  {Nat.add(x, 0n) == x : Nat}         # the claim (a type)

def add_zero(x):                      # the proof: a def of the same name, bare parameters
  match x:
    case 0n:
      {==}                            # reflexivity
    case 1n+p:
      %add_zero(p) : {1n+Nat.add(p, 0n) == 1n+_ : Nat}   # rewrite: _ marks the hole in the goal
      {==}

law q: Quant                          # a law may sit on one line
```

**(real, GUIDE "Laws and Proofs")** The law grammar, verbatim from `bend.ts`:

```
Clause ::= ("for" (Quant | "~") | "exs") Name ":" Term ("where" Term)?
Law    ::= "law" Name ":" [Clause] Body
```

More forms:

```python
law page_after_blank:
  for +page: String
  exs head: String                       # a witness: the proof returns (head, proof)
  {head ++ ("\r\n\r\n" ++ page) == Srv.http_response(page) : String}

law sorted_pos:
  for xs: List<&2, Nat> where Spec.Sorted(xs)   # side condition: xs becomes (xs, proof)
  ...

law you_cant_win:
  for moves: List<Game.Move>
  board = Game.replay(Game.start(), moves)      # a law body is a Body: lets allowed (README)
  {Game.is_won(board) == False{} : Bool}

%e : P; rest                  # rewrite with e : {a == b : T}; ";" or a newline before the rest
%E@eq : {TE.lit(_, TE.eval(_, TE.Num{n, E})) == TE.opt(_, TE.Num{n, E}) : TE.Expr<_>}
                              # named rewrite: E names the equation inside the motive
?goal                         # a hole: fails, and prints the goal and context
?TODO                         # an open hole: checks anywhere, marks the book incomplete
match e:                      # no arms: e : Empty closes the branch
{a != b : T}                  # negation
Equal.sym(A, a, b, e)  Equal.trans(..)  Equal.cong(A, B, f, a, b, e)   # Base lemmas
```

**(sketch; the `%E@eq` line is real from `demos/proof_typed_eval/PROOF.bend`, `exs` from `demos/io_http_server/LAWS.bend`, `you_cant_win` from README)** Rewrite grammar: `Rwt ::= "%" (Name "@")? Term ":" Term ";"? Body`. A recursive call in a proof is the induction hypothesis. A dependent type is a def returning `Type`: `def LE(a: Nat, b: Nat) -> Data:`.

| Construct | Bend 2 |
| --- | --- |
| Pre/postconditions, invariants, refinements | None as syntax; stated as laws or as dependent types |
| Tactics, proof search, SMT | None |
| Ghost code | Erased (`-`) parameters, lets and fields, and every type position, are "dead" |
| Termination | Implicit check on every safe def: left-to-right descent; `@unsafe`/`def f?` opts out |
| Tests | No test syntax or framework; laws over closed terms act as unit tests (`law refl: {U32.add(1, 2) == 3 : U32}` then `def refl(): {==}`) |

Commands: `bend PROOF.bend` (the gate), `bend PROOF.bend --verdict` (recheck in the Lean-proved kernel), `bend PROOF.bend -o PROOF.bendtt` (write the kernel's input), `bend file.bend --check-only`.

## 16. Foreign interface

```python
def IO.print(text: String) -> IO(Unit):      # a foreign def: no body, one import per backend
  import "./effs/print.c"
  import "./effs/print.js"
```

**(real, `base.bend`)** Paths end in `.c` or `.js`; the host function is named after the def, lowercased, dots to underscores. On the C side an effect registers itself:

```c
Term clock_now_run(Env e, Term* f, IoWork* w) {
  return (Term)(uint32_t)(io_tick() / 1000000ull);
}
static void __attribute__((constructor)) clock_now_use(void) {
  io_eff(CID(Clock.now), clock_now_run);
}
```

**(real, `guide/EFFECTS.md`)** JS effects register with `io_eff(CID(Name), run, need)` since 2.0.28. Only the event loop runs foreign code; proofs that depend on a foreign def fail the gate. In the other direction, JavaScript may `import Game from "./game.bend"` (with `bend2/main.ts` preloaded) or import the `.mjs` that `-o game.mjs` writes, and call every non-IO def, with constructors as `{$: "Name", field: value}`. There is no general C FFI (no `extern` calls from pure code).

## 17. Language-specific forms

### The LAWS / SPEC / PROOF file convention

```python
# LAWS.bend   (human-owned: claims only)
import Base
import ./main.bend as Sort
import ./SPEC.bend as Spec

law sort_sorted:
  for +xs: List<&2, Nat>
  Spec.Sorted(Sort.sort(xs))

# PROOF.bend  (AI-owned: must import LAWS.bend if one sits beside it)
import Base
import ./main.bend as Sort
import ./LAWS.bend as Laws

def Laws.sort_sorted(xs):
  ...
```

**(real, `demos/proof_insertion_sort/{LAWS,PROOF}.bend`, abridged)** A convention the tool partly enforces, not syntax; see [verification](verification.md#the-lawsbend--proofbend-workflow).

### Graphics apps

```python
App.run(~U32, ~App{+s => (s, Pix{s}), tick}, "Hello", 256, 256, 0)   # a record of functions as a template
```

**(real, GUIDE)** An `Image` is a quadtree, `Pix{color}` or `Qua{tl, tr, bl, br}`.

### The command line

```bash
bend file.bend                 # check, then run main (IO compiled to JS; a value normalized)
bend file.bend -o file         # native binary (clang 14+, 19+ with !)
bend file.bend -o file.c | file.js | f.mjs
bend file.bend --verdict | --check-only | --publish [name@version]
bend page.html -o dist         # bundle a page that imports .bend files
./file +RTS --threads 8 --gpu 4GB -RTS
bend guide | bend base [Name] | bend version | bend update
```

## 18. A complete file

**(sketch: composed from documented forms and Base signatures; not compiled)**

```python
# stats.bend: a tiny statistics module with one proved law.
import Base
import ./fmt.bend as Fmt                       # a local module (hypothetical)

# a sample is a copyable record of a count and a total
type Stat is Data:
  Stat{count: Nat, total: U32}

# fold a list of readings into a Stat; the list shrinks first
def tally(xs: List<U32>, acc: Stat) -> Stat:
  match xs:
    case Nil{}:
      acc
    case h <> t:
      match acc:
        case Stat{n, s}:
          tally(t, Stat{1n+n, (s + h : U32)})

# apply a closed function to every reading, via a template
def scale(~f: U32 -> U32, xs: List<U32>) -> List<U32>:
  List.map(~U32, ~U32, ~f, xs)

def double(x: U32) -> U32:
  (x * 2 : U32)

# branch on a comparison: there is no if
def label(hit: Bool) -> String:
  match hit:
    case True{}:
      "high"
    case False{}:
      "low"

# a match takes parameters only, so results of a let go to a helper
def add_totals(x: Stat, y: Stat) -> U32:
  match x y:
    case Stat{n, s} Stat{m, t}:
      (s + t : U32)

# two halves tallied in parallel; each half is its own task
def total2(a: List<U32>, b: List<U32>) -> U32:
  x y = tally(a, Stat{0n, 0}) tally(b, Stat{0n, 0})
  add_totals(x, y)

# LAW: tallying the empty list changes nothing
law tally_nil:
  for +acc: Stat
  {tally([], acc) == acc : Stat}

def tally_nil(acc):
  {==}

def main() -> IO(Unit):
  do IO<Unit>:
    args : List<String> <- IO.args()           # unused: an affine value may be dropped
    xs : List<U32> = scale(~double, [3, 9, 4])
    +t : U32 = total2(xs, [1, 2])              # + : t is read twice below
    IO.print("total " ++ U32.show(t))
    IO.print(label((t > 20 : U32)))
    return Unit{}
```

Doubts: whether the nested `match acc:` after `match xs:` is accepted as written (`acc` is a parameter matched after the first scrutinee, which follows binder order), whether `List.map`'s instance accepts `~U32, ~U32` exactly so, whether the list literals check against `List<U32>` from the signature alone, and whether `Fmt` is needed at all (it is unused, to show the import form).

## 19. Syntax that changed recently or is unstable

| Version | Change |
| --- | --- |
| 2.0.0 (2026-09-17) | First release; "Bend 1 programs and HVM do not carry over". Test comments record forms dropped from an internal predecessor they call "bend3": `if`/`elif` (applied lambda-match, now banned), unicode `λ` and `∀`, `\x.f` lambdas, hex literals, `Name { .. }` and `Name : Data { .. }` datatypes, `! x = v;` statements, namespaced constructors (`Nat.Succ{..}`), dotted float operators (`+.`), GADT result annotations |
| 2.0.7 | A `Nat` literal past `256n` is `U32.to_nat(n)` underneath |
| 2.0.8 | `+` on a pattern field is a quantity mark |
| 2.0.16–2.0.17 | **Breaking:** an operator takes its type only from the `( .. : T)` around its own expression; a bare operator is no longer read as `Nat`. Templates are definitions checked once; laws may take `~`; a call may omit `~`; `~` binders must lead |
| 2.0.20 | An erased let binds erased names only (`-y +z = a b` refused) |
| 2.0.22 | Typed let `x : T = v`; a let with a pattern takes no type |
| 2.0.26 | `import <name>@<version>/file.bend as P` |
| 2.0.27 | `def f?(..)` sugar for `@unsafe def f(..)`; `@unsafe` defs may call defs below; datatypes may name each other in any order |
| 2.0.28 | Names are words joined by dots; a file's namespace is its real path |
| 2.0.40 | `Array.get_unchecked` (`@unsafe`) |
| Planned (README, HN) | Generalized `a[i]` beyond `Array<U32>` ("will be generalized soon"); U64/I64/F64; codata or coroutines for non-termination; "flexible parallelism"; more targets (Lua, Luau, Python). None has syntax yet |

Unstable by the project's own account: the compiler (and so the lowering of every sugar) is young and largely AI-written; the formatter (`tools/bend-fmt-lsp`) still receives fixes for glued `<`, `%` gaps and quantity prefixes (2.0.41).

### What could not be verified

- A literal newline inside a string literal (the lexer appears to accept it; no test).
- Whether `@+x: A -> B` is ever used (the parser reads a quantity after `@`; no test or doc shows `+`).
- The exact acceptance of every sketch above; nothing here was run.

---

# Part II: Bend 1 (on HVM2), for contrast

Bend 1 (HigherOrderCO/Bend, now `HigherOrderCO/Bend1`; launched May 2024, last release 0.2.38 on 2025-02-23) compiled to HVM2 interaction combinators. It shares the name and the Python look, not the grammar. Checked against [Bend1 `docs/syntax.md`](https://github.com/HigherOrderCO/Bend1/blob/main/docs/syntax.md) and its GUIDE.

## Two surface syntaxes in one file

```python
object Point { x, y }                     # "imp": Python-like statements

type MyTree = (Node ~left ~right) | (Leaf value)   # "fun": ML/Haskell-like equations

type Bool:
  True
  False

#{
  The identity function. (a block comment, Bend 1 only)
#}
def identity(x):
  return x

main =
  let result = (identity 41)
  (+ result 1)                            # fun syntax: Lisp-style prefix application
```

**(real, Bend1 `docs/syntax.md`)**

## What differed, construct by construct

| Area | Bend 1 | Bend 2 |
| --- | --- | --- |
| Types | Untyped at launch; later an optional Hindley–Milner checker (`Any`, `checked`/`unchecked` defs) | Dependent types, every def annotated |
| Comments | `#` and `#{ .. #}` | `#` only |
| Names | `[A-Za-z0-9_.-/]+`, so `x-3` is one name; constructors `Type/Ctr` | Words joined by dots; bare constructors |
| Datatypes | `type Tree(T): Node { value: T, ~left: Tree(T) }`; `~` marks a recursive field for `fold`; `object` for one constructor | `type Tree is Type:` with a kind; `~` means a template parameter |
| Functions | `def f(x): return x` (statements, mandatory `return`), or equations `f (Some v) = ...`; local `def` | `def f(x: A) -> B:` then a body ending in a term |
| Lambdas | `lambda x: x`, `λx x`, `@x x`; unscoped `λ$x $x` | `x => e` |
| Control flow | `if`/`elif`/`else` on `u24`, `switch x = n:`, `match x = v:` with `x.field` access, `fold`, `bend`/`when`/`fork`, `with M:` blocks, `open Point: p` | `match` only, on parameters; recursion; `do M<..>:` |
| Numbers | `u24`, `i24`, `f24`; hex and binary (`0xA.A`); symbols `` `hi` `` | `Nat`, `U32`, `F32`; decimal only |
| Operators | Infix `+ - * / % ** == != < > & \| ^ << >>` with no type annotation; in-place `+=`, `@=` | `( .. : T)`-namespaced; `==` only in types |
| Collections | Lists, `[x+1 for x in xs if c]` comprehensions, map literals `{0: 4}` with `x[0] = 5`, tree literals `![a, b]` | Lists, tuples, arrays; no comprehensions or map literals |
| Interaction-net forms | Superpositions `{a b}`, duplications `let {a b} = v`, eraser `*`, `use x = ..` (inline copy) | None |
| Effects | `with IO:` blocks (monadic bind needing `undefer`) | `do IO<..>:` |
| Imports | `from path import name`, `import path/name` | `import ./file.bend as M` |
| Parallelism | Implicit: any independent subterms; `bend`/`fork` loops build parallel trees | Explicit: parallel lets and `f!(..)` |

The idiomatic Bend 1 parallel loop **(real, Bend 1 GUIDE via [runtime](runtime.md#bend-1-on-hvm2))**:

```python
def main() -> u24:
  bend d = 0, i = 0:
    when d < 28:
      sum = fork(d+1, i*2+0) + fork(d+1, i*2+1)
    else:
      sum = i
  return sum
```

The same idea in Bend 2 is a parallel let in a recursive def (`pow2` in the [overview](overview.md#parallelism-is-two-marks-a-parallel-let-and-a-bang)). Bend 1's duplication semantics also produced the dup-of-dup hazard (a lambda that duplicates its variable, itself duplicated by `map`, gave wrong results); Bend 2's affine closures make that program unwritable ([memory: the HVM lineage](memory.md#the-dup-of-dup--label-collision-hazard)).

## Sources

- `bend2/bend.ts` header (SYNTAX, SUGARS, Do-Notation, THEORY) and parser (`KEYWORDS`, `ESCAPES`, `char_is_head`/`char_is_name`, `parse_skip`, `parse_term_base`, `INFIX`, `parse_term_ops`, `parse_term_num`, `parse_term_do_stmt`, `parse_body`, `parse_tele`, `parse_def`, `parse_book`), the "Flatten" comment: https://github.com/bendlang/bend/blob/main/bend2/bend.ts
- Guide, including its "Syntax Reference": https://github.com/bendlang/bend/blob/main/guide/GUIDE.md
- Effects guide: https://github.com/bendlang/bend/blob/main/guide/EFFECTS.md
- README (examples, Limitations): https://github.com/bendlang/bend/blob/main/README.md
- CHANGELOG 2.0.0–2.0.41: https://github.com/bendlang/bend/blob/main/CHANGELOG.md
- Base library: https://github.com/bendlang/bend/blob/main/bend2/base.bend
- Parser tests: https://github.com/bendlang/bend/tree/main/tests/parse (read: `adjacent_application`, `array_literal`, `bitwise_dot_operators`, `brace_term_forms`, `chain_old_spellings_000/001`, `cons_plus_pattern`, `contextual_keyword`, `ctor_result_arrow`, `datatype_no_is`, `dead_lambda_syntax`, `decl_name_words`, `do_head_sugar`, `do_step_lines`, `elif_alignment`, `empty_datatype`, `float_exponent`, `float_special_literals`, `fork_arity_cap_000`, `gadt_result_annotation_000`, `hex_no_digits`, `if_no_else`, `if_statement_only`, `invalid_string_escape`, `legacy_*`, `let_in_argument`, `list_literal_sugar`, `logical_operator_strict`, `nat_plus_u32`, `op_let`, `operator_precedence`, `plus_binder_lambda_do`, `prefix_operator_dead`, `qualified_constructor`, `quant_zero_literal`, `reserved_*`, `sigma_type_bracket`, `string_char_sugar`, `string_pattern_sugar`, `tab_character`, `typed_let_sugar`, `unicode_*`, `uppercase_binder`, `wildcard_repeat`)
- Other tests: `tests/comptime/{no_tilde,law,offload,fold}.bend`, `tests/reg/match_pointfree.bend`, `tests/halt/size_change_accept.bend`, `tests/grade/reject_leak.bend`, `gates/test.ts`
- Demos: `demos/{pure_par_sum,io_http_server,proof_insertion_sort,proof_typed_eval}/*.bend`
- Bend 1: https://github.com/HigherOrderCO/Bend1/blob/main/docs/syntax.md , https://github.com/HigherOrderCO/Bend1/blob/main/docs/type-checking.md , https://github.com/HigherOrderCO/Bend1/blob/main/docs/imports.md , CHANGELOG (0.2.38, 2025-02-23)
- All read from shallow clones at `bendlang/bend` `6dda209` (2026-12-18) and `HigherOrderCO/Bend1` `8144536` (2026-07-07).
