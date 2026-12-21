# CUE: syntax

Describes CUE **v0.18.1** (2026-12-16) at language version `v0.18.0`, plus the experiments that release ships (`try`, `shortcircuit`, `functions`, `openlists`) and the `predicates` experiment on master (v0.19 preview).
Checked against the [CUE language specification on master](https://github.com/cue-lang/cue/blob/master/doc/ref/spec.md) (commit `9fa4058`, 2026-12-20; its examples are checked by `go test ./doc/ref`), the parser and scanner (`cue/parser/parser.go`, `cue/scanner/scanner.go`, `cue/token/token.go`) where the spec is silent or disagrees, and the [v0.17.0](https://github.com/cue-lang/cue/releases/tag/v0.17.0) and [v0.18.0](https://github.com/cue-lang/cue/releases/tag/v0.18.0) release notes. The site copy at [cuelang.org/docs/reference/spec](https://cuelang.org/docs/reference/spec/) is older text.

Back to [overview](overview.md). Blocks are **(real)** when copied from the spec, docs, release notes, proposals or test files, **(sketch)** when composed here from documented forms (not run). Spec examples marked `// =>` are the spec's own checked claims.

CUE is a JSON superset: every JSON file is a CUE file. Most "syntax" is therefore one construct, the struct, and a small expression language over values.

## 1. Lexical structure

### Comments

```cue
// The only comment form: a line comment. It acts like a newline.
a: 1 // trailing comments are fine

// A comment block directly above a field is its doc comment
// (kept by cue def, the Go API and the language server).
port: int
```

There are no block comments (`/* */`) and no special doc-comment marker; doc comments are a tooling convention over ordinary `//` comments (scanner: `/` followed by `/` is the only comment start).

### Identifiers

**(real, spec "Identifiers")**

```ebnf
letter      = unicode_letter | "_" | "$" .
identifier  = [ "#" | "_#" ] letter { letter | unicode_digit } .
```

```cue
a  _x9  fieldName  αβ  $ref     // regular identifiers ($ is a letter, spec since v0.17)
#Schema                          // definition: starts with #, not exported to data, closes when referenced
_hidden                          // hidden: starts with _, not exported, package-scoped
_#Private                        // hidden definition
__string                         // __ prefix: reserved; __x is the keyword form of predeclared x
_                                // not an identifier: top ("any value")
"x-y": 4                         // any string can be a label; string labels do not bind an identifier
```

### Commas, newlines and layout

Indentation is not significant. Commas terminate declarations and elements; the scanner inserts one at the end of a line whose last token is an identifier, keyword, `_|_`, a number or string literal, `)`, `]`, `}`, `?` or `...` (spec "Commas"). Since v0.17 this also applies between list elements.

```cue
a: 1, b: 2          // explicit commas on one line
c: 3                // newline inserts the comma
xs: [
	1
	2               // no commas needed in multi-line lists since v0.17
]
s: {x: 1, y: 2}
```

There are no semicolons in the grammar (`;` is scanned but unused).

### Keywords

**(real, spec "Keywords"; `cue/token/token.go` for the experimental ones)**

```
null   true   false              values; never usable as a reference to a field
package   import                 preamble only; afterwards usable as identifiers
for   in   if   let              comprehension clauses
try   else   otherwise           try experiment (v0.16+); `fallback` is the legacy alias of `otherwise`
func                             functions experiment (v0.18)
__*                              every identifier starting with __ is reserved
```

All keywords may be used as field labels (`if: 1`, `for: 2`). Predeclared identifiers (`int`, `string`, `len`, `self`, ...) are not keywords and can be shadowed; their `__int`-style forms cannot. Full list in [§5](#5-types).

## 2. Literals

### Numbers

**(real, spec "Numeric literals")**

```ebnf
int_lit     = decimal_lit | si_lit | octal_lit | binary_lit | hex_lit .
decimal_lit = "0" | ( "1" … "9" ) { [ "_" ] decimal_digit } .
multiplier  = ( "K" | "M" | "G" | "T" | "P" ) [ "i" ]
float_lit   = decimals "." [ decimals ] [ exponent ] | decimals exponent | "." decimals [ exponent ] .
```

```cue
42
170_141_183_460_469_231_731_687_303_715_884_105_727   // arbitrary precision; _ separators
0xBad_Face   0o755   0b0101_0001                       // hex, octal (0o only), binary
1.5G         // 1_500_000_000   SI multiplier (K M G T P)
1.3Ki        // 1331            IEC multiplier (Ki Mi Gi Ti Pi), truncated toward zero
0.   72.40   2.71828   1.e+0   6.67428e-11   1E6   .25   .12345E+5   // floats
```

`int` and `float` are disjoint: `1` is never a `float`, `1.0` never an `int`. Floats are decimal, not IEEE. (The spec's grammar names the multiplier production `si_it`, a typo for `si_lit`.)

### Strings and bytes

```cue
"text"                        // string: valid UTF-8 only
'bytes'                       // bytes: any byte sequence
"Hello, \(name)!"             // interpolation \( expr ) in all four quote forms
"\n \t \" \\ \/ \a \b \f \r \v 日 \U00008a9e"   // escapes
'\xff \377 ÿ'            // \x and octal escapes only in bytes (rejected in strings since v0.17)
#"This is not an \(interpolation)"#      // padded literal: the escape becomes \#
#"This is an \#(interpolation)"#
#"regex: \d+ and "quotes""#              // common for regexes
"""
    multi-line string: the closing quote's indentation
    is removed from every line; a trailing \
    joins this line with the next
    """
'''
    multi-line bytes
    '''
```

**(real, spec "String and byte sequence literals")**

```ebnf
interpolation        = "\" { `#` } "(" Expression ")" .
string_lit           = simple_string_lit | multiline_string_lit |
                       simple_bytes_lit | multiline_bytes_lit | `#` string_lit `#` .
multiline_string_lit = `"""` newline [ { unicode_value | interpolation | escaped_newline | newline } newline ] `"""` .
```

Interpolating a list or struct is an error; bools and numbers use their JSON form. The escaped newline in multi-line strings is new in v0.18.

### Other literals

```cue
true  false                   // bool
null                          // null: its own type, unordered with everything but _ and _|_
_                             // top: every value (lexically an identifier)
_|_                           // bottom: the error value
[1, 2, 3]                     // closed list (fixed length)
[1, 2, ...]                   // open list: at least two elements
[...int]                      // list type: any length, ints
[1, ...string]                // first element 1, rest strings
{a: 1, "b-c": 2}              // struct
{}                            // the most general struct
```

There are no character, tuple, map, set, range, regex, duration, symbol or unit literals. Tuples are fixed-length lists (`[string, int]`); maps are structs with a pattern constraint (`[string]: int`); regexes are strings used with `=~`/`!~`; durations are strings checked by `time.Duration` from the standard library.

Under `@experiment(openlists)` (v0.18): closed literals `#[1, 2]` and `#{a: 1}`; plain list literals outside definitions become open. **(real, openlists proposal)**

```cue
@experiment(openlists)
y: [3]
y: [_, 4]               // [3, 4]  (an error without the experiment)
x: #{a: 1} & {b: 2}     // error: b not allowed
```

## 3. Bindings and declarations

```cue
a: 1                      // field: label ":" value
a: int                    // the same field again: values unify (a: 1)
b: c: d: 2                // nested shorthand for b: {c: {d: 2}}
"quoted label": 3         // string label: reachable by selector, not by name
(k + "x"): 4              // dynamic field: label computed by an expression
name!: string             // required field constraint: must be supplied before export
port?: int                // optional field constraint: constrains port if present
_internal: 5              // hidden field: not exported, package-scoped
#Def: {x: int}            // definition: not exported, closed when referenced
let tmp = a + 1           // let: a name for an expression, never output; unique in its scope
```

**(real, spec "Field constraints": the order of the markers)**

```
{a: x} ⊑ {a!: x} ⊑ {a?: x}
```

There is no mutation and no reassignment: declaring a field twice unifies the two values, and differing concrete values conflict.

### Scoping and shadowing

Lexical, by blocks: universe, package (all files of a package share top-level fields), file (imports, top-level `let` and aliases), each struct literal, and each `for`/`let` clause. An inner declaration shadows an outer one. **(real, spec "Field declarations")**

```cue
a: {
    b: 2
    "s": 3

    c: b   // => 2
    e: a.s // => 3     string labels are only reachable through a selector
}
```

### Aliases (postfix `~`, language version v0.18.0)

**(real, spec "Aliases")**

```ebnf
Alias  = "~" ( identifier | "(" identifier [ "," ( identifier | "_" ) ] ")" ) .
```

```cue
"not an identifier"~(X): 4      // X names the field
result1: X                      // => 4

[string]~(K, V): { name: K, add1: V.value+1 }   // K = matched label, V = the field
foo: { value: 1 }               // => { name: "foo", value: 1, add1: 2 }

("my" + "Field")~(K, V): { label: K, foo: 42 }  // dual form on a dynamic field
value: V.foo                    // => 42

opt~X?: int                     // alias before the ? / ! marker (parser tests; see note)
```

`~X` is accepted and formatted to `~(X)`. The spec's `Label` production places the alias after the `?`/`!` marker, but the parser accepts `a~X?: 1` (and `b~(K,V)!: 2`), as the aliases-v2 proposal specifies.

### Value aliases with `self` (v0.18.0)

`self` names the innermost enclosing struct or list (top level if none). **(real, spec "Let declarations" and "`self`")**

```cue
foo: {
    let X = self
    x: X.a
}
bar: foo & {a: 1}           // => {a: 1, x: 1}

f: [ 1, 2, self[0] ]        // self in a list: f[0]
let Root = self             // the file's top level
```

### Destructuring

None. Values are reached by selector, index or comprehension.

## 4. Functions

Before v0.18 CUE has no user functions; it has builtin calls only. Since v0.18, `@experiment(functions)` adds them (preview; spec change proposed, not merged).

### Builtin calls

```cue
import "strings"

n: len([1, 2, 3])                  // 3        predeclared builtin
u: strings.ToUpper("abc")          // "ABC"    package function: pkg.Name(args)
v: strings.MinRunes(3)             // a bool-returning function with its first argument omitted
w: "hello" & strings.MinRunes(3)   //          is a validator (see §15)
q: div(7, 2)                       // 3        integer division is a builtin, not an operator
```

### The functions experiment

**(real, functions proposal 4484, "Syntax")**

```ebnf
FuncLit    = ClosedFunc | OpenFunc .
ClosedFunc = "func" "(" [ ParamList [ "," ] ] ")" [ "->" Expression ] [ ":" Expression ] .
OpenFunc   = "func" "(" [ ParamList "," ] "..." [ "," ] ")" [ "->" Expression ] .
ParamDecl  = [ identifier [ "~" identifier ] [ "!" | "?" ] ":" ] Expression [ "=" Expression ] { attribute } .
Argument   = [ identifier ":" ] Expression .
Arguments  = "(" [ Argument { "," Argument } [ "," ] ] [ "..." ] ")" .
```

**(real, functions proposal 4484, "Overview")**

```cue
@experiment(functions)

Sum: func(a: int, b: int) -> int: a + b   // params, optional -> result constraint, : body
p: Sum(1, 2)          // 3, by position
l: Sum(a: 1, b: 2)    // 3, by label
m: Sum(1, b: 2)       // 3, mixed; positional arguments first

// the five parameter forms
func(a: int)          // named: by position or label
func(a!: int)         // required, name-only
func(a?: int)         // optional, name-only; absent in the body when omitted; no default allowed
func(_~x: int)        // positional-only, called x in the body
func(int)             // anonymous positional

add: func(a: int, b: int = 10) -> int: a + b     // parameter default, written with =
d: add(1)             // 11

T: func(a: int, ...) -> number                   // no body: a function type; ... = open signature
f: T & (func(a: int, b: int) -> int: a + b)      // unify a type with a value to constrain it

g: add(1, ...)        // partial application: a function of b
apply: func(f: func(int) -> int, x: int) -> int: f(x)   // higher-order
```

Lambdas are the same `func` literal written inline. There are no variadics, operator sections or pipelines. Recursion (direct, mutual, or through a fixed-point combinator) is a structural-cycle error. `*` marks are rejected inside a parameter's own constraint or default. The `->` token exists only in files with the experiment.

## 5. Types

Types are values; "annotating" a field is unifying it with a type value.

```cue
a: int                    // a type as a value
a: 3                      // ... unified with data
b: int & >=0 & <100       // a refinement is a unification of constraints
c: "GET" | "POST"         // a literal union (enum)
d: string | *"x"          // a union with a default
e: [...string]            // list of strings
f: [string, int]          // fixed-length "tuple"
g: [string]: int          // map from string labels to ints
h: {name: string, tags?: [...string]}  // record
i: null | #Node           // optional value via a union with null
j: _                      // any value
k: _|_                    // no value (error); in an optional field: "must not be present"
```

**(real, spec "Predeclared identifiers")**

```
Functions  len close and or div mod quo rem error matchN matchIf
Types      null bool int float string bytes
           self      refers to the inner scope (v0.18.0)
Derived    number    int | float
           uint      >=0
           uint8     >=0 & <=255         int8   >=-128 & <=127
           uint16    >=0 & <=65535       int16  >=-32_768 & <=32_767
           rune      >=0 & <=0x10FFFF
           uint32  int32  uint64  int64  uint128  int128  float32  float64   (bounds)
```

`__closeAll` and `__reclose` are reserved builtins that `cue fix` inserts when migrating to v0.18; they are not for users. Under `@experiment(predicates)` (master, v0.19 preview) the builtins `exists`, `existsN`, `isValid`, `isConcrete` and `countN` are predeclared.

| Concept | CUE form |
| --- | --- |
| Literal type | the value itself: `"GET"`, `8080` |
| Union / sum | `a \| b` (disjunction) |
| Intersection | `a & b` (unification) |
| Optional | `x?: T` (field may be absent), or `null \| T` (value may be null) |
| Alias | a field or definition: `#Port: int & >0 & <=65535` |
| Generic | none; an open value unified with something more specific |
| Newtype / nominal | none; definitions are names for values, compared structurally |
| Function type | `func(int) -> int` (functions experiment) |
| Kinds, type-level operators | none beyond ordinary expressions |

## 6. Data type declarations

Every "type declaration" is a field, usually a definition.

```cue
// record / struct
#Person: {
	name!: string
	age?:  int & >=0
}

// enum
#Color: "red" | "green" | "blue"

// sum type: a disjunction of structs, discriminated by unification
#Shape: {kind: "circle", r: number} | {kind: "rect", w: number, h: number}

// recursive type: legal only when the recursion sits under a disjunction
#List: {head: _, tail: null | #List}

// "interface": an open definition any conforming struct satisfies
#Named: {name: string, ...}

// "inheritance" by spread (v0.18): extend without inheriting closedness
#Employee: {#Person..., employeeId!: string}

// "abstract" member that some other file must fill
#Base: {id!: string, kind: string}
```

**(real, master spec "Definitions and hidden fields")**

```cue
#D: {
    #OneOf...
    c: int // adds this field.
}
#OneOf: { a: int } | { b: int }
D1: #D & { a: 12, c: 22 }  // => { a: 12, c: 22 }
D2: #D & { a: 12, b: 33 }  // => error: empty disjunction
```

There are no classes, traits, type classes, instances, objects, ADT constructors, GADTs or deriving. Packages play the role of modules (§13).

## 7. Patterns

CUE has no `match`. Pattern-like forms are of three kinds: unification against a value, pattern constraints on labels, and comprehension guards.

```cue
// "match" a value against a shape: unify, and see if it is bottom
isCircle: (shape & {kind: "circle"}) != _|_           // historical existence test

// label patterns: [pattern]: value applies value to every matching field
a: {
    [=~"^i"]: int       // labels starting with i
    [>"c"]:   string    // labels after "c" lexically
    ["x" | "y"]: number // a disjunction of labels
    [string]: _         // every label
    [_]: _              // same (top matches any label)
}
```

**(real, spec "Pattern and default constraints")**

```cue
intMap: [string]: int
intMap: {
    t1: 43
    t2: 2.4  // => error: conflicting values 2.4 and int
}
```

Variable binding in a pattern is the alias `[pattern]~(K, V)` (§3). There are no wildcard, tuple, or-patterns or as-patterns beyond these. Since v0.18, `?` and `!` on a pattern constraint (`[string]?: int`) are rejected.

## 8. Expressions and control flow

There are no statements, loops, `return`, `break` or `continue`. Control flow is comprehensions.

### Comprehensions

**(real, spec "Comprehensions")**

```ebnf
Comprehension = Clauses StructLit .
Clauses       = StartClause { [ "," ] Clause } .
StartClause   = ForClause | GuardClause .
Clause        = StartClause | LetClause .
ForClause     = "for" identifier [ "," identifier ] "in" Expression .
GuardClause   = "if" Expression .
LetClause     = "let" identifier "=" Expression .
```

```cue
a: [1, 2, 3, 4]
b: [for x in a if x > 1 { x+1 }]  // => [3, 4, 5]

c: {
    for x in a
    if x < 4
    let y = 1 {
        "\(x)": x + y
    }
}
d: { "1": 2, "2": 3, "3": 4 }
```

```cue
for k, v in s { (k): v + 1 }     // struct: key and value (regular, non-optional fields only)
for i, x in xs { "\(i)": x }     // list: index and element
for x in xs { x }                // one identifier: the value
if env == "prod" { replicas: >=2 }   // conditional fields: if alone is a comprehension
[for x in xs if x > 0 { x }]      // list comprehension: body is embedded into the list
```

There is no `else` without the `try` experiment. Nested `for` clauses are a cross product.

### `try`, `else` and `otherwise` (try experiment, preview since v0.16)

**(real, "Trying the try experiment")**

```cue
@experiment(try)
package p

a?: int
try {
    b: a? + 1          // a? may be absent: the clause then yields nothing
} else {
    b: -1              // else: after a single if or try clause
}

try x = {
    value: a? + 1      // bind the tried value
} if x.value > 5 {
    b: x
}
```

**(real, try proposal 4019)**

```cue
x: try { foo?[a?.b]? } else { "fallback" }
```

The `?` reference marker (`a?`, `a.b?`, `a[i]?`) is valid only inside a `try`. After a comprehension with a `for` or several clauses, the fallback keyword is `otherwise` (renamed from `fallback` in v0.17; `fallback` is still accepted and rewritten). `else` after `if` also requires the experiment.

### Selectors, indexes, slices, calls

**(real, spec "Primary expressions")**

```ebnf
PrimaryExpr = Operand | PrimaryExpr Selector | PrimaryExpr Index | PrimaryExpr Arguments | PrimaryExpr "..." .
Selector    = "." (identifier | simple_string_lit) .
Index       = "[" Expression [ "," ] "]" .
```

```cue
obj.color          // selector
T."x-y"            // selector with a string label
m["foo"]           // index a struct by label
xs[1]              // index a list (0-based; out of range is an error)
f.p[i].x           // chained
math.Sin(x)        // qualified identifier + call
xs[1:3]            // slice: parsed and evaluated by the implementation, absent from the spec (unverified as supported)
```

### Embedding, blocks and `let`

```cue
x: {
	#Base              // embedding: unified with the struct around it (closes x if #Base is closed)
	#Mixin...          // spread embedding: unified without closedness (v0.18)
	let y = 2          // block-local name
	z: y * 2
}
"Hello \(#place)!"     // a file may embed a non-struct value: it becomes the file's output
#place: "world"
```

## 9. Operators

**(real, spec "Operators" and "Operator precedence"; `token.Precedence` agrees)**

```ebnf
Expression = UnaryExpr | Expression binary_op Expression .
UnaryExpr  = PrimaryExpr | unary_op UnaryExpr .
binary_op  = "|" | "&" | "||" | "&&" | rel_op | add_op | mul_op  .
rel_op     = "==" | "!=" | "<" | "<=" | ">" | ">=" | "=~" | "!~" .
add_op     = "+" | "-" .
mul_op     = "*" | "/" .
unary_op   = "+" | "-" | "!" | "*" | rel_op .
```

| Precedence | Operators | Meaning | Assoc. |
| --- | --- | --- | --- |
| highest | `.f` `[i]` `(args)` `x...` `x?` | selector, index, call, spread (v0.18), optional reference (try) | postfix |
| unary | `+x` `-x` `!x` | numeric sign, boolean not | prefix |
| unary | `*v` | default marker (inside a disjunction) | prefix |
| unary | `<v` `<=v` `>v` `>=v` `!=v` `==v` `=~re` `!~re` | bound: the set of values `x` with `x op v` | prefix |
| 7 | `*` `/` | product (numbers; `*` also repeats strings and bytes), quotient | left |
| 6 | `+` `-` | sum (`+` also concatenates strings and bytes), difference | left |
| 5 | `==` `!=` `<` `<=` `>` `>=` `=~` `!~` | comparison, regex match (RE2) | left |
| 4 | `&&` | conditional and | left |
| 3 | `\|\|` | conditional or | left |
| 2 | `&` | unification (meet) | left |
| 1 | `\|` | disjunction (join) | left |

```cue
23 + 3*x[i]
x == y+1 && y == z-1
2 | int                     // | binds loosest
"etc. "*3                   // => "etc. etc. etc. "
1 / 2                       // 0.5 (float); 4 / 2 is the int 2 since v0.18
>=0 & <=7 & >=3 & <=10      // >=3 & <=7
!=null & 1                  // 1
==[1, 2] & [1]              // _|_
"Wild cats" =~ "cat"        // true
*1 | 2                      // default 1
```

Integer division and remainder are the builtins `div`, `mod` (Euclidean) and `quo`, `rem` (truncated); the infix forms were removed in v0.17. `&&`/`||` evaluate both operands unless `@experiment(shortcircuit)` (v0.17 preview, stable from v0.19) is on. Comparing structs and lists with `==` works since `structcmp` became stable (v0.15); the spec's operator examples still list `{} == {}` as `_|_`. There are no user-defined operators, no `%`, `^` or bitwise operators.

## 10. Errors

Every error is the bottom value `_|_`. There is no throw or catch.

```cue
a: 1
a: 2                          // conflict: a: conflicting values 2 and 1
b: _|_                        // explicit bottom
c: 1/0 | error("infinity and beyond!: \(1/0)")       // error(msg): a bottom with a message (real, spec)
#Option: {"one" | "two" | "three" | error("invalid option \(self)")}   // (real, spec)
x: #Option & "four"           // => error: invalid option four

d: *xs[5] | "not found"       // "catch": a default over a possibly failing expression
                              // (hides every error in xs[5], typos included)
if s.port != _|_ { p: s.port }   // historical "does it exist?" test
try { p: s.port? }            // try experiment: only s.port's absence is tolerated
if exists(s.port) { p: s.port }  // predicates experiment (master): exists, isValid, isConcrete
```

There are no `defer`/`finally` forms. Assertions are constraints: `count: len(items) & >=1`. Incomplete values (not yet concrete) are a separate error class: valid for `cue eval`, rejected by `cue export`.

## 11. Effects, async and concurrency

None in the language. Effects are tasks in `*_tool.cue` files, run by `cue cmd`; tasks start when their inputs are concrete and run concurrently. **(real, `cue help commands`, abridged)**

```cue
// hello_tool.cue
package foo

import (
	"tool/exec"
	"tool/file"
)

command: hello: {                     // a command is a field under the top-level `command`
	echo: exec.Run & {                // a task: a struct unified with a task schema
		cmd:    ["echo", "Hello"]
		stdout: string
	}
	write: file.Append & {
		filename: "out.txt"
		contents: echo.stdout          // data dependency: runs after echo
	}
	last: exec.Run & {
		cmd:    "ls"
		$after: write                  // ordering without a data dependency
	}
}
```

Task packages: `tool/cli` (`Print`, `Ask`), `tool/exec` (`Run`), `tool/file` (`Read`, `Append`, `Create`, `Glob`, `Mkdir`, ...), `tool/http` (`Do`, `Get`, `Post`, `Put`, `Delete`, experimental `Serve`), `tool/os` (`Getenv`, `Setenv`, `Environ`, `Clearenv`). No async, generators, channels or cancellation syntax.

## 12. Ownership and memory syntax

None. Values are immutable; there are no references, pointers, allocation or unsafe forms.

## 13. Modules and visibility

**(real, spec "Source file organization", "Package clause", "Import declarations")**

```ebnf
SourceFile    = [ FileAttrs PackageClause "," ] [ FileAttrs ImportDecl "," { ImportDecl "," } ] { Declaration "," } .
PackageClause = "package" PackageName .
ImportDecl    = "import" ( ImportSpec | "(" { ImportSpec "," } ")" ) .
ImportSpec    = [ PackageName ] ImportPath .
ImportPath    = `"` ImportLocation [ ":" identifier ] `"` .
```

```cue
@experiment(try)                  // file attributes come before the package clause
package config                    // files of one package in a directory unify into one value
                                  // (package _ is the same as no package clause)
import (
	"strings"                     // standard library: strings, list, math, regexp, encoding/json, time, ...
	m "lib/math"                  // renamed import: m.Sin
	"example.com/schemas/k8s@v0"  // module path (major-version suffix)
	"example.com/x/defs:defs"     // explicit package name after a colon
)
```

| Visibility | Form |
| --- | --- |
| Exported and emitted as data | `foo: ...`, `"bar": ...` |
| Exported, not emitted | `#Foo: ...` (definitions) |
| Package-private, not emitted | `_foo`, `_#Foo` (hidden; `_x` in another package is a different field) |
| File-local | top-level `let` and aliases, import names |

**(real, spec "Exported identifiers")**

```cue
package mypackage

foo:   string  // visible outside mypackage
#Foo: {        // visible outside mypackage
    a:  1      // visible outside mypackage
    _b: 2      // not visible outside mypackage
    _#E: foo   // not visible outside mypackage
}
```

A module is a directory with `cue.mod/module.cue`, itself CUE. **(real, Central Registry tutorial)**

```cue
module: "glacial-tech.example/frostyapp@v0"
language: {
	version: "v0.17.0"
}
deps: {
	"github.com/cue-labs/examples/frostyconfig@v0": {
		v: "v0.0.1"
	}
}
```

File conventions: `*_tool.cue` is loaded only by `cue cmd`; `@if(tag)` before the package clause includes a file only when `-t tag` is set. A package may not import itself or import a package it does not use.

## 14. Metaprogramming syntax

There are no macros, quotes or splices. Comprehensions and templates generate structure (§8, §17); attributes carry metadata. **(real, spec "Attributes")**

```ebnf
attribute   = "@" identifier "(" attr_tokens ")" .
```

```cue
// File attribute
@experiment(try)

package example

// Package attribute
@protobuf(proto3)

myStruct1: {
    // Struct attribute
    @jsonschema(id="https://example.org/mystruct1.json")

    // Field attributes
    field: string @go(Field)
    attr:  int    @xml(,attr) @go(Attr)
}
```

Attributes accumulate under unification and never affect evaluation, except those read by the `cue` tool itself:

```cue
@version(v0.17.0)                       // language version for a file outside a module (v0.18; must be first)
@experiment(functions,openlists)        // enable experiments for this file
@if(prod)                               // build constraint: include the file only with -t prod
@extern(embed)                          // file opts in to embedding non-CUE files
package p

env:  *"dev" | string @tag(env)         // injected with: cue export -t env=prod
n:    int @tag(n, type=int)
docs: _ @embed(file=README.md, type=text)
cfgs: _ @embed(glob=*.json)
x:    {"y", @yaml(,tag="!Env")}         // declaration attribute (v0.18)
```

Other consumers: `@go(Name, type=...)` (Go generation), `@protobuf(1,string,name=x)`, `@jsonschema(...)`, `@deprecated()`, `@test(...)` (CUE's own test files). Reflection is through the Go API; a `reflect` standard package (`reflect.Field`, `reflect.Allows`) exists on master.

## 15. Specification and proof syntax

Constraints are the specification; there are no contracts, theorems, tactics or ghost code. Validators: **(real, spec "Builtin Validators")**

```cue
import "strings"

value1: "foo" & matchN(2, [string, !="bar", <4])        // => OK  exactly n schemas match
value2: 5 & matchN(>=1, [int, >10])                      // => OK
value: "hello" & matchIf(string, strings.MinRunes(4), >10)   // => OK  if / then / else
x: {a: 1} & matchIf({a: int}, {a: int, b!: int}, {a: string}) // => error: field is required but not present
```

```cue
// any bool-returning stdlib function, first argument omitted, is a validator
name: strings.MaxRunes(62) & =~"^[a-z]"
ports: list.UniqueItems()
max?: int & >min                  // cross-field constraint
min?: int & <max
```

Tests are not syntax: `cue vet` checks every constraint against concrete data. Subsumption ("is A at least as strict as B") is a Go API (`Value.Subsume`), not syntax.

## 16. Foreign interface

No FFI in the core language. Hosts reach CUE through the Go API (`cuecontext`, `Value.Unify`, `FillPath`, ...). One experimental foreign form: Wasm modules as builtins, enabled only in a `cue` built with the `cuewasm` tag. **(real, `cue/inject/wasm/doc.go`)**

```cue
@extern("wasm")
package p

add: _ @wasm("foo.wasm", abi=c, sig="func(int64, int64): int64")
```

Mapping to host types is by attribute: `@go(Name)`, `@protobuf(...)`.

## 17. Language-specific forms: unification, closedness, defaults, cycles

### Unification and disjunction

**(real, spec "Disjunction" and "Structs", `cue rows` tables)**

```cue
{a: int, a: 1}                         // {a: 1}   repeated labels unify
{a: >=1 & <=7} & {a: >=5 & <=9}        // {a: >=5 & <=7}
{a: 1} & {b: 2}                        // {a: 1, b: 2}
{a: 1} & {a: 2}                        // _|_
({a:1} | {b:2}) & {c:3}                // {a:1, c:3} | {b:2, c:3}   & distributes over |
("a" | "b") & "c"                      // _|_
```

### Defaults

**(real, spec "Default values")**

```cue
*"tcp" | "udp"                    // "tcp"
float | *1                        // 1
*string | 1.0                     // string
(*1|2) + (2|*3)                   // 4      defaults are taken by operators
(*1|2|3) & (1|*2|3)               // 1|2|3  // default is _|_  (cancelled)
(*"tcp"|"udp") & "tcp"            // "tcp"
{a: 1} | *{b: 1}                  // {b:1}
```

### Closedness

```cue
A: close({field1: string})        // close one level
#B: {x: int, ...}                 // definition closed recursively; ... reopens this level
#C: {[string]: int}               // closed, but every string label allowed by the pattern
D: {#B, y: 1}                     // error: embedding a closed value closes D (v0.18)
E: {#B..., y: 1}                  // ok: spread drops closedness (v0.18)
```

**(real, master spec "Definitions and hidden fields")**

```cue
#A: {a: int}
C: {
    #A...
    b: c: int
}
y: C
y: d: 3  // => OK  (the spread operator does not close C)
#C: {
    #A...
    b: c: int
}
w: #C.b
w: d: 3  // => error: d: field not allowed  (referencing #C closes b)
```

### Cycles

**(real, spec "Cycles")**

```cue
x: x                       // reference cycle: treated as _
a: b & { x: 1 }            // => { x: 1, y: 2, z: 3 }   struct cycles reach a fixed point
b: c & { y: 2 }
c: a & { z: 3 }

#List: {head: _, tail: null | #List}   // recursion under a disjunction: allowed
MyList: #List & { head: 1, tail: { head: 2 }}
```

```cue
a: b: a                    // error: a.b: structural cycle
```

### Evaluation commands (where "checking" happens)

```text
cue eval  file.cue        # evaluate; incomplete values allowed (-c to require concrete)
cue vet   . data.yaml     # validate; concrete by default; -d '#Schema' picks the schema
cue export --out yaml     # emit concrete data; definitions, hidden and optional fields dropped
cue def                   # consolidated CUE; --out jsonschema / openapi
cue fix --exp=explicitopen,aliasv2   # migrate old syntax
```

## 18. A complete file

**(sketch, language version v0.18.0; not run)**

```cue
@experiment(try)

// Package edge describes CDN routes for every environment.
package edge

import (
	"list"
	"strings"
)

// #Route is one path rule.
#Route: {
	path!:    =~"^/"
	origin!:  #Origin
	methods:  [...#Method] | *["GET", "HEAD"]
	cacheTTL: int & >=0 & <=86_400 | *300 // seconds
	auth?:    string
	headers: [string]: string
	try {
		headers: "x-auth": auth? // only when auth is present
	}
}

#Method: "GET" | "HEAD" | "POST" | "PUT" | "DELETE"
#Origin: =~#"^https://[a-z0-9.-]+$"#

// #Env adds environment-level settings to every route.
#Env: {
	name!:   "dev" | "staging" | "prod"
	domain!: string & strings.HasSuffix(".example.com")
	routes: [string]~(Key, _): #Route & {
		headers: "x-route": Key
	}
	let Self = self
	_count: len([for k, _ in Self.routes {k}])
	if name == "prod" {
		_count: >=1 // prod must define at least one route
	}
}

envs: [string]~(Name, _): #Env & {name: Name}

envs: prod: {
	domain: "www.example.com"
	routes: {
		home: {path: "/", origin: "https://web.internal.example.net"}
		api: {
			path:     "/api/"
			origin:   "https://api.internal.example.net"
			methods:  ["GET", "POST"]
			cacheTTL: 0
		}
	}
}

envs: dev: domain: "dev.example.com"

// Derived output: a flat route table, sorted by path.
table: list.Sort([for e in envs for k, r in e.routes {
	host:   e.domain
	path:   r.path
	ttl:    r.cacheTTL
	verbs:  strings.Join(r.methods, ",")
	banner: """
		route \(k) on \(e.name)
		"""
}], {x: {}, y: {}, less: x.path < y.path})

// Optional override from the command line: cue export -t maxTTL=60
_maxTTL: *86_400 | int @tag(maxTTL, type=int)
for i, t in table {
	_checks: "\(i)": t.ttl & <=_maxTTL
}
```

## 19. Syntax that changed recently or is unstable

| Version | Change |
| --- | --- |
| v0.15.0 | `structcmp` stable: `==`/`!=` on structs and lists, and `==` as a unary bound |
| v0.16.0 | `try` experiment: `try` clause, `?` optional references, `else`/`fallback` (preview, still) |
| v0.17.0 | Commas optional between multi-line list elements; `$` documented as a letter; trailing comma/newline allowed in an index |
| v0.17.0 | Removed: infix `div`, `mod`, `quo`, `rem` (use the builtins) |
| v0.17.0 | `try`: `fallback` renamed to `otherwise` (old keyword still accepted and rewritten) |
| v0.17.0 | Scanner: octal and hex escapes rejected in strings (bytes only); SI multiplier after a bare `0` allowed |
| v0.17.0 | `shortcircuit` experiment (preview; stable planned for v0.19) |
| v0.18.0 | `explicitopen` stable: embedding a closed value closes the struct; postfix spread `x...` |
| v0.18.0 | `aliasv2` stable: postfix `~X` / `~(K,V)` aliases and `self`; old `X=` aliases rejected |
| v0.18.0 | Removed: `?`/`!` markers on pattern constraints (`[string]?: int`) |
| v0.18.0 | `@version(...)` file attribute; file attributes honoured between `package` and imports; `@yaml` as a declaration attribute; escaped newlines in multi-line strings; `==`/`!=` bounds on booleans (`!=true`) |
| v0.18.0 | `functions` experiment (`func`, `->`, labeled arguments, partial application with `...`) |
| v0.18.0 | `openlists` experiment (`#[...]`, `#{...}`, open list literals, `close` on lists; index a definition named `#` as `(#)[i]`) |
| v0.18.1 | No syntax changes |
| master (v0.19 preview) | `predicates` experiment (`exists`, `existsN`, `isValid`, `isConcrete`, `countN`) |

Removed long ago and still seen in old code: `X=label` and `[K=string]` aliases (rejected from language version v0.18.0; `cue fix --exp=aliasv2` rewrites them), `<-` in comprehensions (the token is still scanned), `::` definitions. Migration: `cue mod upgrade` or `cue fix --exp=explicitopen,aliasv2`.

Unknowns: slice expressions `xs[a:b]` are parsed and evaluated but are not in the spec; the default constraint `...T` in structs is specified but "not yet implemented" (spec); the predicates' exact signatures beyond `exists(ref)` and `isConcrete(ref)` were not verified.

## Sources

All read 2026-12-20.

- CUE language specification, master (read in full): https://github.com/cue-lang/cue/blob/master/doc/ref/spec.md; site copy https://cuelang.org/docs/reference/spec/
- Parser, scanner and tokens (master): https://github.com/cue-lang/cue/tree/master/cue/parser, https://github.com/cue-lang/cue/tree/master/cue/scanner, https://github.com/cue-lang/cue/blob/master/cue/token/token.go
- Experiment registry: https://github.com/cue-lang/cue/blob/master/internal/cueexperiment/file.go
- Release notes v0.17.0, v0.18.0, v0.18.1: https://github.com/cue-lang/cue/releases
- Proposals: functions https://github.com/cue-lang/proposal/blob/main/designs/language/4484-functions.md, aliases v2 https://github.com/cue-lang/proposal/blob/main/designs/language/4014-aliases-v2.md, try https://github.com/cue-lang/proposal/blob/main/designs/language/4019-try.md, openlists https://github.com/cue-lang/proposal/blob/main/designs/language/4500-openlists.md
- "Trying the try experiment": https://cuelang.org/docs/howto/try-try-experiment/
- `cue help commands`: https://cuelang.org/docs/reference/command/cue-help-commands/; tool packages https://github.com/cue-lang/cue/tree/master/pkg/tool
- Modules reference https://cuelang.org/docs/reference/modules/; Central Registry tutorial https://cuelang.org/docs/tutorial/working-with-the-central-registry/
- Attribute how-tos: embedding files https://cuelang.org/docs/howto/embed-files-in-cue-evaluation/, tag injection https://cuelang.org/docs/howto/inject-value-into-evaluation-using-tag-attribute/
- Standard library sources (`list.UniqueItems`, `strings`, `encoding/yaml`): https://github.com/cue-lang/cue/tree/master/pkg
- `cue/inject/wasm/doc.go`: https://github.com/cue-lang/cue/blob/master/cue/inject/wasm/doc.go
