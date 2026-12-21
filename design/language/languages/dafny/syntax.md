# Dafny: syntax

Describes Dafny **4.11.0** (2025-08-25, the current release on 2026-12-20), plus forms that exist only on `master` at commit `44eac13` (2026-12-21), each marked **(master, unreleased)**.
Checked against the Reference Manual in the repo (`docs/DafnyRef/*.md`, published at <https://dafny.org/latest/DafnyRef/DafnyRef>), its grammar chapter ([§17 Dafny Grammar](https://dafny.org/latest/DafnyRef/DafnyRef#sec-grammar-details)), and the Coco/R source grammar [`Source/DafnyCore/Dafny.atg`](https://github.com/dafny-lang/dafny/blob/master/Source/DafnyCore/Dafny.atg).

Blocks are **(real)** when copied from the Reference Manual or Online Tutorial (section given), **(sketch)** when composed for this page from documented forms, and individual forms are marked **(unverified)** where the grammar accepts them but no documentation was found. Section numbers (§) refer to the Reference Manual. Inside code blocks `...` marks elided code, except in §13 and §19, where it is Dafny's refinement token. Back to the [overview](overview.md); the semantics behind each form is on [type-system](type-system.md), [verification](verification.md), [effects](effects.md) and [memory](memory.md).

---

## 1. Lexical structure

### Comments

```dafny
// line comment
/* block comment
   /* block comments NEST, unlike C */
   still inside the outer comment
*/
/** doc comment: attached to the next declaration */
const c0: int := 8 // a trailing // comment after a declaration is also its doc comment
```
**(sketch, §2.4–2.5)** Doc comments may sit before a declaration (`/**`), between a declaration and its body, or at the end of it; `dafny doc` and the IDE render them as Markdown. Nesting is purely lexical: a `*/` inside a string or a `//` comment still closes the block.

### Identifiers

```dafny
x   x1   my_var   x'   x''   Cons?   'T   _      // letters, digits, _ ' ? ; not starting with a digit
```

- Allowed characters: ASCII letters, digits, `_`, `'` (prime, as in `x'`), `?` (as in the discriminator `Cons?`). No Unicode letters in identifiers.
- User-declared names may not start with `_`; a lone `_` is the *wild identifier* (a fresh, unusable name) in patterns, lambda parameters, quantifiers, `var` and `for` loops.
- Member names may be digit sequences: tuple fields `.0`, `.1`; datatype destructors like `42`.
- A run of identifier characters is always one token: `assert56` is an identifier, `ifb!=0` starts with the identifier `ifb`.

### Whitespace, layout, semicolons

Whitespace is insignificant except to separate alphanumeric tokens. There is no indentation sensitivity.

```dafny
method M() {
  var x := 1;          // statements end in ; or }
  x := x + 1;
}                      // declarations (method, class, function...) start with a keyword, no trailing ;
const k := 3           // module-level const: no ; ("deprecated style: a semi-colon is not needed here")
```
**(sketch)** The only non-ASCII text allowed is inside comments, character and string literals (§2.1).

### Keywords

Reserved words (cannot be identifiers), from §17.1.2 plus the tokens in `Dafny.atg` at `44eac13`:

```text
abstract  allocated  as  assert  assigned  assume
bool  break  by
calc  case  char  class  codatatype  const  constructor  continue
datatype  decreases
else  ensures  exists  expect  export  extends
false  for  forall  fresh  function
ghost
if  imap  import  in  include  int  invariant  is  iset  iterator
label  lemma
map  match  method  modifies  modify  module  multiset
nameonly  nat  new  newtype  nonincreases  null
object  object?  old  opened  ORDINAL
predicate  print  provides
reads  real  refines  replaceable  replaces  requires  return  returns  reveals
seq  set  static  string
then  this  trait  true  twostate  type
unchanged
var
while  witness
yield  yields
inductive  copredicate  colemma      (deprecated spellings of least/greatest, see §19)
array  array2  array3 ...   array?  array2? ...      (array0 and array1 are ordinary identifiers)
bv0  bv1  bv2 ...                                   (no leading zeros: bv02 is an identifier)
```

Contextual (usable as identifiers elsewhere):

```text
least  greatest      before `predicate` / `lemma` (extreme predicates and lemmas)
older                modifier on predicate parameters
to  downto           in `for` loops; `to` also in `decreases to`
opaque               modifier; using it as an identifier is deprecated ("will soon become a reserved word")
hide  reveal         statements; accepted as identifiers by the grammar (the manual lists reveal as reserved)
fp32  fp64           types (master, unreleased); identifiers for static access such as fp64.NaN
field  locals        only with the hidden --referrers option
```

## 2. Literals

```dafny
// booleans and null
true  false  null

// integers: decimal or hex (lower-case x), _ between digits; no suffixes, no octal/binary
0   13   1985   1_000_000   0x7c1   0xFFFF_FFFF   0_12_345_6789
-12                        // a negative literal is unary minus applied to a literal

// reals (exact rationals): decimal point required, or an exponent
1.0   1609.344   0.000_000_000_1
1.23e5   123e-2   5e10     // scientific notation, lower-case e, no '+' in exponent    (since 4.11)
1.   .5   .25e-3           // trailing-dot and leading-dot shorthand                     (since 4.11)

// approximate floating-point literals                                    (master, unreleased)
var a: fp64 := ~0.1;       // ~ acknowledges rounding; ~-0.1, never -~0.1
var b: fp64 := 0.5;        // exactly representable: no ~

// bit-vectors: integer literals converted by context
const i: bv8 := 195
const m := (194 as bv8) | (7 as bv8)

// characters (Unicode scalar values by default in Dafny 4)
'D'   '\''   '"'   '\\'   '\0'   '\n'   '\r'   '\t'
'\U{1F680}'   '\U{1_F680}'  // 1–6 hex digits, no surrogates (--unicode-char:true, the default)
'\u00E9'                    // UTF-16 code unit form, only with --unicode-char:false

// strings: string is seq<char>
"say \"yes\""               // standard form: same escapes as chars
@"C:\tmp.txt"               // verbatim: backslash is literal, "" is a quote, may span lines
@"line one
line two"

// unit and tuples (no 1-tuples)
()   (1, true)   (1, ghost 2)  // a ghost tuple component
```
**(sketch, §2.6, §5.2, §5.5.3.5, §5.13)**

Collection displays (all immutable values):

```dafny
[]   [1, 2, 3]                      // seq<int>
seq(5, i => i * i)                  // seq of length 5 built from a function of the index
{}   {2, 7, 5, 3}                   // set<int>
iset{1, 2, 3}                       // possibly-infinite set (ghost unless finite use)
multiset{1, 1, 2}   multiset(s)     // multiset display; conversion from a set or seq
map[]   map[1 := "a", 2 := "b"]     // map<int, string>
imap[1 := "a"]                      // possibly-infinite map
new int[5]   new int[][2, 3, 5]   new int[5](i => i * i)   new real[640, 480]   // arrays (heap objects, not literals)
```
**(sketch, §9.16, §9.28–9.30)** There are no range literals, regex literals, byte-string literals, symbols, or unit-of-measure literals; ranges appear only in slices (`s[lo..hi]`), `for` loops and quantifier domains.

## 3. Bindings and declarations

```dafny
var x := 5;                    // local, mutable, type inferred
var y: int;                    // declared, assigned later (definite-assignment checked)
var a, b := 1, 2;              // several at once (types given per variable: `var a, b: int` types only b)
var p, q: int, r: bool;        // individual types
ghost var g := 0;              // ghost: erased, specification only
x, y := y, x;                  // parallel (simultaneous) assignment
x := *;                        // havoc: any value of the type
var z :| z > 0 && z < 10;      // assign-such-that: any value satisfying the predicate (must be proved to exist)
var w :| assume w in S;        // ... without proving existence
var (u, v) := (1, 2);          // tuple destructuring
var Cons(h, t) := list;        // constructor destructuring (must be provably that constructor)
var r :- Compute();            // assign-or-return-failure (see §10)

const N := 47                  // module-level or class constant, immutable
const M: int                   // constant without value: abstract, or assigned in constructors
static const S := 1            // inside a class
opaque const Secret := 42      // value hidden from the verifier until `reveal Secret;`
```
**(sketch, §6.2, §8.5, §8.7)**

Scoping: a `var` statement's scope runs to the end of its block; `var x := e; body` inside an *expression* is a let-binding whose scope is `body` only (§9.31.7). Shadowing of outer locals is allowed; `--warn-shadowing` warns. Fields are reached unqualified inside a class; a local with the same name shadows the field (`this.x` still reaches it).

## 4. Functions

Four callable kinds: `function` (pure expression, callable in specs and code), `predicate` (a `bool` function), `method` (statements, effects), `lemma` (ghost method whose postcondition is a theorem).

```dafny
// functions: body is a single expression in braces
function Square(x: int): int { x * x }
function Abs(x: int): (r: int)                 // named result, usable in ensures
  ensures r >= 0
{ if x < 0 then -x else x }
ghost function Spec(n: nat): nat { n }        // spec-only (Dafny 4: plain `function` is compiled)
predicate Even(n: int) { n % 2 == 0 }         // parentheses required even with no parameters (since 4.5)
static function Zero(): int { 0 }             // in a class: no receiver
function F(x: int): int requires x > 0        // body-less: abstract, axiomatized by ensures (needs {:axiom} to compile)

// function with a compiled implementation proved equal
function Fib(n: nat): nat {
  if n < 2 then n else Fib(n - 2) + Fib(n - 1)
} by method {
  var x, y := 0, 1;
  for i := 0 to n invariant x == Fib(i) && y == Fib(i + 1) { x, y := y, x + y; }
  return x;
}

// methods: in-parameters, named out-parameters
method Swap(x: int, y: int) returns (a: int, b: int) {
  a, b := y, x;                 // assign out-parameters...
  return y, x;                  // ...or return values for all of them
}
method Log(s: string) { print s, "\n"; }      // no out-parameters

// lemmas
lemma Commute(a: int, b: int) ensures a + b == b + a { }
```
**(sketch; `Fib` real, §6.4.3)**

Parameters:

```dafny
function f(x: int, y: int := 10): int { x + y }     // default value: f(1) == f(1, 10)
function ff(x: int, nameonly y: int): int { x + y } // y must be passed by name
var k := f(y := 10, x := 2);                         // named arguments, after positional ones
method M(ghost g: int, x: int) returns (ghost r: int, s: int)   // ghost parameters/results
twostate lemma L(c: Cell, new d: Cell)                // `new`: allocated after the old state
predicate Reach(x: Node, older y: Node, S: set<Node>) // `older`: allocatedness follows from the others
```
**(sketch, §6.5, §6.3.4, §6.4.6)** There are no variadic parameters, implicit parameters, overloading, or currying of declared functions.

Calls:

```dafny
var r := Square(3);            // function call: an expression
var a, b := Swap(1, 2);        // method call: only as a statement right-hand side
Log("hi");                     // method with no outputs
var v := M2(1/3) by { ProveP(); }   // call whose precondition proof is isolated in `by` (since 4.8)
L(n); 50 / Fact(n)             // lemma call as a prefix of an expression (S; E)
```
**(sketch, §8.5, §9.1)**

Lambdas and function values:

```dafny
x => x + 1                                  // single untyped parameter, no parens
_ => true
(x, y) => x * y
(x: int, b: bool) => if b then x else -x
x requires x != 0 => 100 / x                // lambda with a precondition
x reads a => x + a[0]                       // lambda that reads the heap
() => 42
var f: int -> int := Square;                // a named function as a value
var g := f(3);                              // application
f.requires(3)   f.reads(3)                  // ghost: precondition and read set of any function value
```
**(sketch, §9.13, §7.1.5)** Lambdas capture values, cannot modify memory, cannot be recursive and have no `ensures`. Methods are not values. There is no partial-application or pipeline operator; operators are not first-class.

Recursion: any function, method or lemma may be directly or mutually recursive; termination is proved with a `decreases` clause (guessed when absent, §15). `{:tailrecursion}` asks the compiler to turn self-tail-calls into loops (§11.2.17).

## 5. Types

```dafny
// annotations
var x: int;   function F(s: seq<int>): set<int>   const t: (int, bool) := (1, true)

// primitive types
bool   char   int   nat   real   ORDINAL
bv0  bv1  bv8  bv32  bv64  bv128 ...        // unsigned bit-vectors of any width
fp32  fp64                                  // IEEE floats (master, unreleased)
string                                      // = seq<char>

// collections (immutable values)
seq<T>   set<T>   iset<T>   multiset<T>   map<K, V>   imap<K, V>

// tuples and unit
()   (int, bool)   (int, ghost int)

// reference types: non-null by default, `?` adds null
C   C?   object   object?   array<T>   array?<T>   array2<T>   array3<T> ...

// function (arrow) types, three nested kinds
int -> int                 // total, reads nothing
int --> int                // may have a precondition, reads nothing
int ~> int                 // may have a precondition and read the heap
(int, bool) -> real   () -> int   ((int, int)) -> int   // a single tuple argument needs double parens

// generics
seq<T>   map<string, seq<int>>   Option<T>
```
**(sketch, §5)**

Type declarations that stand for other types:

```dafny
type Index = int                                   // synonym
type Pair<A> = (A, A)                              // generic synonym
type Pos = i: int | i > 0 witness 1                // subset type with a witness of inhabitation
type Big = n: nat | n > 1000 ghost witness 10000   // witness usable only by the verifier
type Empty = n: nat | n < 0 witness *              // possibly empty type
type NonEmpty<T> = s: seq<T> | |s| > 0 witness *
newtype int32 = x | -0x8000_0000 <= x < 0x8000_0000   // distinct numeric type, own operations
newtype Byte = x: int | 0 <= x < 256 { function Double(): int { this as int * 2 } }   // with members
newtype Flag = bool                                // newtype over bool/char/bv/seq/set/map (4.5–4.7; default on master)
type T                                             // abstract (opaque) type
type T(==, 0)                                      // abstract type with characteristics
type Q { function ToString(): string }             // abstract type with members
```
**(sketch, §5.6–5.7; `Pos`, `Big`, `Empty` real, §5.6.3)** `nat` is predefined as `type nat = n: int | 0 <= n`; `C` is a subset type of `C?`.

Generics, characteristics, variance:

```dafny
datatype List<T> = Nil | Cons(T, List<T>)
method Find<T(==)>(s: seq<T>, x: T)       // (==): supports equality in compiled code
class Buffer<T(0)> { }                     // (0): auto-initializable (has a default value)
ghost method G<T(00)>()                    // (00): nonempty
predicate P<T(!new)>(f: T -> bool)         // (!new): contains no references
type F<-A, +B> = A -> B                    // variance: + co, - contra, * non-variant (non-strict), ! non-variant (strict)
datatype DT<W extends Trait> = Dt(w: W)    // bound on a type parameter (in the grammar and tests; undocumented, unverified)
```
**(sketch, §5.3)** There are no type classes, higher-kinded types, type families, union/intersection/literal types, or type-level operators. Optionality is the library datatype `Option<T>` (`Std.Wrappers`) or a nullable reference `C?`.

Conversions and tests:

```dafny
x as real   r.Floor   c as int   i as bv8   n as char   e as MyClass   // conversion (`as` proves membership)
e is MyClass   x is Pos                                                // type test (`is` on subset types is ghost unless the constraint is compilable)
```

## 6. Data type declarations

### Inductive and coinductive datatypes

```dafny
datatype Color = Red | Green | Blue                      // enumeration
datatype List<T> = Nil | Cons(head: T, tail: List<T>)    // named destructors
datatype Tree =
  | Leaf                                                 // leading | allowed
  | Node(left: Tree, val: int, right: Tree)
datatype Pair = Pair(0: int, 1: int)                     // digit destructor names
datatype Anon = A(int, bool)                             // nameless constructor parameters
datatype G = G(x: int, ghost proof: int)                 // ghost constructor parameter
datatype Opt<+T> = None | Some(value: T) {               // members: functions, methods, consts
  predicate IsFailure() { this.None? }
  function Get(): T requires this.Some? { value }
  static const Default: Opt<T> := None
}
codatatype Stream<T> = SNil | SCons(head: T, tail: Stream)   // possibly infinite, lazy
datatype Dt extends Parent = Blue | Red                  // datatype extending a trait (see §19)
```
**(sketch, §5.14)** Every datatype gets constructors, discriminators (`Cons?`), destructors (`.head`), functional update (`d.(head := 5)`), structural equality where the components support it, and a well-founded order for termination. Nothing else is derived and derivation is not extensible.

### Classes

```dafny
class Counter extends Resettable, Named {     // a class may extend several traits
  var count: nat                              // mutable field
  ghost var history: seq<nat>                 // ghost field
  const name: string                          // immutable field, set in the constructor
  const step := 1                             // immutable field with a value
  static const Limit := 100

  constructor (n: string)                     // anonymous constructor: new Counter("x")
    ensures count == 0 && name == n
  {
    count := 0;                               // phase 1: initialize fields
    name := n;
    history := [];
    new;                                      // end of phase 1: `this` is now fully usable
    Log();                                    // phase 2
  }
  constructor FromValue(n: string, c: nat) { count := c; name := n; history := []; }   // named: new Counter.FromValue(...)

  method Inc() modifies this ensures count == old(count) + 1 {
    count := count + 1;
    history := history + [count];
  }
  function Get(): nat reads this { count }
  static method Make() returns (c: Counter) { c := new Counter("default"); }
}
```
**(sketch, §5.8, §6.1–6.3)** A class with no constructor is created with `new C` (fields arbitrary) or `new C.Init(args)` (calls an ordinary method `Init`). Classes have no inheritance between each other, only from traits.

### Traits

```dafny
trait Shape extends object {                  // `extends object` makes it a reference trait
  function Width(): real reads this
  method Move(dx: real, dy: real) modifies this       // abstract: no body
  method MoveH(dx: real) modifies this { Move(dx, 0.0); }   // concrete member
}
trait Named { const name: string }            // a trait without `object` ancestry (since the general-traits work)
class Square extends Shape {
  var side: real
  function Width(): real reads this { side }  // implementation must refine the trait's contract
  method Move(dx: real, dy: real) modifies this { }
}
```
**(sketch, §5.9; `Shape` real, §5.9.3)** `new` cannot be applied to a trait except `new object`. Since 4.11 a class may redeclare a method that it inherits with a body.

### Arrays and iterators

```dafny
var a: array<int> := new int[10];
var m: array2<real> := new real[3, 4];
a[0] := 5;   m[1, 2] := 1.0;   var n := a.Length;   var r := m.Length0;   var s: seq<int> := a[..];

iterator Gen(start: int) yields (x: int)       // a coroutine compiled to a class
  yield ensures |xs| <= 10 && x == start + |xs| - 1
{
  var i := 0;
  while i < 10 invariant |xs| == i {
    x := start + i;
    yield;
    i := i + 1;
  }
}
// use: var it := new Gen(30); var more := it.MoveNext(); if more { print it.x; }
```
**(sketch; `Gen` real, §5.11)**

### Modules as types

Abstract modules play the role of signatures; see §13. There are no first-class modules, objects-as-records, or structural records.

## 7. Patterns

Patterns appear in `match` statements and expressions, `var` declarations and let-expressions.

```dafny
match t {
  case Leaf => 0                              // nullary constructor
  case Node(l, v, r) => v                     // constructor with variable patterns
}
match p
case (0, _) => "first is zero"                // tuple pattern, wildcard
case (x, y) => "other"                        // variable binds anything

match n {
  case 0 => "zero"                            // integer literal
  case -1 => "minus one"                      // negated literal allowed in patterns
  case 1 | 2 | 3 => "small"                   // or-pattern (may not bind variables, not nested)
  case N => "the constant N"                  // a name that resolves to a const matches its value
  case _ => "other"
}
match c { case 'a' => 1 case _ => 0 }         // char literal
match s { case "yes" => true case _ => false } // string literal
match o { case Some(Cons(h, _)) => h case _ => 0 }   // nested
match l { case Cons(x: int, _) => x case Nil => 0 }  // typed variable pattern

var Node(l, v, r) := tree;                    // irrefutable destructuring (proved to be a Node)
var (a, b) := pair;
```
**(sketch, §9.31.2)** An identifier in a pattern is a nullary constructor if one exists, else a `const` of the right type, else a new variable. Matches must be exhaustive; cases may overlap and are tried in order. There are no guards on cases, as-patterns, range patterns, list/array patterns, record-field patterns or view patterns; write `if` inside the case or use `.Cons?`/`.head`.

## 8. Expressions and control flow

```dafny
// conditional expression (a ternary): both branches required
if x < 0 then -x else x
if v :| v in S then v else 0           // binding form: picks a witness if one exists (ghost unless bounded)

// match expression: braces optional unless nested or containing lambdas
match l case Nil => 0 case Cons(h, t) => h

// let and let-or-fail expressions
var sq := x * x; sq + sq
var Pair(a, b) := p; a + b
var v :- Parse(s); v + 1               // returns the failure from the whole expression
:- Check(s); 42                        // check without binding (no Extract needed)
var y :| y > x; y                      // let-such-that (must be uniquely determined to compile)

// statement prefixes inside expressions
assert x != 0; 10 / x
reveal F; F(3)
calc { x * 0; == 0; } x
forall i | 0 <= i < n ensures P(i) { L(i); } Q(n)    // since 4.9.1

// quantifiers and comprehensions
forall i :: 0 <= i < |s| ==> s[i] > 0
forall i | 0 <= i < |s| :: s[i] > 0     // range form
forall x <- S :: x > 0                  // domain form: x ranges over a collection
exists k: nat :: k * k == 25
set x | x in S && x > 0                 // set comprehension, body defaults to the variable
set x: nat, y: nat | x < y < 3 :: (x, y)
set x <- S :: x + 1
iset x: nat | x > 100
map x | 0 <= x < 10 :: x * x            // map comprehension
map x | 1 <= x <= 10 :: 2 * x := 3 * x  // key := value form
seq(n, i requires 0 <= i < n => f(i))   // sequence comprehension via a lambda
```
**(sketch, §9.31)** Per-variable ranges (`set x | x < 3, y <- s[x] :: y`) are the default quantifier syntax since Dafny 4.0 (`--quantifier-syntax:4`).

Statements:

```dafny
// blocks and labels
{ var t := x; x := y; y := t; }
label Outer: while ... { ... break Outer; }
label L: { if done { break L; } ... }        // break out of a labelled block

// if
if x < 0 { x := -x; }
if x < 0 { y := 0; } else if x == 0 { y := 1; } else { y := 2; }
if * { print "maybe"; }                      // nondeterministic (ghost)
if v :| v in S { use(v); } else { none(); }  // binding guard
if                                           // guarded alternatives (Dijkstra's if-fi): must be exhaustive
  case x <= y => m := y;
  case y <= x => m := x;

// match
match t {
  case Leaf => r := 0;
  case Node(l, v, rt) =>                     // several statements per case, no braces needed
    var a := Sum(l);
    r := a + v;
}

// loops
while i < n
  invariant 0 <= i <= n
  decreases n - i
{ i := i + 1; }
while * { }                                  // nondeterministic guard
while                                        // guarded alternatives (do-od): stops when no guard holds
  decreases if r >= 0 then r else -r
{
  case r < 0 => r := r + 1;
  case 0 < r => r := r - 1;
}
for i := 0 to n { a[i] := 0; }               // i from 0 up to n-1; i is read-only
for i := n downto 0 { }                      // i from n-1 down to 0
for _ := 0 to 20 { }                         // repeat 20 times
for i := 0 to * invariant i >= 0 decreases * { }   // unbounded: needs decreases * (or an explicit decreases)
while i < n invariant ...                    // body-less loop: verifiable, not compilable

// simultaneous forall statement
forall i | 0 <= i < a.Length { a[i] := 0; }  // parallel assignment to array elements or fields
forall x | P(x) { Lemma(x); }                // call a lemma for all x: establishes forall x :: P(x) ==> Q(x)
forall x | P(x) ensures Q(x) { ... }         // proof form

// jumps
return;   return a, b;
break;   break L;   continue;   continue L;   break break;   break continue;   // `break break` exits two loops
yield;   yield x;                            // iterators only
```
**(sketch, §8)** There is no `do`/`repeat` loop, no `switch` fallthrough, no `goto`, no generator comprehension, no do-notation; `:-` (§10) is the monadic-bind substitute. A `var` followed by an expression rather than a statement is a let-expression.

## 9. Operators

Complete table, loosest to tightest (Reference Manual §9 and grammar §17.2.7). Within a group, different operators do not associate with each other unless stated, so `A && B || C` and `a & b | c` are errors.

| Level | Operators | Meaning | Associativity |
| --- | --- | --- | --- |
| 0 | `S; E` | lemma call / `assert` / `reveal` / `calc` before an expression | right |
| 1 | `<==>` | equivalence | associative |
| 2 | `==>` / `<==` | implication / reverse implication | right / left (cannot mix) |
| 3 | `&&` / `\|\|` | short-circuit and / or (also prefix: `&& A && B`) | associative (cannot mix) |
| 4 | `==` `!=` `<` `<=` `>` `>=` | equality, ordering; also subset/superset on sets and multisets, (proper) prefix on sequences | chaining in one direction: `a <= b < c` |
| 4 | `==#[k]` `!=#[k]` | prefix (dis)equality on codatatypes | |
| 4 | `in` `!in` | membership (`!in` is one token) | |
| 4 | `!!` | disjointness of sets/multisets | chaining: mutual disjointness |
| 4 | `decreases to` / `nonincreases to` | termination order, inside parentheses (since 4.7) | |
| 5 | `<<` `>>` | bit-vector shifts (right operand `int`) | left |
| 6 | `+` `-` | add/subtract; set/multiset union/difference; seq concatenation; map merge (`+`) and key removal (`map - set`) | left |
| 7 | `*` `/` `%` | multiply, Euclidean divide and modulus; set/multiset intersection (`*`) | left |
| 8 | `\|` `&` `^` | bit-wise or / and / xor on bit-vectors | associative (cannot mix) |
| 9 | `as T` `is T` | conversion, type test | left (postfix) |
| 10 | `-` `!` `~` | negation; logical not / bit-wise complement; approximate float literal (master, unreleased) | prefix |
| 11 | primary and suffixes | `f(x)` `a[i]` `s[i := v]` `s[lo..hi]` `s[2:3:]` `d.(f := v)` `x.f` `\|s\|` `old(e)` `fresh(e)` ... | |

```dafny
A <==> B == C <==> D      // parses as A <==> (B == C) <==> D
A ==> B ==> C             // A ==> (B ==> C)
- 5 as nat                // (-5) as nat: unary binds tighter than `as`
a * b as nat              // a * (b as nat)
-2.5.Floor                // -(2.5.Floor): member access binds tighter than unary minus
i + j >> 1                // (i + j) >> 1: + binds tighter than shifts
i * j & 1                 // i * (j & 1): bit-wise ops bind tighter than * (unlike C)
| set x: int :: x | 0x101 |   // ambiguous: write |(set x: int :: x | 0x101)|
```
**(sketch; rules real, §9.2–9.10, §5.2.4)** The manual's operator table also lists `&` and `|` at level 3 as logical connectives; the grammar (§17.2.7.4) accepts only `&&`/`||` there, and `&`/`|` parse at level 8. Operators on `bool` used non-short-circuit are written with `==`/`!=`. User-defined operators, operator overloading and custom notation do not exist; types get members such as `.Floor`, `.RotateLeft(n)`, `.Keys`, `.Values`, `.Items`, `.Length`, `.IsLimit`, `.Offset`.

## 10. Errors

There is no `throw`, `try`, `catch` or `finally`. Errors are values of a *failure-compatible* type, propagated with the "elephant" `:-`.

```dafny
datatype Outcome<T> = Success(value: T) | Failure(error: string) {
  predicate IsFailure() { this.Failure? }                    // required
  function PropagateFailure<U>(): Outcome<U> requires IsFailure() { Failure(this.error) }  // required for early return
  function Extract(): T requires !IsFailure() { this.value } // optional: makes it value-carrying
}

method Caller() returns (r: Outcome<int>, extra: int) {
  var v :- Callee();                // on failure: r := failure.PropagateFailure(); return
  var a, b :- CalleeTwo();          // the callee's FIRST out-parameter is the failure-compatible one
  x :- Callee();                    // update form
  :- Check();                       // no Extract: just propagate
  var w :- expect Callee();         // halt the program on failure (run-time check)
  var z :- assert Callee();         // prove it cannot fail
  var q :- assume Callee();         // assume it does not fail
  return Success(v), 0;
}
```
**(sketch from §8.6; `Outcome` real, §8.6.1)** In expressions, `var x :- E; body` returns `E.PropagateFailure()` from the whole expression. The standard library's `Std.Wrappers` supplies `Option<T> = None | Some(value: T)`, `Result<R, E> = Success(value: R) | Failure(error: E)` and `Outcome<E> = Pass | Fail(error: E)`.

Checks:

```dafny
assert x > 0;                     // proved by the verifier; ghost
assert L: x > 0;                  // labelled: proved, then hidden until `reveal L;`
assert x > 0 by { Lemma(x); }     // facts used inside `by` do not leak
assume x > 0;                     // trusted; compilation refuses it unless {:axiom}
assume {:axiom} x > 0;            // trusted and allowed in compiled programs (listed by dafny audit)
expect x > 0;                     // run-time check that halts; assumed by the verifier
expect x > 0, "x must be positive";   // with a message (any printable value)
```
**(sketch, §8.17–8.19)** Halting via `expect` is the only abrupt termination; there are no destructors, `defer` or `finally`.

## 11. Effects, async and concurrency

No effect declarations, handlers, async/await, futures, channels, actors, tasks or cancellation syntax. What exists:

```dafny
method {:print} Log(s: string) { print s, "\n"; }   // print tracked only under --track-print-effects
print "a", 1, [2, 3], "\n";                         // print any values; method contexts only
method Serve() decreases * { while true decreases * { } }   // possibly non-terminating, contagious to callers
function {:concurrent} Pure(s: seq<int>): int reads {} { 0 }  // safe to call from several threads (empty frames)
method {:concurrent} M() modifies {:assume_concurrent} this { }  // non-empty frame, vouched for by hand
iterator Gen(start: int) yields (x: int) { ... yield; ... }   // CLU-style coroutine (§6)
x := *;   var y :| P(y);   if * { }   while * { }           // nondeterminism in methods
```
**(sketch, §8.16, §11.2.6, §11.2.13, §11.3.1)** `{:assume_concurrent}` is an attribute on a `reads` or `modifies` clause (the grammar puts clause attributes right after the keyword). Concurrency primitives (`Lock`, `AtomicBox`, `MutableMap`) are library classes in `Std.Concurrent` backed by per-target externs. Resource scopes do not exist.

## 12. Ownership and memory syntax

There are no move/borrow markers, lifetimes, linear or affine types, `unsafe`, pointers, `free` or allocators. Memory syntax is about allocation and frames:

```dafny
var c := new Cell;                  // allocate a class instance (no constructor declared)
var d := new Cell.Init(5);          // allocate and call an initialization method
var e := new Item(45, 29);          // anonymous constructor
var o := new object;                // a fresh unique reference
var a := new int[n];                // arrays
var c2: Cell? := null;              // nullable reference type; plain Cell is non-null

function F(): int reads this, a, Repr     { 0 }   // read frame: objects, sets of objects, arrays
function G(): int reads this`count        { 0 }   // a single field: obj`field
function H(): int reads *                 { 0 }   // anything in the heap
function K(): bool reads **               { true } // also the allocation state (master, unreleased)
method M() modifies this, Repr, a         { }     // write frame
modify this;                                       // statement: forget everything about these locations
old(c.data)   old@L(c.data)   fresh(r)   fresh(Repr - old(Repr))   allocated(o)
unchanged(this)   unchanged(this`count)   unchanged@L(a)   assigned(x)    // (assigned since 4.7)
twostate predicate Increasing(c: Cell) reads c { old(c.data) <= c.data }
```
**(sketch, §7.1.4–7.1.6, §9.16–9.25)** `ghost var Repr: set<object>` plus a `ghost predicate Valid() reads this, Repr` is the standard idiom; `{:autocontracts}` on a class generates it. The research fork Linear Dafny added `linear`/`shared` modes; they are not in mainline ([memory §6](memory.md#6-linearity-affinity-uniqueness-in-the-types)).

## 13. Modules and visibility

```dafny
include "Lib.dfy"                       // textual include; the included file is verified only on request
include @"/abs/path/File.dfy"

module Geometry {                       // everything at top level is in an unnamed root module
  module Shapes { ... }                 // nested module
}
module Geometry.Extra { }               // nested module declared standalone, possibly in another file
abstract module Interface {             // may contain body-less declarations and abstract types
  type T
  function addSome(n: nat): nat ensures addSome(n) > n
}
module Impl refines Interface {         // fills in what Interface left abstract; `...` means "as in the parent"
  type T = int
  function addSome(n: nat): nat ensures addSome(n) == n + 1 { n + 1 }
}
replaceable module Clock {              // verified against this placeholder (since 4.4)
  method Now() returns (t: nat)
}
module JsClock replaces Clock {          // the build must include one replacement
  method Now() returns (t: nat) { t := 0; }
}

// imports (inside a module)
import Geometry                         // refer to members as Geometry.x
import opened Geometry                  // also bring names into scope unqualified
import G = Geometry.Shapes              // alias
import A : Interface                    // abstract import: any refinement of Interface (a functor-like parameter)
import M`Public                         // a named export set
import Z = M`{E1, E2}                   // union of export sets

// exports: what importers may see
export                                  // the default export set
  provides Area, Shape                  // signature only (bodies hidden; types abstract)
  reveals Point                         // full definition
export Public provides Area
export Friends extends Public reveals Area
export reveals *                        // everything, with bodies
export E ... reveals f                  // in a refining module: extend the parent's export set E
```
**(sketch, §3.1, §4, §10, User Guide §13.8.3)** Without any `export` declaration, everything in a module is visible to importers. There are no `public`/`private` modifiers; `static` applies to class members only. Packages and namespaces beyond modules do not exist (libraries are `.doo` files or source).

Entry point:

```dafny
method Main() { print "hello\n"; }                  // exactly one Main, or one method marked {:main}
method Main(args: seq<string>) { print args, "\n"; } // args[0] is the program name
```

## 14. Metaprogramming syntax

No macros, quotes, splices, compile-time blocks or reflection forms. Attributes steer the verifier and compilers:

```dafny
method {:isolate_assertions} {:resource_limit "1e6"} M() { }   // classic attributes: {:name args}
function {:fuel 3, 4} F(x: int): int { ... }
newtype {:nativeType "long"} i64 = x | -0x8000_0000_0000_0000 <= x < 0x8000_0000_0000_0000
method {:test} TestIt() { expect 1 + 1 == 2; }
lemma {:axiom} Trusted() ensures P()
module {:extern "Clock"} Clock { }
class {:autocontracts} Stack { ... }
method {:verify false} Skip() { }
lemma {:induction x} L(x: nat, y: nat) { }
assert {:split_here} P;   assert {:focus} Q;   assert {:only} R;   assert {:isolate} S;
forall x {:trigger f(x)} :: P(x)
method {:options "--function-syntax:4"} M() { }

@IsolateAssertions                     // typed @-attributes, top-level declarations only (since 4.9)
method Test() { }
@Fuel(2, 3)
function G(x: int): int { x }
```
**(sketch, §11; `@IsolateAssertions` real, §11.9)** Classic attributes are unchecked (a misspelling is silently ignored); `@`-attributes are typed as if declared by a datatype (`Fuel(low: int, high: int := low + 1, functionName: string := "")`) and must take literal arguments. Compile-time evaluation is limited to constant folding of literal expressions (§9.39). Other code generation happens outside the language (C# compiler plugins, smithy-dafny).

## 15. Specification and proof syntax

Contracts:

```dafny
method M(a: array<int>, x: int) returns (r: int)
  requires a.Length > 0                     // precondition
  requires P: x > 0                         // labelled: hidden until `reveal P;`
  modifies a                                // write frame
  ensures r >= 0                            // postcondition
  ensures a[0] == old(a[0]) + r
  decreases x                               // termination measure (lexicographic tuple allowed: decreases a, b)
function F(x: int): int
  requires x >= 0
  reads this                                // read frame (functions; methods only with --reads-clauses-on-methods)
  ensures F(x) >= x                         // refer to the result by the function's name or a named result
  decreases x
// lambda specifications: requires and reads only
var g := x requires x > 0 reads a => a[0] / x;
// iterator specifications add `yield requires` / `yield ensures` (checked at each yield)
iterator I(n: nat) yields (y: int)
  requires n > 0
  yield ensures y < n
  ensures |ys| <= n
```

Loop specifications and termination:

```dafny
while i < n
  invariant 0 <= i <= n
  invariant forall k :: 0 <= k < i ==> a[k] == 0
  decreases n - i                           // or decreases * (non-terminating, method must also say decreases *)
  modifies a                                // narrows the loop's frame
{ ... }
assert (x, y decreases to x - 1, y);        // the termination order as an expression (since 4.7)
assert 1 decreases to 0;
assert (x nonincreases to x);
```

Proof declarations:

```dafny
lemma L(n: nat) ensures P(n) { if n > 0 { L(n - 1); } }    // recursive call = induction hypothesis
lemma {:induction false} M(n: nat) ensures P(n) { }        // turn off automatic induction
twostate lemma IncSumDiff(s: seq<Cell>) ensures old(Sum(s)) <= Sum(s) { ... }
least predicate Even[nat](n: int) { n == 0 || Even(n - 2) }   // inductive definition, optional [nat]/[ORDINAL] index kind
greatest predicate Below(a: Stream<int>, b: Stream<int>) { a.head <= b.head && Below(a.tail, b.tail) }
greatest lemma Theorem(a: Stream<int>) ensures Below(a, a) { ... }
Below#[k](a, b)   Theorem#[_k - 1](a)                        // prefix predicate / prefix lemma calls
ghost method G() { }   ghost constructor ()   ghost var g := 0;  ghost const c := 1
```

Proof statements:

```dafny
calc {                                      // calculational proof; default relation ==
  unit1;
== { assert IsRightUnital(bop, unit2); }    // hint block for this step
  bop(unit1, unit2);
== { assert IsLeftUnital(bop, unit1); }
  unit2;
}
calc <= { a; { L(); } b; < c; }             // chain mixing <=, <, ==; other ops: >, >=, !=, ==>, <==, <==>
forall x | P(x) ensures Q(x) { L(x); }      // universal introduction
var w :| Q(w);                              // existential elimination (prove a witness exists)
reveal F;   reveal F();   reveal P;         // reveal an opaque function / a labelled assertion or precondition
hide F;   hide *;                           // hide function bodies for the rest of the block (since 4.8)
opaque ensures x > 3 { ... }                // opaque block: later code sees only its ensures (since 4.9)
opaque modifies a ensures a[0] == 1 { a[0] := 1; }
assert P by { ... }   x := Call() by { ... }   x :| P(x) by { ... }   // `by` blocks (4.9 for all forms)
opaque function F(x: int): int { x }        // body hidden until revealed (largely superseded by hide)
```
**(sketch; the `calc` block real, Verification Optimization guide)** Ghost code is any of the above plus `ghost` declarations; there are no tactics, proof terms or `sorry`. Tests-as-syntax: `{:test}` methods run under `dafny test`; `expect` is the assertion form inside them.

## 16. Foreign interface

`{:extern}` marks a declaration as implemented in the target language; its contract is trusted and its body omitted.

```dafny
method {:extern} Random(n: nat) returns (r: nat)                    // same name, after target name mangling
method {:extern "NowMillis"} Now() returns (t: nat)                 // target name
method {:extern "System.Environment", "GetCommandLineArgs"} Args() returns (s: seq<string>)  // qualifier + name
class {:extern} File {                                              // extern class with Dafny-side contracts
  ghost var isOpen: bool
  method {:extern} Close() requires isOpen modifies this ensures !isOpen
}
module {:extern "Externs"} Externs { }                              // whole module provided by the target
type {:extern "BigInteger"} Big                                     // abstract type hint
function {:extern} Hash(s: string): int                             // body-less extern function (warns; --allow-external-function)
newtype {:nativeType "int"} i32 = x | -0x8000_0000 <= x < 0x8000_0000   // pick a native representation
```
**(sketch, §11.1.4, User Guide §13.8.2)** Dafny does not check extern names or argument shapes; the target code must accept Dafny runtime representations (`Dafny.ISequence<char>` in C#, `_dafny.Seq` and `BigNumber` in JavaScript). Per-target implementations behind one interface are written as `replaceable` modules plus one `replaces` module per target. There is no `extern "C"` ABI form: all interop goes through the target language.

## 17. Language-specific forms

Sequence and collection suffixes:

```dafny
s[i]   s[i := v]   s[i := v, j := w]      // index, functional update (one or several)
s[lo..hi]   s[lo..]   s[..hi]   s[..]     // subsequence, drop, take, copy; a[..] turns an array into a seq
s[1:0:3]   s[10:]                         // slices by length: a seq of consecutive subsequences
|s|   |set|   |map|                       // cardinality
ms[x]   ms[x := 3]                        // multiset multiplicity and update
m[k]   m[k := v]   m.Keys   m.Values   m.Items   m + m2   m - {k}
d.(f := 1, g := 2)   d.(0 := 7)           // datatype update
t.0   t.1                                 // tuple destructors
x.Cons?                                   // discriminator
```

Specification-only expressions: `old`, `old@L`, `fresh`, `fresh@L`, `allocated`, `unchanged`, `assigned`, hash calls `P#[k](...)`, `decreases to`, and `forall`/`exists` over unbounded domains (§9.40).

Function-by-method, ghost code, `calc`, the `:-` protocol, frames and `decreases *` are covered in §4, §10, §12 and §15; together with refinement (`refines`, `...`, `replaceable`/`replaces`, §13) they are the forms specific to Dafny.

## 18. A complete file

**(sketch, not compiled)**

```dafny
/** A bounded FIFO queue over an array, verified against a sequence model. */
module Queues {
  import opened Std.Wrappers

  class Queue<T(0)> {
    ghost var Contents: seq<T>          // the abstract value clients reason about
    ghost var Repr: set<object>         // the objects this queue is made of

    var buf: array<T>
    var start: nat
    var count: nat

    ghost predicate Valid()
      reads this, Repr
    {
      && this in Repr && buf in Repr
      && 0 < buf.Length
      && start < buf.Length
      && count <= buf.Length
      && |Contents| == count
      && forall i | 0 <= i < count :: Contents[i] == buf[(start + i) % buf.Length]
    }

    constructor (capacity: nat)
      requires capacity > 0
      ensures Valid() && fresh(Repr) && Contents == []
    {
      buf := new T[capacity];
      start, count := 0, 0;
      Contents := [];
      Repr := {this, buf};
    }

    function Size(): nat
      requires Valid()
      reads this, Repr
    { count }

    method Push(x: T) returns (r: Outcome<string>)
      requires Valid()
      modifies Repr
      ensures Valid() && Repr == old(Repr)
      ensures r.Pass? ==> Contents == old(Contents) + [x]
      ensures r.Fail? ==> Contents == old(Contents)
    {
      if count == buf.Length {
        return Fail("full");
      }
      buf[(start + count) % buf.Length] := x;
      count := count + 1;
      Contents := Contents + [x];
      return Pass;
    }

    method Pop() returns (r: Option<T>)
      requires Valid()
      modifies Repr
      ensures Valid() && Repr == old(Repr)
      ensures old(Contents) == [] ==> r.None? && Contents == []
      ensures old(Contents) != [] ==> r == Some(old(Contents)[0]) && Contents == old(Contents)[1..]
    {
      if count == 0 { return None; }
      r := Some(buf[start]);
      start, count := (start + 1) % buf.Length, count - 1;
      Contents := Contents[1..];
    }
  }

  method {:test} FillAndDrain() {
    var q := new Queue<int>(2);
    var a := q.Push(1);
    var b := q.Push(2);
    var c := q.Push(3);
    expect a.Pass? && b.Pass? && c.Fail?;
    var x := q.Pop();
    expect x == Some(1);
  }
}
```

## 19. Syntax that changed recently or is unstable

| Form | Status |
| --- | --- |
| `function` compiled by default, `ghost function` for spec-only; `function method` / `predicate method` rejected | Dafny 4.0 (March 2023); `--function-syntax:3` restores the old meaning |
| Per-variable quantifier ranges `x | P(x), y <- s | Q(y)` | Default since 4.0 (`--quantifier-syntax:4`); the manual's §2.7.4 still calls it opt-in |
| `\U{...}` escapes and `char` as Unicode scalar value | Default since 4.0 (`--unicode-char`); the option itself is deprecated since 4.7 |
| `inductive predicate`/`lemma`, `copredicate`, `colemma` | Deprecated; renamed to `least predicate`/`lemma`, `greatest predicate`/`lemma` |
| `...` refinement inside statements, `if ... {}` guard `...`, `modify x { block }`, `forall (x | P)` with parentheses, `forall` with no bound variables | Deprecated |
| `opaque` as an identifier | Deprecated: "will soon become a reserved word" |
| `{:rlimit N}` (×1000) | Deprecated in favour of `{:resource_limit N}` (4.5) |
| `replaceable module` / `replaces` | 4.4 |
| Predicates must have parentheses `predicate P()` | 4.5 |
| `newtype` over `bool`, `char`, bit-vectors (4.5), `seq`/`set`/`multiset` (4.5), `map`/`imap` (4.7) | Behind `--general-newtypes`; the default is `true` on master (since when was not verified) |
| `decreases to`, `nonincreases to`, `assigned(x)` | 4.7; 0-ary sides and paren-less 1:1 form since 4.9.1 |
| `hide F;`, `hide *;` | 4.8 |
| `Call() by { ... }` on method calls | 4.8 |
| `opaque` blocks; `by` on all assignment forms; `@Attribute` syntax | 4.9 (`@` only on top-level declarations so far) |
| `forall` statements inside statement-expressions | 4.9.1 |
| Real literals `1.23e5`, `1.`, `.5` | 4.11 |
| Classes redeclaring inherited trait methods | 4.11 |
| Datatypes, codatatypes and abstract types `extends` a trait; traits not rooted in `object` | Accepted under `--general-traits=datatype`, the default on master; §5.9 of the manual still says datatypes cannot extend traits (the version in which this became default was not verified) |
| New resolver `--type-system-refresh` | Default `true` on master; hidden option (the release where it became default was not verified) |
| Type-parameter bounds `<T extends Trait>` | In the grammar and tests; not in the manual (unverified) |
| `fp32`, `fp64`, `~` approximate literals, `fp64.NaN` etc. | **Master, unreleased**; C# backend only |
| `reads **` | **Master, unreleased** (`docs/dev/news/6407.feat`) |
| Field-location expressions ``obj`f`` as values, `field` and `locals` | Hidden `--referrers` option, experimental (unverified) |
| Iterators | The manual: "The design of iterators is under discussion and may change"; Java backend lacks them |

## Sources

- Dafny Reference Manual, repo `dafny-lang/dafny` at commit `44eac13` (2026-12-21): `docs/DafnyRef/Grammar.md` (§2), `Programs.md` (§3), `Modules.md` (§4), `Types.md` (§5–6), `Specifications.md` (§7), `Statements.md` (§8), `Expressions.md` (§9, incl. the precedence table), `Refinement.md` (§10), `Attributes.md` (§11, incl. §11.9 `@`-attributes), `Topics.md` (§12), `UserGuide.md` §13.8 (externs, replaceable modules), `GrammarDetails.md` (§17, full EBNF). Published: <https://dafny.org/latest/DafnyRef/DafnyRef>.
- Source grammar `Source/DafnyCore/Dafny.atg` (token list, contextual keywords in `Ident`, `ExtendsClause`, `DecreasesTo`, `assigned`, approximate literals, `--referrers` forms), and `Source/DafnyCore/Options/CommonOptionBag.cs` (defaults of `--quantifier-syntax`, `--type-system-refresh`, `--general-traits`, `--general-newtypes`).
- Online Tutorial `docs/OnlineTutorial/guide.md` (binary search, `sorted`).
- Verification Optimization guide `docs/VerificationOptimization/VerificationOptimization.md` (`calc` example).
- `RELEASE_NOTES.md` 4.0–4.11.0 and `docs/dev/news/*` (unreleased changes); integration tests under `Source/IntegrationTests/TestFiles/LitTests/LitTest/traits/` (datatype `extends`, type-parameter bounds).
- Standard library `Source/DafnyStandardLibraries/src/Std/Wrappers.dfy` (`Option`, `Result`, `Outcome`).
- GitHub releases API, 2026-12-20: latest release v4.11.0, 2025-08-25.
