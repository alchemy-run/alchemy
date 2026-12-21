# Nix: syntax

Describes the Nix language as implemented by Nix 2.36 (`master` at `2984107c`, 2026-12-20), with Nixpkgs `lib` and NixOS module conventions as of NixOS 26.11, and the Lix 2.96 differences where they affect syntax.
Checked against the Nix manual's [language chapter](https://nix.dev/manual/nix/latest/language/) (`doc/manual/source/language/*.md`), the grammar [`src/libexpr/parser/parser.y`](https://github.com/NixOS/nix/blob/master/src/libexpr/parser/parser.y) and lexer `src/libexpr/parser/lexer.cc`, the [flake format](https://nix.dev/manual/nix/latest/command-ref/new-cli/nix3-flake) (`src/nix/flake.md`), Nixpkgs `lib/{options,modules,types}.nix`, and the [Guix manual, "G-Expressions"](https://guix.gnu.org/manual/en/html_node/G_002dExpressions.html).

Back to [overview](overview.md). Blocks are labelled **(real)** (copied from the manual, the grammar or Nixpkgs, as named) or **(sketch)** (composed from documented forms, not run). Nix was not run for this page. Nix is an expression language: a file is one expression, and there are no statements.

## 1. Lexical structure

### Comments

```nix
# line comment, to end of line                                  (real, manual "Comments")
/* block comment,
   may span lines */
/* /* nope */ */ 1      # error: block comments do not nest     (real)
/* /* nested *\/ */ 1   # 1: escape the inner close by hand      (real)

/**
  Doc comment (RFC 145): a block comment opened with two stars,
  placed directly before a binding or lambda. `nix repl` shows it with :doc (since 2.24).

  # Example
  ```nix
  double 2 => 4
  ```
*/
double = x: x * 2;
```

The lexer recognises doc comments as `/**` not followed by `/` or `*` (`DCOM` in `lexer.cc`). Their body is Markdown, conventionally with `# Inputs`, `# Type`, `# Examples` headings in Nixpkgs.

### Identifiers and names

```
identifier ~ [A-Za-z_][A-Za-z0-9_'-]*          (real, manual "Identifiers")
name       → identifier | string                (attribute names, let bindings, inherit)
```

```nix
foo  foo-bar  foo'  _private  x2  callPackage   # identifiers (ASCII only)
{ "foo bar" = 1; "$!@#?" = 2; }                 # any string is a valid attribute name
{ foo = 1; }."foo"                              # same name as .foo
a-b      # one identifier, not subtraction: write a - b with spaces
```

Naming conventions (not enforced): `camelCase` for functions and most attributes; `kebab-case` for package attribute names (`pkgs.hello-world`); a leading `_` for internal attributes (`_module`, `_type`); double leading underscores for interpreter-known names (`__functor`, `__toString`, `__structuredAttrs`).

### Whitespace and layout

Whitespace is insignificant except in two places: it separates list elements, and function application is juxtaposition. There is no indentation sensitivity (except inside `''…''` strings, whose common indentation is stripped). Every binding in a set or `let` ends with `;`. Lists have no separators.

```nix
[ 1 2 (f x) ]      # three elements
[ 1 2 f x ]        # four elements: f and x            (real point, manual "List")
f x y              # (f x) y
{ a = 1; b = 2; }  # the last ; is required
```

### Keywords

```
assert  else  if  in  inherit  let  or  rec  then  with      # reserved (real, manual "Keywords")
...                                                         # token: ellipsis in set patterns
```

`or` is reserved but, for backwards compatibility, still parses as an identifier in some positions (`map or [ … ]` calls a function named `or`); the parser warns on this "cursed or", and Lix 2.95 deprecates it (`or-as-identifier`).

Names that look like keywords but are ordinary bindings in the global scope, and therefore shadowable in C++ Nix:

```nix
true  false  null                   # constants
builtins                            # the set of all built-in functions
import  derivation  throw  abort  toString  map  removeAttrs  isNull
baseNameOf  dirOf  placeholder  scopedImport  break
fetchGit  fetchTarball  fetchTree  fetchMercurial  fromTOML   # global builtins (real, primops.cc .name list)
```

Interpreter-special names:

```nix
__curPos                    # a set { file; line; column; } for this position (parser special-case)
__functor  __toString       # protocols on attribute sets (§6)
outPath                     # a set with outPath interpolates as that string (§2)
__sub __mul __div __lessThan  # what `-` `*` `/` `<` desugar to: variable lookups (§9)
__overrides                 # magic attribute in `rec` sets (old; Lix error since 2.95)
body                        # result attribute of the ancient `let { … }` (§3)
```

## 2. Literals

### Numbers

```nix
123            # int: signed 64-bit; decimal only (no hex, octal, binary, separators or suffixes)
0  007         # leading zeros allowed in ints
-5             # not a literal: unary minus applied to 5
               # so -9223372036854775808 cannot be written directly
3.141          # float: IEEE 754 64-bit
1.             # float (digits after the dot are optional when the int part is non-zero)
.27e13         # float without leading zero (Lix 2.95 warns: floating-without-zero)
1.5e-3  2.0E+4 # exponent
```

Lexer rules **(real, `lexer.cc`)**:

```
INT   = [0-9]+;
FLOAT = (([1-9][0-9]* "." [0-9]*) | ("0"? "." [0-9]+)) ([Ee][+-]?[0-9]+)?;
```

Integer overflow and division by zero are evaluation errors, not wrap-around.

### Strings

```nix
"hello"                         # double-quoted; may span lines
"say \"hi\"\n\t\\ \${not}"      # escapes: \" \\ \n \r \t, and \${ for a literal ${
"$${PATH}"                      # $${ is literal: "$${PATH}" (handy for Make/Bash)
"\q"                            # any other \c is just c (Lix 2.95 warns: broken-string-escape)
"x = ${toString 1}"             # interpolation: ${ expr }
```

Indented strings strip the minimal common indentation (spaces only, not tabs); a newline right after the opening `''` is dropped. **(real, manual "String literals")**

```nix
''
  This is the first line.
  This is the second line.
    This is the third line.
''
# "This is the first line.\nThis is the second line.\n  This is the third line.\n"

''
  echo ''${PATH}      # ''${  → literal ${
  echo '''            # '''   → literal ''
  echo ''$            # ''$   → literal $
  echo ''\n           # ''\n ''\r ''\t → escapes; ''\c → c
  echo $${x}          # $${   → literal $${
''
```

The interpolated expression must be a string, a path (copied to the store, yielding its store path), or a set with `__toString` (preferred) or `outPath`; anything else is `error: cannot coerce a set to a string`. A derivation interpolates to its first output's path.

