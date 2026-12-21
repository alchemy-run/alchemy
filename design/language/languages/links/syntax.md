# Links: syntax

Describes Links 0.9.8 (2023-11-16, the latest release) as parsed by `master` at `7100e28` (2025-06-20); the unreleased `eio` branch changes the runtime, not the syntax.
Checked against the grammar [`core/parser.mly`](https://github.com/links-lang/links/blob/master/core/parser.mly) (Menhir), the lexer [`core/lexer.mll`](https://github.com/links-lang/links/blob/master/core/lexer.mll), the operator table in [`core/shunting.ml`](https://github.com/links-lang/links/blob/master/core/shunting.ml), the [language reference](https://github.com/links-lang/links/tree/master/doc/lang-ref), `doc/old/quick-help.pod`, `CHANGES.md`, the test suite and the [wiki](https://github.com/links-lang/links/wiki).

Blocks are labelled **(real)** when copied from the cited source, **(sketch)** when composed for this page from forms the grammar or docs establish. Nothing was run. Several forms depend on settings (flags or a config file); each says which. The code-first tour is [overview](overview.md); the assessment is [assessment](assessment.md).

---

## 1. Lexical structure

### Comments

```links
# a line comment: from # to end of line. There is no block comment and no doc comment.
var x = 1;   # trailing comment
<!-- an XML comment is also accepted between tokens of ordinary code -->
```

Inside XML content, `#` is text, not a comment (the XML lexer has no comment rule other than `<!-- … -->`). Inside a start tag (between `<a` and `>`), `#…` is skipped as a comment.

### Identifiers

**(real, `core/lexer.mll`)**

```
let def_id      = (['a'-'z' 'A'-'Z'] ['a'-'z' 'A'-'Z' '_' '0'-'9' '\'']*)
let def_attr_id = (['a'-'z' 'A'-'Z'] ['a'-'z' 'A'-'Z' '_' '-' '0'-'9']*)
```

```links
x  helloWorld  hello5  x'  x''        # variables: start lowercase; letters, digits, _, ' (primes since 0.9)
Camel  Just  Nothing  Foo             # an identifier starting with uppercase is a CONSTRUCTOR: a variant tag,
                                      # a type name, a module name or an effect operation
_x  5x                                # invalid: identifiers cannot start with _ or a digit
`elem`                                # a lowercase identifier in backticks is an infix operator
%a  %                                 # flexible (unification) type variables, types only
"for"                                 # a quoted record label, for labels that clash with keywords
1  2                                  # numeric record labels (tuple components)
data-id  l:name                       # XML attribute names may contain - and a single namespace :
```

Naming conventions (wiki "Naming conventions", repository practice): `camelCase` for functions and variables, `CamelCase` for types, constructors and modules; a module named `Foo` lives in `foo.links`.

### Layout

Links is not indentation-sensitive. Braces delimit blocks; `;` separates bindings and expressions inside a block; a block must end with an expression, not a `;` (since 0.9.2). At top level, `var`, `typename`, `effectname`, fixity declarations, `open` and `import` end with `;`; `fun` definitions, `sig` lines and `module` blocks do not; a file may end with one expression, which is the program's result.

```links
var x = 1;                 # top-level binding: ends with ;
typename T = Int;          # type alias: ends with ;
fun f(y) { y + x }         # function: no ;
f(41)                      # the file's final expression: no ;
```

```links
fun bad(x)  { print("a"); print("b"); }      # rejected since 0.9.2: trailing ; inside a block
fun good(x) { print("a"); print("b"); () }   # end with an explicit expression
```

### Keywords

Reserved words, the complete table from `core/lexer.mll` (`master`, 2025-06). **(real)**

```
alien  as  between  by  case  client  database  default  delete_left  determined
do  lindo  effectname  else  escape  false  for  forall  from  fun  formlet
handle  if  in  lens  lensdrop  lensget  lensput  lensselect  lensjoin  lenscheck
lensserial  yields  import  insert  linfun  module  mu  mutual  nu  offer  on
orderby  op  open  otherwise  page  query  raise  readonly  receive  returning
select  server  set  shallowhandle  sig  spawn  spawnClient  spawnAt  spawnAngel
spawnAngelAt  spawnWait  switch  table  TemporalTable  to  true  try  tt_insert
tt_join  typename  unsafe  using  valid  values  vt_join  var  vt_insert  where
with  tablekeys  xlin
```

Words the lexer recognises by its own rules rather than the keyword table (also unavailable as identifiers):

```
infix  infixl  infixr  prefix  postfix     # fixity declarations
update  delete                             # database statements (switch the lexer into a qualifier mode)
~fun  ~linfun                              # frozen function definitions (FreezeML)
```

Contextual words, ordinary identifiers elsewhere:

```
sequenced  nonsequenced  current           # only right after update / delete / vt_insert / tt_insert
flat  nested  mixing  delat                # query policies, after `query`
valid_time  transaction_time  current_time # after `using` in a table expression
Type  Row  Presence  Any  Base  Session  Eff  Lin  Unl  Mono      # kind names, after ::
Current  Transaction  Valid                # temporalities in TemporalTable(…)
javascript                                 # the one foreign language, after `alien`
```

The documentation's keyword list (`doc/lang-ref/lexical-syntax.rst`) also names `native` and `TableHandle`; neither is in the lexer's table (`TableHandle` is an ordinary type alias for `TemporalTable(Current, …)`).

### REPL directives

At the `links>` prompt, a line starting with `@` is a directive (`bin/repl.ml`). **(real, getting-started)**

```
links> @load "helloWorld.links";
links> @set effect_sugar true;
links> @withtype (Int) -> String;      # search the environment by type
links> @directives;  @settings;  @builtins;  @typeenv;  @tyconenv;  @env;  @dload;  @help;  @quit;
```

---

## 2. Literals

### Numbers

**(real, `core/lexer.mll`)**

```
let def_integer = (['1'-'9'] ['0'-'9']* | '0')
let def_float   = (def_integer '.' ['0'-'9']+ ('e' ('-')? def_integer)?)
```

```links
0  7  1234567                 # Int: decimal only. No hex/octal/binary, no _ separators, no suffixes
1.5  0.25  14.5  3.0e-2  2.0e10   # Float: digits on both sides of the point; exponent uses lowercase e
-1   -.1.0                    # no negative literals: unary - (Int) and -. (Float) are operators
```

The documentation writes `0.` and `3.`; the lexer as read requires a digit after the point, so those forms are **(unverified)** in 0.9.8. `Int` is a 63-bit OCaml integer on the server and a JavaScript number on the client.

### Characters and strings

```links
'a'  '9'  '\n'  '\t'  '\\'  '\''      # Char. Escapes: \" \\ \n \r \t \b \ooo (octal, 000–377) \xHH
'\012'  '\x41'
"Cappuccino"
"\"I've dropped the toothpaste,\" Tom said"
"line one
line two"                              # a string literal may contain a raw newline
"tab\there"  "\x41BC"
```

There are no raw strings, no string interpolation (splicing exists only inside XML and regex literals), and no byte strings. `String` is its own base type with `^^` for concatenation (older docs call it an alias of `[Char]`; that is out of date). `explode`/`implode` convert to and from `[Char]`.

### Booleans, unit

```links
true  false
()                     # unit: the empty record/tuple; type ()
```

There is no `null`. Optional values use the prelude's `Maybe`: `Just(x)`, `Nothing` (since 0.9.7; `Some`/`None` and `Option` before).

### Lists, ranges, tuples, records

```links
[]                         # nil
[1, 4, 9, 16]              # list literal: all elements one type
1 :: 4 :: []               # cons
[1..10]                    # integer range, inclusive; empty if a > b. "Ranges are wild": not allowed in queries
(5, "OK")                  # tuple: a record with labels 1, 2, …
(5, "OK").1                # projection by position: 5
(lastname="Bond", firstname="James")     # record: labels literal, values any expressions
("for" = 1, notAKeyword = "s")           # a quoted label
(=hello, world="universe")               # punning: (=hello) means (hello=hello), since 0.9
(caffeineContent = 60 | item)            # extension: adds a field absent from item
(item with drinkname = "latte")          # update: replaces a present field (may change its type)
(item with =drinkname)                   # punned update
```

There are no array, map or set literals (there are no arrays at all; finite maps in queries are lists of pairs). There are no symbols/atoms; nullary variant tags play that role.

### Variants

```links
Camel(2)                  # a tag (uppercase) applied to a payload
Automobile(Diesel)        # nested tags
Diesel                    # nullary tag
Date(28, 2, 2007)         # payload is a tuple
```

Tags are never declared; their type is inferred, e.g. `Red(7) : [|Red:Int | a|]`.

### XML

**(real, `doc/lang-ref/lexical-syntax.rst`)**

```links
<html>
  <ul>
    <li> First item: {item1} </li>
    <li> Second item: {item2} </li>
  </ul>
</html>

<#> Name: <b>{name}</b> </#>       # a forest: several nodes as one value of type Xml
<br/>                               # self-closing
<div id="def:{def.id}">…</div>      # {…} splices inside attribute values too
<style> input {{ width:500px }} </style>   # {{ and }} are literal braces in XML text
&amp;  &lt;  &gt;                  # the only entities the XML lexer decodes
```

XML-specific attributes (`l:name`, `l:onclick`, …) are in [§17](#17-language-specific-forms).

### Regular expressions

A regex literal appears only on the right of `=~`; it is not a first-class value. **(real, `tests/regex.tests`, `tests/wikiparser.links`, `examples/sessions/smtp.links`)**

```links
"3" =~ /[0-9]/                         # true
"abcabc" =~ /(abc)+/                   # groups, +, *, ?
"some .*string$" =~ /some\ \.\*string\$/   # \ escapes a metacharacter (and a space)
var x = "a"; "aaa" =~ /{x}*/           # {e} splices a String into the pattern
(n =~ /^({"\x0d\x0a"}|{"\x0a\x0a"})/l) # ^ $ | alternation; flag l returns the list of matches
address =~ s/[^@]*@//                  # substitution: s/pattern/replacement/ returns the new String
text =~ s/^{hd}//l                     # flags after the final /: l (list), n (native), g (global)
```

The pattern grammar (`regex_pattern` in `parser.mly`): ranges `[a-z]`, single characters, `\c`, `.`, `^`, `$`, `( … )`, postfix `*` `+` `?`, `|`, and `{ … }` splices. The old manual says matches are anchored at both ends; the test suite has `"a" =~ /(abc)*/` evaluating to `true`, so the anchoring rule is **(unverified)**. Inside a query, `=~` translates to SQL `LIKE`.

### Other literal-like forms

```links
database "dictionary"                       # a database connection value
database "ice_cream" "mysql" ":3306:web:"   # name, driver, driver argument string
table "people" with (id:Int, name:String) from db   # a table handle (see §17)
```

`DateTime` has no literal; values come from `now()`, `parseDate("2021-07-26 14:26:00+1")`, `intToDate(n)`, `beginningOfTime`, `forever`. There are no duration or unit literals.

---

## 3. Bindings and declarations

```links
var x = 1;                      # single-assignment binding; there is no mutable variable
var x = x + 1;                  # a later binding of the same name shadows the earlier one
var (a, b) = (1, "two");        # any pattern on the left
var (drinkname=d | rest) = item;
var Language(name) = language;  # a refutable pattern: fails at run time if it does not match
var -Foo = Bar;                 # negative pattern: "anything but Foo"
var result = { var x = 1; var y = 2; x + y };   # a block is an expression
```

Scope is lexical and block-local. **(real, `doc/lang-ref/expressions.rst`)**

```links
var x = 1;
if (condition) {
  var x = 2;
  ()
} else {
  var x = 3;
  ()
};
print(intToString(x))      # prints 1: the inner bindings end with their blocks
```

A top-level `var` may carry a location (grammar: `var x perhaps_location = e;`). **(sketch; meaning unverified)**

```links
var config server = loadConfig();
```

There are no constants distinct from `var`, no `let … in`, and no mutable references in the core language; mutable state lives in the DOM, the database and process loops ([memory §5](memory.md#5-aliasing-sharing-and-mutation)).

Mutually recursive declarations go in a `mutual` block (since 0.9); only `fun` and `typename` are allowed inside. **(real, `CHANGES.md` 0.9)**

```links
mutual {
  typename Even = [| Z | SuccE:Odd |];
  typename Odd = [| SuccO:Even |];

  sig three : () -> Odd
  fun three() { SuccO(SuccE(SuccO(Z))) }
}
```

---

## 4. Functions

### Definitions

```links
fun add3(x, y, z) { x + y + z }            # named, uncurried: arguments are a tuple-like list
fun add(x)(y) { x + y }                    # curried: several parameter lists
fun foo((x=a, y=b)) { a + b }              # parameters are patterns
fun (x) { x + 1 }                          # anonymous function (expression)
var inc = fun (x) { x + 1 };
(if (true) fun (x) { x + 1 } else fun (x) { x + 2 })(3)   # call any function-valued expression
fun f(x) client { … }                      # location annotation: client | server | (none)
fun (x) server { … }                       # on anonymous and local functions too (since 0.9.7)
```

A function may call itself by name; functions are otherwise non-recursive, and mutual recursion needs `mutual { … }` (§3). Recursion gives the function the `wild` effect (§11).

There are no named, optional, default or variadic parameters and no implicit parameters; a record parameter `(name=n, age=a)` is the usual substitute.

### Signatures

```links
sig id : (a) -> a
fun id(x) { x }

sig map : ((a) -b-> c, [a]) -b-> [c]       # effect variable b shared by argument and result
unsafe sig map : ((a) -b-> c, [a]) -b-> [c]   # trust this (tame) type although map is recursive
fun map(f, l) {
  switch (l) {
    case []     -> []
    case hd::tl -> f(hd) :: map(f, tl)
  }
}
```

`unsafe sig` (real, `prelude.links`) suppresses the `wild` effect recursion would add, so prelude `map` can run inside queries.

### Linear and frozen functions

```links
linfun (x) { send(x, c) }        # a linear function: must be called exactly once (it may capture a channel)
fun h(f, x) { f(x) }             # with sig h : ((a::Any) -e-@ a::Any, a::Any) -e-> a::Any
~fun f(x) { x }                  # frozen definition: its type is not generalised (FreezeML, since 0.9)
~linfun g(x) { x }
```

### Switch functions (setting `switch_functions=true`, since 0.9.2)

**(real, `CHANGES.md` 0.9.2)**

```links
fun ack(_,_) switch {
  case (0, n) -> n + 1
  case (m, 0) -> ack(m - 1, 1)
  case (m, n) -> ack(m - 1, ack(m, n - 1))
}

fun(_, _) switch {
  case (0, n) -> 0
  case (m, n) -> m + n
}
```

Only uncurried functions; off by default.

### Operators as functions, sections, user operators

```links
(+)(1, 2)                  # an operator in parentheses is a function
(*.)(6.0, 7.0)             # 42.0
(-)  (-.)                  # sections for minus
(.drinkname)               # projection section: fun (r) { r.drinkname }
5 `elem` [1,2,3]           # backticks: a named function used infix
f $ x                      # prelude: op f $ x { f(x) }, precedence 1, right
```

User-defined operators are declared with `op`; fixity with `infix`/`infixl`/`infixr`/`prefix`/`postfix` and an optional precedence 0–9 (default 9). **(real, `tests/fixity.links`, `prelude.links`)**

```links
infixl 1 >>=;
sig >>= : (State (d,a), (a) {}~> State(d,b)) -> State (d,b)
op x >>= f { … }

prefix 9 @@;
op @@ x { [x] }

postfix 1 <<>>;
op x <<>> { (x, ()) }

infix 2 ++++;
op xss ++++ yss { xss ++ yss }

op xs !! n { selectElem(xs, n) }       # no fixity declaration: precedence 9, left
infixr 5 `errorMsg`;                   # fixity for a backticked name
```

Operator characters (`core/lexer.mll`): a symbol starting with one of `! $ & * + / < = > @ \ ^ - |` followed by any of those or `.`.

### Lambdas, closures, partial application, pipelines

Every `fun` is a lexical closure. There is no automatic partial application of uncurried functions: write curried functions (`fun add(x)(y)`) or a lambda. There is no built-in pipeline operator; `$` and user operators (`-<-`, `->-` in the prelude: composition) cover it.

```links
var addTwo = add(2);                     # with fun add(x)(y)
map(fun (x) { x * 2 }, [1, 2, 3])
(fun (x) { x + 1 }) -<- (fun (x) { x * 2 })   # prelude composition, infixr 9
```

### Escape continuations

```links
escape return in { 1 + (escape e in { return(2 + 2) }) }     # 4 : Int   (real, tests/continuations.tests)
```

`escape k in e` binds `k` to a one-shot continuation that exits `e`. "Escape is wild."

### First-class polymorphism (FreezeML, since 0.9)

```links
~id                        # freeze: use id at its polymorphic type, no instantiation
$(fun (x) { x })           # generalise: forall a,b::Row.(a) -b-> a
head(ids)@                 # instantiate explicitly
head(ids)@(3)              # instantiate, then apply
/\ [a, e::Row] { foo }     # System F-style type abstraction (since 0.9.6); foo must be a value
e[Int]                     # type application (grammar: postfix_expression [type_arg_list]) (unverified usage)
```

---

## 5. Types

### Annotations

```links
2 + 2 : Int                        # on any expression
fun h(x, y) { f(x) ++ g(y) : [Int] }
fun (x : Int) { x }                # on a pattern
sig f : (Int) -> String            # on a definition
(1, (2, true)) : (Int, %, Bool)    # % : a flexible variable inference fills in
fun (x) {0};                       # prints  fun : (_) -> Int   (_ : anonymous rigid variable)
e : (x:Int|r) <- (x:Int, y:Bool)   # upcast form: e : T1 <- T2 (grammar Upcast) (unverified semantics)
```

### Primitive and built-in types

```links
Int  Float  Bool  Char  String  DateTime     # base types (Base subkind: allowed in query results)
Xml  XmlItem  DomNode                        # XML forest, one XML node, a mutable DOM reference
Database                                     # a database connection
()                                           # unit
TableHandle(r, w, n)                         # read, write, needed rows; alias of TemporalTable(Current, r, w, n)
TemporalTable(Valid, r, w, n)                # since 0.9.6
ValidTime(a)  TransactionTime(a)             # temporal query results
Process({hear: a})  Pid(a)                   # process ids typed by mailbox
AP(s)                                        # session access points
Page  Formlet(a)  Handler(a)                 # web
Maybe(a)  Either(a, b)  Comp(a, e)  Serial   # prelude aliases
```

### Structural types

```links
(Int, String)                         # tuple
(name:String, price:Float)            # closed record
(name:String | r)                     # open record: row variable r
(name:String | _)                     # anonymous row variable
(name:String, age-)                   # age absent
(name:String, age{p})                 # age presence-polymorphic (named presence variable p)
(name:String, age{:Int})  (age{-})  (age{_})  (age{%})  (age{%p})   # presence forms
[Int]                                 # list
[|Red | Orange | Yellow|]             # closed polymorphic variant (nullary tags)
[|Automobile:[|Diesel | Unleaded|] | Camel:Int|]
[|Red:Int | a|]                       # open variant
[|A- | a|]                            # A absent
[||]                                  # the empty variant (Zero in the prelude)
mu a.[|Node:(a, b, a) | Leaf|]        # equi-recursive type
[|(mu a. Foo)|]                       # recursive variant row (0.9.4 form)
```

There are no untagged unions, no intersections and no literal types; a "union of literals" is a variant of nullary tags.

### Function types and effect rows

The general form is `(A1, …, An) {E}-> B`, where `E` is a row of effects. **(real, `doc/old/quick-help.pod`)**

```
  -X->           {|X}->                 # tame (no wild), effect row variable X
  ->             {|_}->
  {E}~>          {wild,E}~>             # ~ means wild: cannot run in the database
  ~X~>           {|X}~>
  ~>             {|_}~>
  {:A}~>         {hear:A}~>             # may receive messages of type A
  {:A,E}~>       {hear:A,E}~>
  {:A|X}~>       {hear:A|X}~>
```

```links
(Int) -> Int                     # tame, open effect row
(Int) {}-> Int                   # tame, closed (pure)
(String) ~> ()                   # wild
(a) -e-> b                       # named effect variable e
() {Choose:Bool|e}-> Int         # performs the operation Choose, returning Bool
() {Get:s, Put:(s) => () | e}~> a
(a) -@ b    (a) ~@ b    (a) {E}-@ b    # linear function arrows
() => Bool    (Int) => ()        # operation types (inside an effect row)
() =@ Bool                       # control-flow-linear operation (with --track-control-flow-linearity)
{ | .}                           # explicitly closed row (only with effect_sugar + open_default)
```

With the `effect_sugar` setting (off by default; 0.9), higher-order functions share the caller's effect variable implicitly: `sig map : ((a) -> b, [a]) -> [b]` means `((a) -e-> b, [a]) -e-> [b]`.

### Quantifiers, kinds, subkinds

```links
forall a, b::Row. (a) -b-> a                   # explicit quantifier
mu a. [|Nil | Cons:(Int, a)|]
a::Any            # may be linear
a::Base           # only base types (query results)
a::Session        # a session type
e::Eff            # an effect row
r::Row            # any row
p::Presence       # a presence
a::(Any,Mono)     # full form (linearity, restriction); Mono since 0.9.4
e::Row(Lin)       # linear effect row variable (control-flow linearity)
```

**(real, `core/parser.mly`)** the kind syntax:

```
kind:    :: CONSTRUCTOR ( CONSTRUCTOR , CONSTRUCTOR )   # primary kind, linearity, restriction
       | :: CONSTRUCTOR ( CONSTRUCTOR )                  # Row(Lin) / Row(Any) for effect rows
       | :: CONSTRUCTOR                                  # Type Row Presence Any Base Session Eff
subkind: :: ( CONSTRUCTOR , CONSTRUCTOR ) | :: CONSTRUCTOR
```

### Aliases

```links
typename Colour = [|Red | Orange | Yellow | Green | Blue | Indigo | Violet|];
typename Pair(a, b) = (a, b);
typename R(r::Row) = (x:Int|r);
(x=1, y=true) : R({x:Int, y:Bool});         # a row argument goes in braces
typename T(p::Presence) = (foo{p});         # presence parameter (0.9.4)
(foo=4200) : T({:Int});   () : T({-});
typename Comp(a, e::Eff) = () ~e~> a;
effectname State(s, e::Eff) = {Get:s, Put:(s) -> () |e};   # effect row alias (0.9.7)
sig f : () ~State(Int, {})~> ()
Foo.FooInt                                   # a qualified type name
```

Aliases are transparent: there are no newtypes, no abstract types and no type-level functions.

### Session types

```links
!Int.End                         # send an Int, then close
?String.!Int.End                 # receive, then send
[+| Add:!Int.End, Quit:End |+]   # select (internal choice)
[&| Add:?Int.End, Quit:End |&]   # offer (external choice)
~S                               # dual of S
End                              # closed by close/wait; linear since 0.9
EndBang  EndQuery                # prelude: !().End and ?().End
mu s. ?Int.s                     # recursive protocol
!(ModuleA.T).S                   # a qualified type after ! or ? needs parentheses
```

---

## 6. Data type declarations

Links has one declaration form for types, `typename`, and it only names a type. Records and variants are structural and never declared; there are no classes, interfaces, traits, type classes, instances, objects or `deriving`.

```links
typename Nat = [| Z | Succ:Nat |];          # a "datatype" is an alias of a variant type
typename Tree(a) = mu t.[|Leaf | Node:(t, a, t)|];
typename Person = (name:String, age:Int);   # a "struct" is an alias of a record type
typename Maybe (a) = [|Nothing | Just:a|];  # (real, prelude.links)
```

Equality, ordering and printing are built-in polymorphic functions (`==`, `<`, `show`) checked at run time; comparing functions type-checks and fails when run ([type-system §7](type-system.md#7-polymorphism-ml-explicit-first-class)). Modules are namespaces, not types (§13).

---

## 7. Patterns

The complete pattern grammar (`pattern` in `parser.mly`). **(sketch, forms from the grammar and `tests/patterns.tests`)**

```links
switch (v) {
  case x                 -> …    # variable
  case _                 -> …    # wildcard
  case 0  case "Ezra"  case 'c'  case true  case 1.5 -> …   # constants (one per case)
  case []                -> …    # nil
  case [a, b, c]         -> …    # fixed-length list
  case h :: t            -> …    # cons (right-associative: a :: b :: rest)
  case ()                -> …    # unit
  case (a, b)            -> …    # tuple
  case (x=a, y=b)        -> …    # closed record
  case (=x, y=b)         -> …    # punned field
  case (l=l | s)         -> …    # open record: s binds the remaining fields
  case Red               -> …    # nullary tag
  case Camel(n)          -> …    # tag with payload
  case Node(Node(_, id, _), _, _) -> …   # nested
  case -A                -> …    # negative: any tag except A
  case -(Foo, Bar, Baz)  -> …    # any tag except these
  case -A as x           -> …    # as-pattern: x has a type with A absent
  case 1 as x            -> …
  case (0 : Int)         -> …    # typed pattern
  case B(C(x : String))  -> …
}
```

Patterns appear in `case`, `var`, function parameters, comprehension generators (`for ((i=i, f=f) <- xs)`), `try … as p in …` and handler clauses. There are **no** guards, or-patterns, range patterns, view patterns or type-test patterns; a `switch` without a catch-all closes the variant row, one with a catch-all leaves it open.

Effect patterns, inside `handle`/`shallowhandle` only (0.9.8 syntax). **(sketch, from `parser.mly` and `tests/handlers.tests`)**

```links
case <Get => k>           -> …   # operation Get, continuation k
case <Put(p) => k>        -> …   # operation arguments are patterns
case <Choose -> k>        -> …   # -> before the continuation (same meaning as => in 0.9.8)
case <Choose =@ r>        -> …   # control-flow-linear operation: r must be used once
case <Fail>               -> …   # continuation ignored
case <Fail(s) => k : T>   -> …   # typed effect pattern
case x                    -> …   # the return clause: an ordinary pattern
```

---

## 8. Expressions and control flow

### Conditionals

```links
if (x == y) expr1 else expr2           # parentheses required; else required; an expression
if (n < 1) { 0 } else if (n == 1) { 1 } else { fib(n - 2) + fib(n - 1) }
```

### switch and receive

```links
switch (target) {
  case Automobile(fuelType) -> 0
  case Camel(humpCount) -> humpCount
  case other -> 0
}

switch ((1, 2)) { case (a, b) -> a + b }   # matching on a tuple expression

receive {                                  # take the next mailbox message and match it
  case Suggest(s) -> suggest(s); receiver(s)
  case NewDef(def) -> …
}
```

A case body runs to the next `case` or the closing brace and may contain `;`-separated bindings: `case A -> var y = 1; y + 2`. In `receive`, a message no case matches is a run-time error.

### Blocks

```links
{
  var x = 1;
  var y = 2;
  x + y           # the block's value; {} alone is ()
}
```

### Loops: comprehensions and recursion

`for` is the only loop construct; other loops are tail recursion. **(real, `doc/lang-ref/expressions.rst`)**

```links
for (x <- source_list) [ x*x ]                         # body must be a list; results concatenated
for (n <- [2, 3, 7]) if (odd(n)) [n, n+1] else [n]
for (x <- source) where (odd(x)) [x+1]                 # filter
for (m <- models) orderby (m.release_year) [(m.model_number, m.model_name)]   # sort the source
for (fruit <- ["apple", "orange"], i <- [1..4]) [(i, fruit)]     # several generators
for (fruit <- fruits, i <- [1..4]) orderby (fruit, i) [(i, fruit)]
for ((i=i, f=f) <- rows) [i]                           # pattern generator
for (p <-- parlors) where (p.flavors > 1) [p]          # table generator: must become one SQL query
for (x <-t- employees) [x]                             # transaction-time table generator (0.9.6)
for (x <-v- employees) [x]                             # valid-time table generator (0.9.6)
```

Clause order is fixed: generators, then `where (…)`, then `orderby (…)`, then the body. There are no `while`, `do`-loops, `break`, `continue` or `return` (see `escape`, §4).

### Query blocks

```links
query { e }                    # e must be tame with a flat relation type, or a compile error
query [10] { e }               # LIMIT 10
query [10, 20] { e }           # LIMIT 10 OFFSET 20
query nested { e }             # shredded: nested results via several flat queries
query flat { e }               # explicitly flat
query mixing { e }             # set/bag mixing normaliser (grouping, aggregation)
query delat { e }              # mixing without SQL LATERAL
query [10] nested { e }        # range then policy
```

### do-notation, let-in, ternaries

There is no do-notation (effects are direct-style; `do` performs an operation, §11), no `let … in` (use `var` in a block), and no `?:` ternary (`if` is an expression). Sequencing is `;`.

---

## 9. Operators

Precedence table (higher binds tighter), from `Optable.defaults` in `core/shunting.ml` plus the prelude's fixity declarations. **(real, transcribed)**

| Prec | Operators | Assoc | Meaning |
| --- | --- | --- | --- |
| (highest) | `f(x)`, `e.l`, `e.1`, `e@`, `e[T]` | postfix | application, projection, instantiation, type application |
| 9 | unary `-`, `-.` | right | Int / Float negation (so `-2^4` is `16`) |
| 9 | `::` | right | cons |
| 9 | any user operator or `` `name` `` without a fixity declaration | left | default |
| 9 | `-<-`, `->-` (prelude) | right | function composition |
| 8 | `^`, `^^`, `**` | right | Int power, String concatenation, (`**` reserved in the table, no prelude definition found) |
| 7 | `*`, `/`, `*.`, `/.` | left | multiply, divide (Int `/` floors on the client) |
| 6 | `+`, `-`, `+.`, `-.` | left | add, subtract |
| 6 | `!` | left | send a message to a process: `pid ! msg` |
| 5 | `++` | right | list concatenation |
| 5 | `=~` | right | regex match / substitute |
| 5 | `` `errorMsg` `` (prelude) | right | formlet validation |
| 4 | `==`, `<>`, `<`, `<=`, `>`, `>=` | none | structural comparison, polymorphic, checked at run time |
| 3 | `&&` | right | and |
| 2 | `\|\|` | right | or |
| 1 | `$` | right | application (prelude `op f $ x`) |
| 1 | `>>` | left | (in the table; no prelude definition found) |
| 1 | `>>=`, `@@@` (prelude) | left / right | formlet state monad |
| (lowest) | `e : T`, `e : T <- U` | — | type annotation, upcast |

```links
1+2*3                                      # 7
3 + 4 * 2 / ( 1 - 5 ) ^ 2 ^ 3              # 3
88 > 32 && 42 <= 100 || 100 < 88 + 32      # && binds tighter than ||
(2 ^ 0) :: (2 ^ 1) :: []                   # parentheses needed: :: is at 9, ^ at 8
1 :: [] ++ [] ++ 2 :: 3 :: []              # [1, 2, 3]
not(x)    negate(n)    negatef(f)          # boolean not and named negations are functions
i `mod` 2 == 1                             # mod is a function, used infix with backticks
```

`^.` (float power) and `mod` are functions with no fixity declaration, so infix uses get the default 9, left. Users declare new operators and fixities as in §4; fixity declarations are in scope from their point of declaration.

---

## 10. Errors

```links
error("unreachable")                        # abort with a run-time error; type a for any a
hd([])                                      # partial prelude functions fail at run time
assert(ok, "message")                       # prelude: prints via debug if not ok, does not abort
assertEq(actual, expected)                  # prelude, server only
```

Failure as a value uses the prelude's `Maybe` and `Either`:

```links
switch (lookup(k, env)) { case Just(v) -> v case Nothing -> 0 }
Left("bad input")  Right(42)
```

Failure as an effect is a user convention with handlers. **(real, `examples/handlers/exceptions.links`, abridged)**

```links
sig fail : (exn) {Fail:(exn) => b |_}-> b
fun fail(e) { do Fail(e) }

handle(m()) {
  case x -> x
  case <Fail(s) => k> -> println("Conversion failure: " ^^ s); k(0)   # may resume
}
```

Session exceptions (setting `session_exceptions`, needs handlers; 0.7.2). **(real, wiki "Exceptions and Session Types")**

```links
try {
  var t = fork (fun (s) { cancel(s) });
  var (res, _) = receive(t);
  res
} as (x) in {
  "result: " ^^ intToString(x)
} otherwise {
  "exception"
}

raise                                        # raise; the continuation's channels are cancelled
cancel(s)                                    # discard an endpoint; a blocked peer raises
```

There is no `?`/`try!` sugar, no `finally`, `defer` or `bracket`, and no checked exceptions outside sessions.

---

## 11. Effects, async and concurrency

### Effect operations and handlers (setting `enable_handlers`, `--enable-handlers`)

```links
do Choose                         # perform an operation with no arguments
do Choose()                       # same
do Put(s + 1)                     # with arguments
lindo Choose                      # perform a control-flow-linear operation (CFL flag)

handle (m()) {                    # deep handler: stays installed for the continuation
  case <Choose => k> -> k(true) ++ k(false)   # multi-shot resumption
  case x -> [x]
}

shallowhandle (m()) {             # shallow: handles one operation; re-wrap explicitly
  case <Get -> k>    -> state(fun(){k(s)})(s)
  case <Put(p) -> k> -> state(fun(){k(())})(p)
  case x -> x
}

handle (body)(s <- 2) {           # parameterised handler: k takes the value and the new parameter
  case <Get => k>    -> k(s, s)
  case <Put(p) => k> -> k((), p)
  case x -> x
}

handle (e)(s <- 0, log <- []) { … }   # several parameters
```

Before 0.9.8 clauses were written `case Op(p, k) -> …` and `case Return(x) -> …`; that syntax is gone. Shallow handlers do not compile to JavaScript.

### Control-flow linearity (`--track-control-flow-linearity`, 0.9.8)

```links
fun g1() { xlin; if (lindo Choose) 42 else 84 }    # xlin: the rest of this scope is linear
fun(ch) { xlin; close(send(42, ch)) }               # channels may be used only after xlin
```

### Processes and mailboxes

```links
var p = spawn { loop() };                    # new process here; returns a Process({hear: …}) id
var c = spawnClient { handleEvents() };      # in the browser of the current request
spawnAt(here(), { e })   spawnAt(there(), { e })   # explicit location
spawnAngel { e }                             # the program waits for it before exiting
spawnAngelAt(loc, { e })
var r = spawnWait { e };                     # run and wait for the result
p ! Hello(self())                            # send (asynchronous, FIFO)
var m = recv();                              # next message
receive { case Hi(pid) -> pid ! Hello }      # next message, matched
self()                                       # own process id
```

### Session channels

**(sketch, primitives from `prelude.links` and the examples)**

```links
var c = fork(fun (s) { … });                 # new channel + child process; returns the dual endpoint
var s = send(42, s);                         # each operation returns the endpoint at its next type
var (x, s) = receive(s);
var s = select Mul s;                        # choose a branch
offer (s) { case Add(s) -> … case Mul(s) -> … }   # offer branches
close(s)                                     # End
wait(s)                                      # the other half of EndBang
var ap = new();                              # access point (rendezvous for many clients)
var s = accept(ap);   var c = request(ap);
link(s, t)                                   # forward one endpoint to another
```

Process-calculus sugar (CP), desugared to the primitives above. **(real, `examples/sessions/calc-cp.links`)**

```links
<| offer s {
     case Add -> s(x).s(y).s[x+y].{close(s)}
     case Mul -> s(x).s(y).s[x*y].{close(s)}} |>

<| Mul s.s[6].s[7].s(z).{close(s); z} |>
```

```
s(x).P        receive into x, continue as P          s[e].P      send e
s[]           close                                  L s.P       select L
offer s {case L -> P …}                              s <-> t     link
nu s.(P | Q)  new channel, two processes             {block}     back to ordinary code
```

There is no `async`/`await`, no generators, no futures and no structured-concurrency scope; concurrency is processes, mailboxes and channels, scheduled co-operatively on both tiers.

---

## 12. Ownership and memory syntax

Memory is garbage-collected on every tier; there are no references, pointers, allocation forms, lifetimes, regions or `unsafe` blocks. The only use-once syntax is for linear values (channels and closures that capture them):

```links
linfun (x) { … }                 # linear lambda
fun f(x) { … }  with  sig f : (a::Any) -@ b      # -@ / ~@ linear arrows
a::Any                           # "may be linear"; a plain a is unlimited
End                              # a linear session end that must be closed
xlin;  lindo Op;  A =@ B;  case <Op =@ r>        # control-flow linearity (flag)
cancel(s)                        # the one way to drop a linear endpoint (session exceptions)
```

`unsafe sig` (§4) is the only trust-me form, and it concerns effects, not memory.

---

## 13. Modules and visibility

**(real, `doc/lang-ref/modules.rst`)**

```links
module Foo {
  typename FooInt = Int;
  sig bar : FooInt
  var bar = 5;
  fun baz() { print(intToString(bar)) }
  module Inner { fun q() { 1 } }     # nested
}

fun main() {
  Foo.baz();                         # qualified
  Foo.Inner.q();
  open Foo;                          # bring Foo's names into scope from here on
  baz()
}
```

```links
import Foo;            # load foo.links as module Foo (search path: --path or config `path=`)
open import Foo;       # import and open
open Foo.Inner;        # open a nested module
Foo.T                  # qualified type
```

Every binding in a module is visible to anyone who names it: there are no `private`/`public` modifiers, export lists, signatures, abstract types or functors (branches exist, unmerged). There are no packages; a program is a set of `.links` files on the search path plus the prelude. Since 0.9, `import` only loads; `open` is separate (`-m` was removed).

---

## 14. Metaprogramming syntax

None at the user level: no macros, quotes, splices, attributes, decorators, pragmas, compile-time blocks, derive or reflection forms ([metaprogramming §1](metaprogramming.md#1-what-is-absent)). What remains:

```sh
linx --pp=<command> program.links      # pipe source through an external preprocessor
linx --config=links.config program.links
```

```
# links.config: settings that switch language features (not in-source pragmas)
enable_handlers=true
session_exceptions=true
switch_functions=true
track_control_flow_linearity=true
effect_sugar=true
effect_sugar_policy=pres,alias,contract
relational_lenses=true          # default true since 0.9.4
mixing_norm=on
database_driver=postgresql
```

`query { … }` is the one place code is "quoted": the compiler type-checks it as tame and the runtime turns its IR into SQL (§17).

---

## 15. Specification and proof syntax

None: no contracts, `requires`/`ensures`, invariants, refinement types, theorems, tactics or ghost code. The checks that exist are types: `->` vs `~>` (tame vs wild), `::Base`, session types, linearity. Tests are not syntax; the repository's harness reads `.tests` files of expression/expected-output pairs. **(real, `tests/sessions.tests`)**

```
Non-linear use of linear function
sig h : ((a::Any) -e-@ a::Any, a::Any) -e-> a::Any fun h(f, x) {f(f(x))}
stderr : @..*
exit : 1
```

---

## 16. Foreign interface

JavaScript only, client side. **(real, wiki "JavaScript FFI")**

```links
module Test {
  alien javascript "/js/test.js" {          # a block: URL of the script, then name : type pairs
    setTitle : (String) ~%~> ();
    alertBox : (String) ~%~> ();
  }
}

alien javascript "/js/util.js" now : () ~> Int;   # single declaration (grammar form) (sketch)
```

```javascript
function _setTitle(s) { document.title = s; }
var setTitle = LINKS.kify(_setTitle);            // wrap direct-style JS for the CPS calling convention
```

The declared type is trusted. An alien call evaluated on the server fails at run time ("Cannot make alien call on the server"). There is no C or OCaml FFI for user code; server primitives are added to `core/lib.ml` in OCaml.

---

## 17. Language-specific forms

### Locations and pages

```links
fun f() client { … }   fun g() server { … }        # where a function runs (§4)
page <html><body>…</body></html>                   # a Page value (server-generated, may embed handlers)
page <#>{request("")}</#>
{| content |}                                      # page splicing inside a page's XML (wiki "Page splicing")
addRoute("/", fun (_) { mainPage() });             # library: routes and server
addStaticRoute("/js", "js", [("js", "text/javascript")]);
serveWebsockets(); servePages()
```

### XML attributes with Links meaning

```links
<form l:onsubmit="{say_hello(personName)}">         # handler code, run on the event
  <input l:name="personName"/>                      # binds the field's value in the form's handlers
</form>
<a l:href="{showPaperInfo(p)}">…</a>                 # a link whose target is a server call
<form l:action="{add(item)}" method="POST">…</form>  # a form whose submission calls a function
<button l:onclick="{deleteDef(def.id)}">Delete</button>
<input l:onkeyup="{manager ! Suggest(s)}"/>          # any l:on<event>
```

`l:name` scope is checked statically; reusing an `l:name` is only allowed for radio-button groups.

### Formlets

```links
formlet <#>
  Day: {inputInt -> day}                  # {formlet -> pattern}: bind the sub-formlet's value
  Month: {inputInt -> month}
</#> yields { Date(day, month) }          # type Formlet([|Date:(Int, Int)|])

{theFormlet => renderer}                  # formlet placement inside XML: submit goes to renderer
{theFormlet => renderer with multipart}   # with extra attributes (real, examples/formsTest.links)
render(f, handler)                        # the old manual's placement function (not found in the 0.9.8 prelude)
travelForm `satisfies` (checkBookingInfo `errorMsg` fun (_) { "You can't depart before you arrive" })
                                          # prelude validation (real, examples/validate.links)
```

### Database

**(sketch, forms from `parser.mly`, `doc/old/quick-help.pod`, `tests/database/factorials.links`, wiki "Temporal Databases" and "Relational Lenses")**

```links
var db = database "ice_cream";                               # driver and args from config
var people = table "people"
             with (id:Int, name:String, nationality:String)
             where id readonly, nationality default          # constraints shape the write/needed rows
             tablekeys [["id"]]                              # keys (for lenses)
             from db;
var emp = table "employees" with (name: String, position: String)
          using valid_time(valid_from, valid_to) from db;    # temporal table (0.9.6)

for (p <-- people) where (p.name =~ /^A.*/) [p]              # query by comprehension
insert people values (name, nationality) [(name="Ann", nationality="UK")]
insert people values [(name="Ann")] returning id             # returns the generated key
update (p <-- people) where (p.id == 3) set (name = "Bea")
delete (p <-- people) where (p.id == 3)

vt_insert emp values [(name="Bob", position="teacher")]      # valid-time insert (current)
vt_insert sequenced emp values …                             # sequenced insert
tt_insert t values …                                         # transaction-time insert
delete (x <-v- emp) where (x.name == "bob")                  # current deletion on a valid-time table
update sequenced (x <-v- emp) between (d1, d2) where (…) set (position = "head")
update nonsequenced (x <-v- emp) where (…) set (position = "head" valid from d1 to d2)
update current (x <-v- emp) where (…) set (…)
delete sequenced (x <-v- emp) between (d1, d2) where (…)
vt_join { … }   tt_join { … }                                # temporal joins

var l  = lens albumsTable with { album -> quantity };        # relational lenses (functional deps)
var l2 = lens t default;   var l3 = lens t tablekeys [["k"]];
var j  = lensjoin l with tracksLens on album delete_left;
var j2 = lensjoin l with r on k delete { leftPred, rightPred };
var d  = lensdrop date determined by track default 2018 from j;
var s  = lensselect from l by fun (x) { x.quantity > 2 };
lensget l   lensput l with rows   lenscheck l   lensserial l with id
```

### Regex, XML and sessions

Covered in §2 (regex, XML) and §5/§11 (session types and primitives).

---

## 18. A complete file

**(sketch)** A small server program: a module with a session-typed service, a handler-based retry, a database query and a page. Every form is documented above; the file was not compiled, and it needs `--enable-handlers` and a database.

```links
# shop.links: run with  linx --enable-handlers --config=shop.config shop.links
module Price {
  typename Quote = [&| Ask: ?String.!Int.End, Bye: End |&];

  sig service : (Quote) ~> ()
  fun service(s) {
    offer (s) {
      case Ask(s) ->
        var (item, s) = receive(s);
        close(send(if (item == "latte") 250 else 300, s))
      case Bye(s) -> close(s)
    }
  }
}

typename Order = (id:Int, item:String, cents:Int);

var db = database "shop";
var orders = table "orders" with (id:Int, item:String, cents:Int)
             where id readonly from db;

sig cheap : (Int) -> [Order]
fun cheap(limit) server {
  query [20] {
    for (o <-- orders)
     where (o.cents < limit)
     orderby (o.cents)
      [o]
  }
}

sig retrying : (Int, Comp(a, {Fail:() => a |e})) -> Comp(a, {Fail:() => a |e})
fun retrying(n, m)() {
  handle (m()) {
    case <Fail => k> -> if (n > 0) retrying(n - 1, m)() else do Fail
    case x -> x
  }
}

fun quote(item) server {
  var c = fork(Price.service);
  var c = select Ask c;
  var (cents, c) = receive(send(item, c));
  close(c);
  cents
}

fun row((id=id, item=item, cents=cents) : Order) {
  <tr><td>{intToXml(id)}</td><td>{stringToXml(item)}</td><td>{intToXml(cents)}</td></tr>
}

fun mainPage(_) {
  var price = quote("latte");
  var list = retrying(3, fun () { switch (cheap(price)) {
                                    case [] -> do Fail
                                    case os -> os } })();
  page
    <html><body>
      <h1>Orders under {intToXml(price)} cents</h1>
      <table>{ for (o <- list) row(o) }</table>
    </body></html>
}

fun main() { addRoute("/", mainPage); servePages() }
main()
```

---

## 19. Syntax that changed recently or is unstable

| Version | Change |
| --- | --- |
| unreleased (`master`, 2025-06; `eio` branch, 2026-12) | No surface syntax changes found; OCaml 5.1.1 / 5.3.0 required |
| 0.9.8 (2023-11) | **Breaking**: handler clauses `case <Op(p) => k> -> …` and a plain `case x -> …` return clause replace `case Op(p, k) -> …` / `case Return(x) -> …`. Control-flow linearity syntax (`xlin`, `lindo`, `=@`, `~@`, `Row(Lin)`) behind `--track-control-flow-linearity` (CHANGES.md spells it `--control-flow-linearity`) |
| 0.9.7 (2022-07) | `effectname` aliases; `client`/`server` on local and anonymous functions; `Maybe` replaces `Option` (**breaking**) |
| 0.9.6 | `/\ [a, e::Row] { … }` type abstraction; temporal tables: keywords `valid`, `to`, `vt_insert`, `tt_insert`, `TemporalTable`, `using valid_time(…)`, `<-v-`, `<-t-` |
| 0.9.4 | **Breaking**: presence type arguments `T({:Int})`, `T({-})`; record/effect fields can no longer omit `()`; `Mono` restriction; recursive rows separate fields with `,`; `DateTime` type; `effect_sugar_policy`; relational lenses on by default |
| 0.9.2 | **Breaking**: no trailing `;` in blocks; switch functions behind `switch_functions=true` |
| 0.9.1 | `query [range] policy { … }`; the changelog says `plain`/`nested`, the current parser accepts `flat`, `nested`, `mixing`, `delat` |
| 0.9 (2019) | `mutual { … }` required for mutual recursion; FreezeML (`~x`, `~fun`, `$(e)`, `e@`), removing earlier explicit quantification; effect sugar; `import` vs `open` split, `open import` (**breaking**); record punning `(=x)`; primed identifiers `x'`; `End` linear |

Feature switches that change what parses or type-checks: `enable_handlers`, `session_exceptions` (needs handlers), `track_control_flow_linearity`, `switch_functions`, `effect_sugar` (+ `effect_sugar_policy`), `relational_lenses`, `mixing_norm`, `expose_session_fail`. Experimental: switch functions, mixing normaliser, control-flow linearity, the CP sugar.

Not established by any source read, so not documented here: a formal precedence for `:` relative to every operator beyond the grammar's `typed_expression` level, the exact semantics of `e : T <- U`, and whether the regex anchoring described by the old manual still holds.

## Sources

- Grammar and lexer: [`core/parser.mly`](https://github.com/links-lang/links/blob/master/core/parser.mly), [`core/lexer.mll`](https://github.com/links-lang/links/blob/master/core/lexer.mll) (read in full), [`core/shunting.ml`](https://github.com/links-lang/links/blob/master/core/shunting.ml) (operator table), `core/lib.ml` (primitive operators), `core/commonTypes.ml` (foreign languages), `core/basicsettings.ml`, `core/desugarSwitchFuns.ml`, `core/desugarLAttributes.ml`, `core/typeSugar.ml` (error messages), `prelude.links` (fixities, aliases, `assert`), at `master` `7100e2891346b5bae483fe9a02791c900047388a`.
- Documentation: [`doc/lang-ref/`](https://github.com/links-lang/links/tree/master/doc/lang-ref) (`lexical-syntax.rst`, `expressions.rst`, `modules.rst`), `doc/old/quick-help.pod` (literals, records, variants, XML, forms, database, regex, typing, kinds, formlets, concurrency), `doc/getting-started.rst`, `doc/settings.rst`, [`CHANGES.md`](https://github.com/links-lang/links/blob/master/CHANGES.md) (0.6–0.9.8 and unreleased, plus the `eio` branch's).
- Tests and examples: `tests/{operators,patterns,regex,freezeml,records,sessions,continuations,database,handlers}.tests`, `tests/fixity.links`, `tests/wikiparser.links`, `tests/database/factorials.links`, `examples/{factorial,todoDb,extensible-case}.links`, `examples/dictionary/*.links`, `examples/sessions/{calc,calc-cp,smtp}.links`, `examples/formsTest.links`, `examples/citations.links`.
- Wiki: "Control-flow linearity", "Effect Sugar", "Exceptions and Session Types", "JavaScript FFI", "Model-View-Update (Elm Architecture)", "Module System", "Temporal Databases", "Grouping and aggregation", "Relational Lenses", "Page splicing".
- GitHub API, 2026-12-20: latest release 0.9.8 (2023-11-16); last `master` commit 2025-06-20.