```nix
"${./foo}"             # "/nix/store/2hhl…-foo": the directory is copied   (real)
"${pkgs.hello}"        # "/nix/store/qnlr…-hello-2.12.1"                    (real)
let a = { value = 1; __toString = self: toString (self.value + 1); }; in "${a}"   # "2" (real)
```

Strings carry a context (§17.1); there is no separate character type and no byte-string literal. Strings are byte sequences; there is no Unicode-aware literal syntax.

### URI literals

```nix
http://example.org/foo.tar.bz2    # the string "http://example.org/foo.tar.bz2"
```

```
URI = [a-zA-Z][a-zA-Z0-9+\-.]* ":" [a-zA-Z0-9%/?:@&=+$,\-_.!~*']+;     (real, lexer.cc)
```

Discouraged; controlled by `lint-url-literals` (warn or fatal) since 2.34, and a parse error by default in Lix since 2.92.

### Paths

```nix
./builder.sh          # relative to the directory of the file containing it
../lib/default.nix
./.                   # the current directory
/etc/passwd           # absolute (lint-absolute-path-literals can warn)
~/.config             # home-relative; forbidden in pure evaluation
<nixpkgs>             # lookup path: resolved through $NIX_PATH / builtins.nixPath
<nixpkgs/lib>         # lookup path with a suffix
./${name}-${v}.nix    # interpolated path (a / must come before the first ${)
builder.sh            # NOT a path: selects attribute sh of variable builder
foo/bar               # a path, but lint-short-path-literals suggests ./foo/bar
./dir/                # error: path has a trailing slash
```

```
PATH_CHAR = [a-zA-Z0-9._\-+];
PATH      = PATH_CHAR* ("/" PATH_CHAR+)+ "/"?;
SPATH     = "<" PATH_CHAR+ ("/" PATH_CHAR+)* ">";                (real, lexer.cc)
```

`<p>` desugars to `builtins.findFile builtins.nixPath "p"`. Paths are a distinct type from strings: `./a + "/b"` is a path; `"a" + ./b` copies `./b` to the store and gives a string.

### Booleans, null

```nix
true  false  null        # ordinary bindings in the global scope (also builtins.true …)
```

### Lists

```nix
[ ]
[ 123 ./foo.nix "abc" (f { x = y; }) ]   # heterogeneous; function calls need parentheses (real)
```

Lists are lazy in elements and strict in length. There is no index syntax (`builtins.elemAt xs 0`, `builtins.head`).

### Attribute sets (the only record, map and object)

```nix
{ }
{ x = 123; text = "Hello"; y = f { bla = 456; }; }   # (real)
{ a.b.c = 1; a.b.d = 2; }                            # attribute paths: { a = { b = { c = 1; d = 2; }; }; }
{ "foo ${bar}" = 123; }                              # string name with interpolation
{ ${name} = 123; }                                   # dynamic name
{ ${if c then "bar" else null} = true; }             # null name: attribute omitted (real)
rec { x = y; y = 123; }                              # recursive set (§3)
```

A name may appear once per set (`error: attribute 'x' already defined at …`); attribute-path definitions into the same literal set are merged at parse time.

### Not in the language

No character, regex, byte, set, tuple, range, duration, symbol or map literals beyond the above. Regexes are strings passed to `builtins.match`/`builtins.split` (POSIX extended); ranges are `lib.range 1 10` or `builtins.genList`; tuples are lists or sets.

## 3. Bindings and declarations

All bindings are immutable and lazy (a binding is a thunk until used).

```nix
let                                  # let … in: bindings visible in each other and in the body
  x = "foo";
  y = "bar";
  f = n: n + 1;                      # functions are values; bind them to name them
in x + y                             # "foobar" (real)

let a = 1; in let a = 2; in a        # 2: nested let shadows
let a = 1; a = 2; in a               # error: attribute 'a' already defined
let ${n} = 1; in 0                   # error: dynamic attributes not allowed in let

let { foo = bar; bar = "baz"; body = foo; }   # ancient let: a rec set, result is `body`
                                              # "should not be used in new code"; Lix 2.95: error
```

`inherit` copies bindings from the enclosing scope or from a set, in sets and in `let`. **(real, manual "Inheriting attributes")**

```nix
let x = 123; in { inherit x; y = 456; }       # { x = 123; y = 456; }
{ inherit x y z; inherit (src-set) a b c; }   # = { x = x; y = y; z = z; a = src-set.a; … }
let inherit (builtins) attrNames; in attrNames { a = 1; }
{ inherit "x"; }                              # a string name is allowed …
{ inherit ${x}; }                             # … error: dynamic attributes not allowed in inherit
```

`rec { … }` puts the set's own attributes in scope; a plain set does not.

```nix
rec { x = y; y = 123; }.x     # 123
{ x = y; y = 123; }.x         # refers to an outer y, or error: undefined variable 'y'
rec { x = y; y = x; }.x       # error: infinite recursion encountered
```

`with e1; e2` brings the attributes of a set into scope with the lowest priority: it never shadows `let`, `rec` or parameter bindings, only outer `with`s. **(real, manual "With-expressions")**

```nix
let as = { x = "foo"; y = "bar"; }; in with as; x + y        # "foobar"
let a = 3; in with { a = 1; }; let a = 4; in with { a = 2; }; a    # 4
with { a = "outer"; }; with { a = "inner"; }; a              # "inner"
```

Scoping is lexical; explicit definitions (`let`, `rec`, function parameters) replace any definition, implicit ones (`with`) replace only other implicit ones (manual, "Scoping rules"). There are no constants as distinct from bindings, no mutation, no destructuring outside function heads (§7).

## 4. Functions

Every function takes exactly one argument; `pattern: body` is the only definition form. Functions are anonymous.

```nix
x: x + 1                          # identifier pattern
x: y: x + y                       # curried: two arguments
{ x, y }: x + y                   # set pattern: exactly x and y
{ x, y, ... }: x + y              # at least x and y
{ x, y ? "foo", z ? "bar" }: z + y + x     # defaults make attributes optional (real)
{ a, b, }: a + b                  # trailing comma allowed (grammar: formals ',' '}')
{ }: 1                            # accepts only the empty set
{ ... }: 1                        # accepts any set
args@{ x, y, ... }: x + y + args.a         # bind the whole argument too
{ x, y, ... }@args: x + y + args.a         # same, @ on the right
{ x, y ? [ x ] }: y               # parameters are in scope in defaults (real)
args@{ x ? args.a, ... }: x       # so is the @-name (real)
{ x, x }: x                       # error: duplicate formal function argument 'x'
```

`args@` binds the argument as passed: it does not include defaults. **(real)**

```nix
let f = args@{ a ? 23, ... }: [ a args ]; in f { }   # [ 23 { } ]
```

Application, partial application, operators as functions:

```nix
f x                               # application by juxtaposition, left-associative
(concat "foo")                    # partial application: currying is the only form
map (concat "foo") [ "bar" "bla" ]    # [ "foobar" "foobla" ]   (real)
builtins.add 1 2                  # operators have builtin counterparts:
builtins.sub  builtins.mul  builtins.div  builtins.lessThan  builtins.bitAnd  builtins.bitOr  builtins.bitXor
1 |> builtins.add 2 |> builtins.mul 3     # 9: pipe into (experimental, since 2.24)
builtins.add 1 <| builtins.mul 2 <| 3     # 7: pipe from (experimental)
```

No named arguments other than set patterns, no variadics (pass a list or set), no implicit parameters (the nearest is `callPackage`, §17.4). Recursion is through `let` or `rec`:

```nix
let fact = n: if n == 0 then 1 else n * fact (n - 1); in fact 5   # 120
let f = x: f (x + 1); in f 0     # error: stack overflow; max-call-depth exceeded (real)
```

Callable sets: a set with `__functor = self: arg: …` can be applied. **(real)**

```nix
let add = { __functor = self: x: x + self.x; };
    inc = add // { x = 1; };
in inc 1        # 2
```

Reflection on a function's set pattern: `builtins.functionArgs ({ x, y ? 1 }: x)` is `{ x = false; y = true; }` (name → has default); `builtins.functionArgs (x: x)` is `{ }`.

## 5. Types

There is no type syntax: no annotations, declarations, generics, aliases or newtypes. Every value has one of ten runtime types, checked when an operation forces it.

```nix
builtins.typeOf 1          # "int"
builtins.typeOf 1.0        # "float"
builtins.typeOf true       # "bool"
builtins.typeOf "s"        # "string"
builtins.typeOf ./.        # "path"
builtins.typeOf null       # "null"
builtins.typeOf { }        # "set"
builtins.typeOf [ ]        # "list"
builtins.typeOf (x: x)     # "lambda"   (builtins report "lambda" too)
# "external": values created by plugins only
builtins.isInt  isFloat  isBool  isString  isPath  isNull  isAttrs  isList  isFunction
```

Optionals are `null` or a missing attribute (`s.x or default`, `s ? x`). Unions, sums and literal types do not exist in the language.

In practice the type language of Nix code is the Nixpkgs module system's **option types**: runtime values that check and merge definitions (§17.6). **(sketch, names from `lib/types.nix`)**

```nix
with lib.types;
bool  int  float  number  str  path  package  port  anything  raw
ints.between 1 10   ints.unsigned   ints.u16   nonEmptyStr   strMatching "[a-z]+"
enum [ "debug" "info" ]                     # a literal-union, checked at merge
nullOr str                                  # an optional
listOf str   attrsOf int   lazyAttrsOf int   functionTo str      # generic containers
either str int   oneOf [ str int ]          # unions (first shallow match wins)
attrTag { a = mkOption { type = str; }; }   # tagged union: a one-key set
submodule { options = { … }; }              # a record type
coercedTo str (s: [ s ]) (listOf str)       # coercion
addCheck int (x: x > 0)                     # refinement
types.lines   types.commas                  # strings that merge by joining
```

Nickel, a separate language from the same community, is where Nix-like records get static types (`{ total : Number; a }` row types); see [type-system](type-system.md#9-typing-efforts).

## 6. Data type declarations

None in the language. Data is attribute sets and lists; behaviour is attached by convention.

```nix
{ _type = "if"; condition = c; content = x; }       # tagged variant (what lib.mkIf returns)
lib.isType "option" v                               # dispatch on the tag (Nixpkgs lib)

{ type = "derivation"; outPath = "/nix/store/…"; drvPath = "…"; name = "…"; }   # a "package"
{ outPath = ./src; }                                # interpolates as a path (flake inputs use this)
{ __toString = self: "custom"; }                    # interpolates via the function
{ __functor = self: x: …; }                         # callable object
```

"Classes" and "instances" are functions over sets with a fixed point (§17.4):

```nix
let
  base  = final: { name = "base"; greeting = "hi from ${final.name}"; };
  child = final: prev: { name = "child"; };        # an overlay: override one field
in (lib.fix (lib.extends child base)).greeting      # "hi from child": late binding
```

Modules as types: `types.submodule`, `types.deferredModule`. Deriving: none (option documentation and `--help`-like output are derived from option declarations by the module system).

## 7. Patterns

The only patterns are function parameter patterns (§4). There is no `match`/`case`, and patterns do not nest.

```nix
x: …                      # variable (matches anything)
{ a, b }: …               # record, closed
{ a, b ? 0, ... }: …      # record, open, with default
whole@{ a, ... }: …       # as-pattern
_: 42                     # `_` is an ordinary identifier, used as a wildcard by convention
{ a = { b }; }: …         # error: no nested patterns
```

Everything else is done with conditionals, `?`, `or`, `builtins.typeOf`, and regex matching:

```nix
builtins.match "([a-z]+)-([0-9.]+)" "hello-2.12"     # [ "hello" "2.12" ]; no match → null
builtins.split "(,)" "a,b"                            # [ "a" [ "," ] "b" ]
if v ? drop then … else if v ? forward then … else …  # dispatch on an attrTag value
```

## 8. Expressions and control flow

```nix
if e1 then e2 else e3        # else is mandatory; e1 must be a bool
assert e1; e2                # e2 if e1, else evaluation error (§10)
let … in e                   # §3
with e1; e2                  # §3
e.a.b or d                   # selection with default (§9)
e ? a.b                      # has-attribute test
( e )                        # grouping
```

There are no loops, `break`/`continue`, `return`, blocks or comprehensions. Iteration is recursion or higher-order builtins:

```nix
map (x: x * 2) [ 1 2 3 ]                        # [ 2 4 6 ]
builtins.filter (x: x > 1) [ 1 2 3 ]            # [ 2 3 ]
builtins.foldl' (acc: x: acc + x) 0 [ 1 2 3 ]   # 6 (forces each accumulator)
builtins.genList (i: i * i) 4                   # [ 0 1 4 9 ]
builtins.concatMap (x: [ x x ]) [ 1 2 ]         # [ 1 1 2 2 ]
builtins.mapAttrs (n: v: v + 1) { a = 1; }      # { a = 2; }
builtins.listToAttrs [ { name = "a"; value = 1; } ]   # { a = 1; }
builtins.attrNames { b = 1; a = 2; }            # [ "a" "b" ] (sorted)
builtins.genericClosure { startSet = [ { key = 1; } ]; operator = x: [ ]; }   # worklist fixpoint
lib.mapAttrsToList  lib.filterAttrs  lib.foldr  lib.optional  lib.optionals  lib.optionalString
```

Evaluation control:

```nix
builtins.seq a b          # force a to weak head normal form, return b
builtins.deepSeq a b      # force a completely, return b
```

There is no do-notation; `let … in` is the sequencing form, and because the language is pure and lazy, order of bindings does not matter.

## 9. Operators

The complete table, tightest first. **(real, manual "Operators"; grammar `parser.y`)**

| Prec | Operator | Syntax | Assoc |
| --- | --- | --- | --- |
| 1 | Attribute selection | *e* `.` *attrpath* [ `or` *e* ] | none |
| 2 | Function application | *f* *e* | left |
| 3 | Arithmetic negation | `-` *e* | none |
| 4 | Has attribute | *e* `?` *attrpath* | none |
| 5 | List concatenation | *e* `++` *e* | right |
| 6 | Multiplication, division | *e* `*` *e*, *e* `/` *e* | left |
| 7 | Addition, subtraction; string, path concatenation | *e* `+` *e*, *e* `-` *e* | left |
| 8 | Logical negation | `!` *e* | none |
| 9 | Update | *e* `//` *e* | right |
| 10 | Comparison | `<` `<=` `>` `>=` | none |
| 11 | Equality | `==` `!=` | none |
| 12 | Logical AND | *e* `&&` *e* | left |
| 13 | Logical OR | *e* <code>\|\|</code> *e* | left |
| 14 | Logical implication | *e* `->` *e* | right |
| 15 | Pipe (experimental) | *e* <code>\|></code> *f*, *f* <code>&lt;\|</code> *e* | left, right |

```nix
{ a = "Foo"; }.c.d.e or "Xyzzy"      # "Xyzzy": or covers the whole path (real)
s.${name}   s."quoted name"          # dynamic and string selection
s ? a.b    s ? ${n}                  # false if any prefix is missing
[ 1 ] ++ [ 2 ]                       # [ 1 2 ]
{ a = 1; b = 1; } // { b = 2; }      # { a = 1; b = 2; }: right-biased, shallow, strict in both sets
1 + 2.0                              # 3.0: int and float mix to float
"a" + "b"   ./a + "/b"   "x" + ./y   # string, path (path result), string (copies ./y)
A || B && C || D && E                # A || (B && C) || (D && E)     (real)
false -> throw "never evaluated"     # true: -> is lazy in its right side (real)
a < b < c                            # parse error: comparison is non-associative
1 |> f <| 2                          # parse error: the two pipe directions do not mix
```

Semantics worth knowing: `<`, `<=`, `>`, `>=` are all defined via `<` (`a <= b` is `!(b < a)`); comparison is numeric, lexicographic for strings and paths, element-wise for lists. `==` compares sets and lists structurally, functions are never equal except when compared inside a container (identity short-circuit, so `[ f ] == [ f ]` is `true` while `f == f` is `false`).

`-`, `*`, `/` and `<` are desugared to calls of the variables `__sub`, `__mul`, `__div`, `__lessThan` (grammar: `ExprVar(state->s.sub)`), so in C++ Nix a binding of those names shadows the operator; Lix rejects shadowing them (`shadow-internal-symbols`). No user-defined operators exist.

## 10. Errors

```nix
throw "message"                    # evaluation error; catchable by tryEval
abort "message"                    # fatal; never catchable
assert cond; e                     # error if cond is false; catchable
builtins.tryEval (throw "x")       # { success = false; value = false; }  (message is hidden on purpose)
builtins.tryEval 1                 # { success = true; value = 1; }
builtins.addErrorContext "while doing X" e   # adds a line to the trace if e fails
builtins.trace "msg" e             # prints msg to stderr, returns e
builtins.traceVerbose "msg" e      # only with --trace-verbose
builtins.warn "msg" e              # prints a warning; fatal with --abort-on-warn (since 2.23)
builtins.break e                   # enter the debugger (with --debugger)
```

Nixpkgs `lib` helpers:

```nix
lib.throwIf  (x < 0) "x must be non-negative" e
lib.throwIfNot (x >= 0) "…" e
lib.assertMsg (x >= 0) "x must be non-negative"     # use as: assert lib.assertMsg …; e
lib.assertOneOf "level" level [ "debug" "info" ]
lib.warnIf deprecated "use foo instead" e
```

Type errors, missing attributes and infinite recursion are not catchable. There is no `finally`/`defer` (nothing to release), no result type and no `?`-style sugar; `or` and `?` handle absence. Module-level checks are data (`assertions`, `warnings`, §17.6).

```
error: infinite recursion encountered                         (real, let x = x; in x)
error: stack overflow; max-call-depth exceeded                (real)
error: cannot coerce a set to a string: { }                   (real)
error: attribute 'c' missing                                  (sketch: { a = 1; }.c)
```

## 11. Effects, async and concurrency

None in the language: no effect declarations, handlers, async, generators, tasks, channels or cancellation. Evaluation is pure in pure mode (the default for flakes); outside it, a few builtins read the world:

```nix
builtins.currentTime  builtins.currentSystem  builtins.getEnv "HOME"  builtins.nixPath   # impure
builtins.readFile ./x  builtins.readDir ./.  builtins.pathExists ./x  builtins.readFileType ./x
import ./x.nix                                   # read and evaluate a file (memoised per path)
builtins.fetchGit { url = "…"; rev = "…"; }      # pure only with a rev / hash
builtins.toFile "name" "contents"                # writes a store path during evaluation
derivation { … }                                 # writes a .drv during evaluation (§17.1)
builtins.readFile "${someDerivation}"            # import from derivation: pauses evaluation to build
```

Concurrency lives in the build stage: derivations build in parallel processes (`max-jobs`), scheduled from the dependency graph.

## 12. Ownership and memory syntax

None. All values are immutable and garbage collected; there are no references, pointers, lifetimes, allocation forms or `unsafe` blocks. The nearest store-level controls are derivation attributes (§17.1): `allowedReferences`, `disallowedRequisites`, `unsafeDiscardReferences`, and the string-context escape `builtins.unsafeDiscardStringContext`.

## 13. Modules and visibility

A file is one expression; `import` evaluates it. There are no export lists or visibility modifiers.

```nix
import ./lib.nix                     # the value of that file's expression
import ./dir                         # imports ./dir/default.nix
import <nixpkgs> { }                 # nixpkgs is a function from config to the package set
(import ./pkg.nix) { inherit lib; }  # a file is typically a function from its dependencies
scopedImport { x = 1; } ./f.nix      # import with extra bindings in scope (global builtin, not in the manual)
let inherit (import ./lib.nix) helperA helperB; in …   # selective import
with import ./definitions.nix; …     # import everything into scope (discouraged in Nixpkgs)
```

"Private" is a convention: put helpers in a `let` that is not returned, prefix names with `_`, or mark module options `internal = true` / `visible = false`. Packages and namespaces are nested attribute sets (`pkgs.python3Packages.requests`, `lib.strings.concatStringsSep`). Larger units are flakes (§17.5) and NixOS modules (§17.6), each with its own import mechanism (`inputs`, `imports`).

## 14. Metaprogramming syntax

No macros, quotation, attributes or compile-time blocks; evaluation is the only phase. Metaprogramming is reflection on values plus string generation.

```nix
builtins.attrNames s   builtins.hasAttr "a" s   builtins.getAttr "a" s   builtins.removeAttrs s [ "a" ]
builtins.functionArgs f                       # a function's set pattern, for callPackage
builtins.unsafeGetAttrPos "a" s               # { file; line; column; }
__curPos                                      # position of this token
builtins.getContext str   builtins.hasContext str   builtins.appendContext str ctx
lib.setFunctionArgs f { a = false; }          # fake a pattern for reflection
lib.makeOverridable f                          # attach .override to f's result
```

Code generation is producing text for other languages, or Nix itself:

```nix
builtins.toJSON { a = 1; }                    # "{\"a\":1}"
builtins.fromJSON ''{"a":1}''   builtins.fromTOML "a = 1"   builtins.toXML v
lib.generators.toINI { } { main.port = 80; }
(pkgs.formats.yaml { }).generate "cfg.yaml" { a = 1; }   # a derivation producing the file
import (pkgs.runCommand "gen.nix" { } "gen-tool > $out")   # import from derivation (IFD)
builtins.outputOf drv.outPath "out"           # dynamic derivations: a placeholder (experimental, 2.18+)
builtins.placeholder "out"                    # the output path of the derivation being defined
```

Pragmas are not syntax; settings (`pure-eval`, `allow-import-from-derivation`, `experimental-features`, `lint-*`) come from `nix.conf`, the command line, or a flake's `nixConfig`.

## 15. Specification and proof syntax

No contracts, refinements, theorems or tactics. What exists:

```nix
assert localServer -> db4 != null;                       # precondition on arguments (real, Subversion example)
assert sslSupport -> openssl != null && (httpServer -> httpd.openssl == openssl);

config.assertions = [ { assertion = !config.services.rsyslogd.enable;     # module invariant (real)
                        message = "rsyslogd conflicts with syslogd"; } ];
config.warnings = [ "foo is deprecated" ];

lib.types.addCheck lib.types.int (x: x > 0)              # refined option type
lib.debug.runTests { testAdd = { expr = 1 + 1; expected = 2; }; }   # unit tests over expressions (Nixpkgs)
checks.x86_64-linux.unit = pkgs.runCommand "unit" { } "… && touch $out";   # flake check: a derivation that must build
```

NixOS VM tests are modules (§17.7). Derivation output checks (`allowedReferences`, `outputChecks`, `maxClosureSize`) are checked after a build (§17.1).

## 16. Foreign interface

```nix
derivation { builder = "${pkgs.python3}/bin/python"; args = [ ./build.py ]; … }   # any executable builds
builtins.importNative ./plugin.so "symbol"     # needs allow-unsafe-native-code-during-evaluation
builtins.exec [ "cmd" "arg" ]                  # same setting; output parsed as Nix
builtins.fromJSON  builtins.toJSON  builtins.fromTOML  builtins.toXML   # data interchange
```

Plugins (`plugin-files` in `nix.conf`) add builtins written in C++. The C API (`libexpr-c`, `libstore-c`) embeds the evaluator in other languages. There are no `extern` declarations or per-target forms; per-platform behaviour is ordinary code over `stdenv.hostPlatform` / `stdenv.buildPlatform`.

## 17. Language-specific forms

### 17.1 Derivations

The `derivation` builtin: required `name`, `system`, `builder`; optional `args`, `outputs`; every other attribute becomes an environment variable. **(real, manual "Derivations", combined)**

```nix
derivation {
  name = "example";                      # → /nix/store/<hash>-example.drv
  system = "x86_64-linux";               # or builtins.currentSystem (impure)
  builder = "/bin/bash";                 # path, string, or "${pkgs.python}/bin/python"
  args = [ "-c" "echo hello world > $out" ];
  outputs = [ "lib" "dev" "doc" "out" ]; # first is the default; each becomes $lib, $dev, …
  src = ./src;                           # path → copied to store, env var = store path
  dep = pkgs.hello;                      # derivation → built first, env var = its out path
  flags = [ "-O2" "-g" ];                # list → space-joined
  enable = true;                         # true → "1"; false and null → ""
}
# result: { type = "derivation"; drvPath; outPath; out; lib; dev; doc; name; system; … }
myPackage.dev                            # select an output
```

Advanced attributes **(real names, manual "Advanced Attributes")**:

```nix
derivation {
  # …
  __structuredAttrs = true;              # pass attributes as JSON ($NIX_ATTRS_JSON_FILE)
  passAsFile = [ "bigText" ];            # pass these via files instead of env vars
  exportReferencesGraph = [ "graph" pkg ];
  allowedReferences = [ ];               # the output may reference nothing
  allowedRequisites = [ glibc ];
  disallowedReferences = [ gcc ];
  disallowedRequisites = [ ];
  outputChecks.out = { maxSize = 1048576; maxClosureSize = 10485760; allowedReferences = [ ]; };
  unsafeDiscardReferences.out = true;    # register no references for this output
  preferLocalBuild = true;  allowSubstitutes = false;
  requiredSystemFeatures = [ "kvm" ];
  impureEnvVars = [ "http_proxy" ];      # fixed-output only

  # fixed-output (content-addressed, may use the network):
  outputHash = "sha256-…";               # SRI, hex or nix32
  outputHashAlgo = null;                 # implied by an SRI hash
  outputHashMode = "flat";               # "flat" | "nar" ("recursive") | "text" | "git"
  # floating content-addressed (experimental ca-derivations):
  # __contentAddressed = true; outputHashAlgo = "sha256"; outputHashMode = "nar";
}
```

String context, the mechanism behind input tracking:

```nix
builtins.getContext "${pkgs.hello}"     # { "/nix/store/…-hello.drv" = { outputs = [ "out" ]; }; }
builtins.unsafeDiscardStringContext s   # same bytes, no dependencies
builtins.addDrvOutputDependencies s     # depend on all outputs of a .drv
builtins.storePath "/nix/store/…"       # an existing store path with context (impure)
```

### 17.2 `stdenv.mkDerivation` (Nixpkgs)

```nix
stdenv.mkDerivation (finalAttrs: {      # fixed-point form: finalAttrs sees overrides (real, stdenv chapter)
  pname = "libfoo";
  version = "1.2.3";                    # name defaults to "${pname}-${version}"
  src = fetchurl {
    url = "http://example.org/libfoo-source-${finalAttrs.version}.tar.bz2";
    hash = "sha256-tWxU/LANbQE32my+9AXyt3nCT7NBVfJ45CX757EMT3Q=";
  };
  nativeBuildInputs = [ pkg-config ];   # tools for the build platform
  buildInputs = [ openssl ];            # libraries for the host platform
  propagatedBuildInputs = [ ];
  patches = [ ./fix.patch ];
  configureFlags = [ "--enable-foo" ];
  buildPhase = ''
    runHook preBuild
    gcc foo.c -o foo
    runHook postBuild
  '';
  installPhase = ''runHook preInstall; install -Dm755 foo $out/bin/foo; runHook postInstall'';
  doCheck = true;
  passthru.tests.simple = runCommand "t" { } "${finalAttrs.finalPackage}/bin/foo > $out";
  meta = { description = "…"; license = lib.licenses.mit; mainProgram = "foo"; platforms = lib.platforms.unix; };
})
```

### 17.3 Fetchers

```nix
builtins.fetchurl { url = "…"; sha256 = "…"; }
builtins.fetchTarball { url = "…"; sha256 = "…"; }
builtins.fetchGit { url = "https://github.com/NixOS/patchelf"; rev = "f34751b8…"; }
builtins.fetchTree { type = "github"; owner = "NixOS"; repo = "nixpkgs"; rev = "…"; }
pkgs.fetchurl { url = "…"; hash = "sha256-…"; }            # fixed-output derivations (Nixpkgs)
pkgs.fetchFromGitHub { owner = "o"; repo = "r"; rev = "v1"; hash = "sha256-…"; }
```

### 17.4 Package sets: `callPackage`, overrides, overlays (Nixpkgs)

```nix
# a package file: parameters are its dependencies
{ lib, stdenv, fetchurl, openssl ? null, withSsl ? true }: stdenv.mkDerivation { … }

pkgs.callPackage ./pkg.nix { }                    # fill parameters from pkgs by name
pkgs.callPackage ./pkg.nix { withSsl = false; }   # explicit arguments win

pkgs.hello.override { stdenv = pkgs.clangStdenv; }                     # re-call with other arguments
pkgs.hello.overrideAttrs (old: { patches = (old.patches or [ ]) ++ [ ./fix.patch ]; })
pkgs.hello.overrideAttrs (finalAttrs: prev: { version = "2.13"; })    # two-argument form

final: prev: {                                     # an overlay (real, Nixpkgs manual)
  boost = prev.boost.override { python = final.python3; };
  rr = prev.callPackage ./pkgs/rr { stdenv = final.stdenv_32bit; };
}
import nixpkgs { system = "x86_64-linux"; overlays = [ overlay ]; config.allowUnfree = true; }
pkgs.extend overlay                                 # recomputes the fixed point
lib.fix (self: { a = 1; b = self.a + 1; })          # { a = 1; b = 2; }
lib.extends overlay f                               # compose an overlay onto a fixed-point function
```

### 17.5 Flakes

`flake.nix` is a set with `description`, `inputs`, `outputs`, `nixConfig`. Flakes need `experimental-features = nix-command flakes` in upstream Nix (since 2.4); they are stable in Determinate Nix and frozen in Lix. Upstream, `inputs` must be a literal (no `let`, no interpolation); Lix 2.96 relaxed that. **(real, `src/nix/flake.md`, combined)**

```nix
{
  description = "A flake for building Hello World";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-20.03";      # URL-like flakeref
  inputs.import-cargo = { type = "github"; owner = "edolstra"; repo = "import-cargo"; };  # set form
  inputs.registry-nixpkgs.url = "nixpkgs";                       # indirect, through the registry
  inputs.grcov = { type = "github"; owner = "mozilla"; repo = "grcov"; flake = false; };  # plain source
  inputs.nixops.inputs.nixpkgs.follows = "dwarffs/nixpkgs";      # override a transitive input
  inputs.self.submodules = true;                                 # self-attributes: submodules, lfs

  nixConfig.bash-prompt = "dev> ";

  outputs = { self, nixpkgs, ... }@inputs: {                     # one argument per input, plus self
    packages.x86_64-linux.default = …;
  };
}
```

Flakeref types (`flake.md`): `indirect` (registry ids: `nixpkgs`, `nixpkgs/<rev>`), `path` (`path:./sub`, `.`, `/abs/dir`), `git` (`git+https://…?ref=…&rev=…`, `git+ssh://…`, `git+file:…`), `mercurial` (`hg+https://…`), `tarball` (`https://…/x.tar.gz`, `tarball+https://…`), `file` (`file+https://…`), `github:owner/repo[/ref-or-rev][?dir=sub]`, `gitlab:…`, `sourcehut:…`. On the command line, `flakeref#attr` (`nix build github:NixOS/nixpkgs#hello`).

Each input value passed to `outputs` has its outputs plus `outPath`, `rev`, `revCount`, `lastModified`, `lastModifiedDate`, `narHash`.

Output names `nix flake check` knows (others are allowed; `<system>` is e.g. `x86_64-linux`):

```nix
packages.<system>.<name>          packages.<system>.default
legacyPackages.<system>           # a whole package set, not checked deeply
apps.<system>.<name> = { type = "app"; program = "${pkg}/bin/x"; };
devShells.<system>.<name>         # nix develop
checks.<system>.<name>            # derivations that must build
formatter.<system>                # nix fmt
overlays.<name>                   # final: prev: { … }
nixosModules.<name>               # NixOS modules
nixosConfigurations.<host>        # nixpkgs.lib.nixosSystem { modules = [ … ]; }
hydraJobs.<job>.<system>
templates.<name> = { path = ./t; description = "…"; };
bundlers.<system>.<name>
# deprecated (warned): defaultPackage, defaultApp, defaultBundler, defaultTemplate, devShell, overlay, nixosModule
```

`flake.lock` (JSON) records each input's `locked` reference with `rev` and `narHash`; `nix flake update` rewrites it.

### 17.6 NixOS modules

A module is a set, or a function returning one, with these top-level keys: `imports`, `options`, `config`, `disabledModules`, `freeformType`, `meta`, `_class`, `_file`, `key` (`lib/modules.nix`). A module with neither `options` nor `config` is shorthand for `{ config = …; }`.

```nix
{ config, options, lib, pkgs, modulesPath, ... }:   # module arguments (pkgs, modulesPath: NixOS)
let cfg = config.services.locate; in
{
  imports = [ ./other.nix (modulesPath + "/profiles/minimal.nix") ];   # may not depend on config
  disabledModules = [ "services/databases/postgresql.nix" ];          # path, relative name, or { key }

  options.services.locate = {
    enable = lib.mkEnableOption "the locate database";     # bool, default false
    package = lib.mkPackageOption pkgs "findutils" { };    # package option, default pkgs.findutils
    interval = lib.mkOption {
      type = lib.types.str;
      default = "02:15";
      defaultText = lib.literalExpression ''"02:15"'';
      example = "hourly";
      description = "Update the locate database at this interval.";
      apply = s: s;                 # post-process the merged value
      readOnly = false;  internal = false;  visible = true;  relatedPackages = null;
    };
  };

  config = lib.mkIf cfg.enable {
    systemd.timers.update-locatedb.timerConfig.OnCalendar = cfg.interval;
  };
}
```

Definition modifiers (properties) **(real names and priorities, `lib/modules.nix`)**:

```nix
lib.mkIf cond defs                 # conditional, pushed into each definition (avoids recursion)
lib.mkMerge [ defs1 (lib.mkIf c defs2) ]   # several definition sets from one module
lib.mkOverride 10 v                # priority: lower wins; only the lowest priority present survives
lib.mkOptionDefault v              # 1500 (what `default` uses)
lib.mkDefault v                    # 1000
                                   #  100: a plain definition
lib.mkImageMediaOverride v         #   60
lib.mkForce v                      #   50
lib.mkVMOverride v                 #   10
lib.mkOrder 700 [ … ]              # order within merged lists (default 1000); does not affect inclusion
lib.mkBefore [ … ]                 #  500
lib.mkAfter [ … ]                  # 1500
lib.mkDefinition { file = "custom place"; value = 42; }   # a free-floating definition with a location
lib.mkRenamedOptionModule [ "old" "opt" ] [ "new" "opt" ]  # migration modules
lib.mkRemovedOptionModule [ "old" ] "reason"
lib.mkAliasOptionModule [ "a" ] [ "b" ]
```

Invariants, sub-records, sums and freeform settings:

```nix
config.assertions = [ { assertion = cfg.port != 22; message = "…"; } ];
config.warnings = lib.optional cfg.legacy "legacy mode is deprecated";

options.vhosts = lib.mkOption {
  type = lib.types.attrsOf (lib.types.submodule ({ name, config, ... }: {   # name = attribute key
    options.serverName = lib.mkOption { type = lib.types.str; default = name; };
    options.port = lib.mkOption { type = lib.types.port; default = 80; };
  }));
};

options.rules = lib.mkOption {                       # tagged union (real, lib/types.nix, abridged)
  type = lib.types.attrsOf (lib.types.attrTag {
    drop = lib.mkOption { type = lib.types.submodule { }; };
    forward = lib.mkOption { type = lib.types.submodule { options.destination = lib.mkOption { type = lib.types.str; }; }; };
  });
};
# config.rules.ssh = { drop = { }; };

options.settings = lib.mkOption {                    # freeform (real, NixOS manual)
  type = lib.types.submodule {
    freeformType = with lib.types; attrsOf str;
    options.port = lib.mkOption { type = lib.types.port; default = 8080; };
  };
};
```

Evaluating modules outside NixOS, and passing extra arguments:

```nix
lib.evalModules {
  modules = [ ./a.nix ./b.nix { config._module.args.site = "prod"; } ];   # _module.args: lazy args
  specialArgs = { inherit inputs; };        # available to imports (cannot come from config)
  class = "nixos";                          # checked against modules' _class
}
# → { config; options; extendModules; type; _module; … }
nixpkgs.lib.nixosSystem { modules = [ … ]; specialArgs = { … }; }   # NixOS wrapper
```

### 17.7 NixOS VM tests

```nix
pkgs.testers.runNixOSTest {                 # (sketch, from the NixOS "Writing Tests" chapter)
  name = "web";
  nodes.server = { pkgs, ... }: { services.nginx.enable = true; networking.firewall.allowedTCPPorts = [ 80 ]; };
  nodes.client = { };
  containers.c1 = { config, pkgs, ... }: { };   # systemd-nspawn instead of QEMU
  testScript = ''
    server.wait_for_unit("nginx.service")
    client.succeed("curl --fail http://server/")
  '';
}
```

### 17.8 Contrast: Guix G-expressions

Guix (same store model, Guile Scheme) writes build-stage code as quoted S-expressions instead of strings. Reader syntax and long forms **(real, Guix manual 1.5.0, "G-Expressions")**:

```scheme
#~exp            (gexp exp)                       ; quote build-stratum code
#$obj            (ungexp obj)                     ; splice: package → its output path, recorded as input
#$obj:output     (ungexp obj output)              ; a specific output, e.g. #$glib:bin
#+obj            (ungexp-native obj)              ; the native build when cross-compiling
#+obj:output     (ungexp-native obj output)
#$output         (ungexp output)                  ; this derivation's own output (#$output:out)
#$@lst           (ungexp-splicing lst)            ; splice a list
#+@lst           (ungexp-native-splicing lst)

(define build-exp
  #~(begin
      (mkdir #$output)
      (chdir #$output)
      (symlink (string-append #$coreutils "/bin/ls") "list-files")))
(gexp->derivation "the-thing" build-exp)

(with-imported-modules '((guix build utils))      ; ship host modules into the build
  #~(begin (use-modules (guix build utils)) (mkdir-p (string-append #$output "/bin"))))
(with-extensions (list guile-json) #~…)           ; packages on the build's load path
(gexp->script "run-uname" #~(system* #$(file-append coreutils "/bin/uname")))   ; compute path now
(computed-file "x" #~(mkdir #$output))   (program-file "p" #~…)   (local-file "f.txt")
(plain-file "name" "content")   (mixed-text-file "f" "x=" coreutils "/bin")   ; file-like objects
```

Where Nix records dependencies in a string's context, Guix records them in the gexp; `#~`/`#$` correspond to Nix's `''…''`/`${…}`, and `#+` has no Nix syntax (Nixpkgs gets it from `nativeBuildInputs` and package-set splicing).

## 18. A complete file

A `flake.nix` with an overlay, a package, a module, a machine and a check. **(sketch)**

```nix
{
  description = "hello-server: package, module, machine";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.11";
    agenix.url = "github:ryantm/agenix";               # a third-party flake …
    agenix.inputs.nixpkgs.follows = "nixpkgs";         # … sharing our nixpkgs pin
  };

  outputs = { self, nixpkgs, ... }@inputs:
    let
      system = "x86_64-linux";
      overlay = final: prev: {
        hello-server = final.callPackage ./pkgs/hello-server.nix { };
      };
      pkgs = import nixpkgs { inherit system; overlays = [ overlay ]; };
      inherit (nixpkgs) lib;
      ports = lib.range 8080 8082;                       # [ 8080 8081 8082 ]
    in {
      overlays.default = overlay;
      packages.${system} = {
        inherit (pkgs) hello-server;
        default = self.packages.${system}.hello-server;
      };

      nixosModules.default = { config, lib, pkgs, ... }:
        let cfg = config.services.hello-server; in {
          options.services.hello-server = {
            enable = lib.mkEnableOption "hello-server";
            instances = lib.mkOption {
              type = with lib.types; attrsOf (submodule ({ name, ... }: {
                options.port = lib.mkOption { type = port; };
                options.greeting = lib.mkOption { type = str; default = "hello from ${name}"; };
              }));
              default = { };
            };
          };
          config = lib.mkIf cfg.enable (lib.mkMerge [
            { nixpkgs.overlays = [ overlay ]; }
            {
              assertions = lib.mapAttrsToList (n: i: {
                assertion = i.port >= 1024;
                message = "hello-server instance ${n} needs an unprivileged port";
              }) cfg.instances;
              systemd.services = lib.mapAttrs' (n: i: lib.nameValuePair "hello-${n}" {
                wantedBy = [ "multi-user.target" ];
                serviceConfig.ExecStart = ''${lib.getExe pkgs.hello-server} --port ${toString i.port} --greeting "${i.greeting}"'';
              }) cfg.instances;
              networking.firewall.allowedTCPPorts = lib.mapAttrsToList (_: i: i.port) cfg.instances;
            }
          ]);
        };

      nixosConfigurations.box = lib.nixosSystem {
        specialArgs = { inherit inputs; };
        modules = [
          self.nixosModules.default
          ./hardware-configuration.nix
          {
            nixpkgs.hostPlatform = system;
            networking.hostName = lib.mkDefault "box";
            services.hello-server = {
              enable = true;
              instances = lib.listToAttrs (map (p: lib.nameValuePair "i${toString p}" { port = p; }) ports);
            };
          }
        ];
      };

      checks.${system}.evaluates = pkgs.runCommand "box-evaluates" { } ''
        echo ${self.nixosConfigurations.box.config.system.build.toplevel} > $out
      '';
    };
}
```

## 19. Syntax that changed recently or is unstable

| Form | Status |
| --- | --- |
| `a \|> f`, `f <\| a` | Experimental `pipe-operators` since 2.24; lowest precedence; the two directions cannot be mixed unparenthesised |
| `/** … */` doc comments | RFC 145; rendered by `nix repl :doc` since 2.24 |
| URL literals `http://…` | `no-url-literals` stabilised as `lint-url-literals = warn \| fatal` in 2.34; Lix: parse error since 2.92 |
| Short and absolute path literals (`foo/bar`, `/etc`, `~/x`) | `lint-short-path-literals` (replaced `warn-short-path-literals`) and `lint-absolute-path-literals` since 2.34 |
| `let { …; body = …; }` | "should not be used in new code"; Lix: warning 2.92, error 2.95 |
| `__overrides` in `rec` sets | Lix: error since 2.95 |
| `or` as an identifier | Parser warns on "cursed or"; Lix 2.95 warns (`or-as-identifier`) |
| Shadowing `__sub`/`__mul`/`__div`/`__lessThan`, `true`/`false`/`null` | Allowed in C++ Nix; Lix error (2.92, extended 2.95) |
| `.5` floats, unknown string escapes (`"\q"`), mis-indented `''` strings, tokens without whitespace (`0a`) | Accepted in C++ Nix; Lix 2.95 warnings or errors (`floating-without-zero`, `broken-string-escape`, `broken-string-indentation`, `tokens-no-whitespace`) |
| CR/CRLF line endings, NUL bytes in strings | Lix: parse error since 2.93 |
| `builtins.warn` | Since 2.23 |
| `builtins.outputOf`, `.drv^out` deriving paths | Experimental `dynamic-derivations`, since 2.18 |
| Floating content-addressed derivations (`__contentAddressed`) | Experimental `ca-derivations`; reworked in 2.35 |
| Flakes, `nix` command | Experimental upstream since 2.4; stable in Determinate Nix; frozen in Lix, whose 2.96 allows `let` and interpolation in `inputs` (incompatible with Nix) |
| Flake outputs `defaultPackage`, `devShell`, `overlay`, `nixosModule`, … | Deprecated in favour of `packages.<system>.default`, `devShells.<system>.default`, `overlays.default`, `nixosModules.default` |
| `lib.mkDefinition` | Recent addition to the module system, documented in the NixOS manual's "Option Definitions" (release not checked) |
| `lib.mkFixStrictness`, `lib.mkAliasOptionModuleMD` | Deprecated (warn), slated for removal |
| Modular services | New in NixOS 25.11, "in development" |

Unverified: the exact Nixpkgs release that added `lib.mkDefinition`; the full list of flakeref URL schemes beyond those named in `flake.md`; whether `scopedImport` remains supported long-term (it is a global builtin but undocumented).

## Sources

- Nix manual, clone of https://github.com/NixOS/nix at `2984107c` (2026-12-20): `doc/manual/source/language/{syntax,identifiers,string-literals,string-interpolation,operators,types,scope,derivations,advanced-attributes,constructs/lookup-path}.md` (read in full); release notes 2.18, 2.23, 2.24, 2.31–2.36 (grepped for language changes). Published at https://nix.dev/manual/nix/latest/language/
- Grammar and lexer: `src/libexpr/parser/parser.y` (productions and `%left`/`%right` declarations), `src/libexpr/parser/lexer.cc` (re2c token definitions), `src/libexpr/primops.cc` (global builtin names); `src/nix/flake.md` and `src/nix/flake.cc` (flake format, known output names)
- Nixpkgs (local copy, `master` at `dbdebca8`): `lib/options.nix` (`mkOption` parameters, `mkEnableOption`, `mkPackageOption`), `lib/modules.nix` (module keys, properties and priorities), `lib/types.nix`, `doc/stdenv/stdenv.chapter.md`, `doc/using/overlays.chapter.md`, `nixos/doc/manual/development/{writing-modules,option-declarations,option-def,replace-modules,freeform-modules,assertions,writing-nixos-tests}*.md`
- Lix deprecated features, https://docs.lix.systems/manual/lix/stable/contributing/deprecated-features.html (fetched 2026-12-20, via summary)
- GNU Guix Reference Manual 1.5.0, "G-Expressions", https://guix.gnu.org/manual/en/html_node/G_002dExpressions.html (local text copy)
- This folder: [type-system](type-system.md), [metaprogramming](metaprogramming.md), [modules](modules.md), [effects](effects.md)
