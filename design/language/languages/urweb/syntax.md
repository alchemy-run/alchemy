# Ur/Web: syntax

Describes Ur/Web release `20200209` and upstream `master` at commit `55a881f` (2024-03-08, still the latest commit on 2026-12-20); the syntax has not changed since the release.
Checked against the reference manual ([manual.pdf](http://www.impredicative.com/ur/manual.pdf), §"Ur Syntax" and §"Ur/Web Syntax Extensions"), the parser and lexer sources [`src/urweb.grm`](https://github.com/urweb/urweb/blob/master/src/urweb.grm) and [`src/urweb.lex`](https://github.com/urweb/urweb/blob/master/src/urweb.lex) (the manual defers operator precedence to the grammar), and the standard library signatures [`lib/ur/basis.urs`](https://github.com/urweb/urweb/blob/master/lib/ur/basis.urs) and [`lib/ur/top.urs`](https://github.com/urweb/urweb/blob/master/lib/ur/top.urs).

Blocks are labelled **(real)** when copied from the manual, tutorial, standard library, demos or tests (named each time), and **(sketch)** when composed for this page from documented forms. Nothing was compiled. Forms found in the grammar but not in the manual are marked "(grammar only)". Back to [overview](overview.md).

Ur has two levels. **Constructors** are compile-time things (types, field names, rows, type-level functions), classified by **kinds**. **Expressions** are run-time things, classified by types. Most syntax below appears at both levels with the same shape.

---

## 1. Lexical structure

### Comments

```ur
(* a comment, as in ML *)
(* comments (* nest *) properly *)
<xml><!-- an XML comment, only inside XML literals --></xml>
```

There is no line comment and no doc-comment syntax. `(** … *)` in `basis.urs` is only a convention. `.urp` project files use `#` to end of line. The tutorial generator (`urweb -tutorial`) reads special comments **(real, manual §"Tutorial Formatting")**:

```ur
(* Chapter title *)            (* first line: page title *)
(* * A section heading *)
(* begin eval *) 1 + 1 (* end *)       (* show the expression and its value *)
(* begin hide *) val x = 1 (* end *)   (* compiled, not shown *)
```

Footgun: `(*` always opens a comment, so SQL's `COUNT(*)` must be written with spaces **(real, `demo/broadcast.ur`)**:

```ur
oneRow (SELECT COUNT( * ) AS N FROM t WHERE t.Id = {[id]})
```

### Identifiers

From the lexer:

```
id     = [a-z_][A-Za-z0-9_']*     (* values, type constructors (con), type variables, modules' members *)
cid    = [A-Z][A-Za-z0-9_']*      (* modules, signatures, datatype constructors, field names, kind variables *)
xmlid  = [A-Za-z][A-Za-z0-9_-]*   (* tag and attribute names inside XML *)
```

Case is significant to the grammar: `x` is a variable, `X` is a field name, module or data constructor. Field names may also be positive integers (`#1`, `r.2`), which is how tuples are encoded. Primes are allowed (`ls'`). Constructors and values live in separate namespaces, so `page` (a type) and a value `page` can coexist.

### Whitespace and layout

Free-form. No indentation sensitivity, no statement terminator. Declarations follow each other without separators. `;` is an operator (monadic sequencing), not a terminator. `case` arms extend as far right as possible, so a nested `case` inside an arm must be parenthesised or placed last.

### Keywords

Lowercase reserved words (from `urweb.lex`):

```
and case class con constraint constraints cookie datatype else end ensure_index export
ffi fn fun functor if in include let map of open policy rec sequence sig signature
struct structure style table task then type val view where
```

Uppercase SQL words are reserved everywhere, not only inside queries, so none can be a field name, module or data constructor:

```
ACTION ALL AND AS ASC AVG BY CASCADE CHECK COALESCE CONSTRAINT COUNT CROSS
CURRENT_TIMESTAMP DELETE DESC DISTINCT ELSE EXCEPT FALSE FOREIGN FROM FULL GROUP
HAVING IF INNER INSERT INTERSECT INTO IS JOIN KEY LEFT LIKE LIMIT MAX MIN NO NOT
NULL OFFSET ON OR ORDER OUTER OVER PARTITION PRIMARY RANDOM RANK REFERENCES
RESTRICT RIGHT SELECT SELECT1 SET SQL SUM THEN TRUE UNION UNIQUE UPDATE VALUES WHERE
```

Contextual names (not lexer keywords):

```
Type Name Unit                  kind names, when no kind variable of that name is bound
CLASS STYLE                     pseudo-functions on string literals (CSS classes, inline CSS)
_LOC_                           string literal holding the current source location
effectful benignEffectful clientOnly serverOnly jsFunc     modifiers in inline `ffi` declarations
True False None Some Nil Cons   ordinary datatype constructors from Basis
```

`map` is a keyword (the type-level map), which is why the list library calls its map `List.mp`; `table` is a keyword, which is why the HTML `<table>` tag is the value `tabl`.

## 2. Literals

```ur
42                    (* int: 64-bit; decimal digits *)
0xDEADBEEF            (* hex int, since 20150412; capital A–F only *)
-3                    (* not a literal: prefix minus, i.e. neg 3 *)
1.5   3.              (* float: digits '.' digits*; no exponent form, no leading '.' *)
#"a"                  (* char, SML style; exactly one character *)
"hello"   'hello'     (* string: double or single quotes *)
"tab\there\n"         (* escapes: \" \' \n \r \t \\ *)
"\101\x41"            (* "AA": \ooo three octal digits, \xHH two hex digits *)
"two
lines"                (* a literal newline is allowed inside a string *)
_LOC_                 (* a string describing this source span, since 20150819 (exact format unverified) *)
```

**(sketch, forms from `urweb.lex`)**. There is no string interpolation (use `^`), no raw strings, no numeric suffixes or separators, no byte, regex, range, duration or symbol literals. `time` values are read from strings (`readError "2012-11-6 00:00:00" : time`, real form from `demo/cookie.ur`).

```ur
True   False          (* bool is datatype bool = False | True *)
()     {}             (* unit is the empty record; both spellings *)
None   Some 3         (* option *)
[]     1 :: 2 :: []   (* list: only [] and ::; there is no [1, 2, 3] literal *)
{A = 1, B = "x"}      (* record *)
(1, "x")              (* tuple = {1 = 1, 2 = "x"} *)
make [#A] 3           (* polymorphic variant value, via Basis.make *)
#A                    (* a field name: a constructor of kind Name, not a run-time value *)
```

There are no map, set or array literals (the language has no maps, sets or arrays; collections are lists, records and SQL tables). XML and SQL literals are in [§17](#17-language-specific-forms).

## 3. Bindings and declarations

```ur
val x = 1                               (* immutable binding; the only kind there is *)
val x : int = 1                         (* annotated *)
val (a, b) = (1, "x")                   (* pattern; must be irrefutable *)
val {A = a, ...} = {A = 1, B = 2}       (* flexible record pattern *)
val x = 2                               (* shadowing at top level is allowed (tlc.ur rebinds x repeatedly) *)

fun f x = x + 1                         (* recursive function, see §4 *)
val rec even = fn n => n = 0 || odd (n - 1)
and odd = fn n => n <> 0 && even (n - 1)

type t = int                            (* type synonym = con t :: Type = int *)
con r = [A = int, B = float]            (* constructor synonym of any kind *)
con r :: {Type} = [A = int, B = float]  (* with its kind *)
```

**(sketch)**. Local bindings use `let`; `where` puts the body first (since 20140615) **(sketch)**:

```ur
let
    val y = 2
    fun g z = z * y
in
    g 3
end

let g 3 where
    val y = 2
    fun g z = z * y
end
```

Inside `transaction` (or any monad) code, `x <- e; rest` binds the result of an effect; the left side is a pattern **(real, tutorial ch. 1)**:

```ur
val readBack : transaction int =
   src <- source 0;
   set src 1;
   n <- get src;
   return (n + 1)
```

There are no mutable variables. Mutable state is a client-side `source` cell, a cookie, or an SQL row, all reached through `transaction`. Constants are top-level `val`s, computed once at server start-up. Scoping is lexical; `open M` brings a module's names into scope (§13). Since 20170720 a top-level `val` may use an inexhaustive pattern.

## 4. Functions

```ur
fun double n = 2 * n                                   (* curried, types inferred *)
fun add (x : int) (y : int) : int = x + y              (* annotated parameters and result *)
fun fact n = if n = 0 then 1 else n * fact (n - 1)     (* fun is recursive *)

fun isEven n = n = 0 || (n > 1 && isOdd (n - 1))       (* mutual recursion with and *)
and isOdd n = n = 1 || (n > 1 && isEven (n - 1))

val inc = fn x => x + 1                                (* anonymous function *)
val sum = fn (a, b) => a + b                           (* any irrefutable pattern as parameter *)
```

**(real, tutorial ch. 1, except `add` and `sum` sketched)**.

### Type and constructor parameters

Polymorphism is declared, never generalised at definitions. Constructor parameters are written in square brackets **(real, tutorial chs. 1–2)**:

```ur
fun id [a] (x : a) : a = x                                  (* [a]: implicit, kind inferred *)
fun compose [a] [b] [c] (f : b -> c) (g : a -> b) (x : a) : c = f (g x)

fun project [nm :: Name] [t ::: Type] [ts ::: {Type}] [[nm] ~ ts]
            (r : $([nm = t] ++ ts)) : t = r.nm
```

The binder forms (manual §"Shorthands": `b ::= p | [x] | [x ? κ] | [X] | [c ~ c]`):

```ur
[a]            (* implicit constructor parameter, kind inferred *)
[a :: K]       (* explicit: callers must pass it *)
[a ::: K]      (* implicit: inferred at call sites *)
[a ::_]        (* explicit, kind inferred; written without a space *)
[a :::_]       (* implicit, kind inferred *)
[K]            (* kind variable (kind polymorphism) *)
[r1 ~ r2]      (* disjointness assumption, see §5.8 *)
(x : t)        (* ordinary value parameter, as an annotated pattern *)
(_ : ord a)    (* an unnamed type-class instance parameter, filled in by inference *)
```

### Application forms

```ur
f x y                    (* application by juxtaposition; partial application is just currying *)
project [#B] r           (* pass an explicit constructor argument: a name *)
three [int] 0 (plus 1)   (* pass a type *)
countFields [[A = int, B = float]]   (* pass a row; the outer brackets are argument brackets *)
fl r1 ! r2               (* ! supplies a disjointness proof (always inferred, never written) *)
@fold [fn _ => int] step 0 fl        (* @f: class instances, folders and ! become explicit arguments *)
@@firstSome [a] [b] f xs             (* @@f: implicit constructor arguments become explicit too *)
```

**(real: `project`, `three`, `countFields` and `@fold` from tutorial ch. 2; `@@firstSome` from GitHub issue #266)**. Without `@`, implicit arguments are inserted after every variable reference for "the longest prefix of the expression's type consisting only of implicit polymorphism, type class instances, and disjointness obligations" (manual).

### Lambdas over constructors, kinds and constraints

```ur
fn [t :: Type] (z : t) (s : t -> t) => z            (* real, tlc.ur: polymorphic lambda *)
fn [nm ::_] [v ::_] [r ::_] [[nm] ~ r] n => n + 1    (* real, tlc.ur: fold step function *)
K ==> fold                                           (* real, tlc.ur: kind-polymorphic abstraction *)
```

Kind application is always inferred and cannot be written (manual).

### Operators as functions, pipelines, composition

Every infix operator is sugar for a `Basis` or `Top` function, so the function name is its prefix form **(sketch, desugarings from manual §"Shorthands")**:

```ur
plus 1 2            (* 1 + 2 *)
times 2             (* fn x => 2 * x; there is no (+) section syntax *)
x `plus` y          (* any identifier in backticks is infix; also `M.f` *)
f <| x              (* f x *)
x |> f              (* f x *)
f <<< g             (* Top.compose f g *)
g >>> f             (* Top.compose f g *)
```

Backtick infix, `<|`, `|>`, `<<<`, `>>>` arrived in 20150412. There are no named, optional, default or variadic parameters; implicit arguments (`:::`) and class parameters are the only defaulting mechanisms.

## 5. Types

### Annotations and primitives

```ur
e : t                   (* expression annotation *)
(p : t)                 (* pattern annotation *)
fun f (x : int) : string = show x

int float string char time blob unit bool      (* Basis primitives; unit = {} *)
option t   list t       (* datatypes; parameters come first, Haskell order: option int *)
```

### Function, polymorphic and guarded types

The constructor grammar (manual §"Core Syntax", ASCII rendering) **(real)**:

```
c, τ ::= (c) :: κ                kind annotation
       | x | M.x                 constructor variable
       | τ -> τ                  function type
       | x ? κ -> τ              polymorphic function type   (? is :: explicit, ::: implicit)
       | X --> τ                 kind-polymorphic function type
       | $c                      record type
       | c c                     type-level application
       | fn x :: κ => c          type-level function
       | X ==> c                 kind-polymorphic type-level function
       | ()                      type-level unit
       | #X                      field name
       | [(c = c,)*]             known-length type-level record (row)
       | c ++ c                  row concatenation
       | map                     type-level record map
       | (c, c, ...)             type-level tuple
       | c.n                     type-level tuple projection (n ≥ 1)
       | [c ~ c] => τ            guarded type (holds under a disjointness fact)
       | _ :: κ                  wildcard
       | (c)
```

```ur
int -> string                                   (* function *)
a ::: Type -> a -> a                            (* polymorphic, implicit argument *)
nm :: Name -> t ::: Type -> ts ::: {Type} -> [[nm] ~ ts] => t -> variant ([nm = t] ++ ts)
                                                (* real, basis.urs: make *)
K --> {K} -> Type                               (* real, top.urs: the kind of folder *)
type nat = t :: Type -> t -> (t -> t) -> t      (* real, tlc.ur: impredicative (first-class) polymorphism *)
```

### Records, tuples, variants, aliases

```ur
{A : int, B : string}          (* record type = $[A = int, B = string] *)
{}                             (* empty record type = unit *)
int * string                   (* tuple type = {1 : int, 2 : string} *)
variant [A = int, B = unit]    (* polymorphic variant: one case per field *)
type myRecord = { A : int, B : float, C : string, D : bool }    (* real, intro.ur *)
```

Records are structural and equal up to field order. There is no subtyping, no untagged union or intersection, no literal types other than field names, no `null` (use `option`), and no newtype keyword (an abstract `type t` in a signature plays that role, §13). Arrays and maps do not exist.

### Kinds

**(real, manual §"Core Syntax")**:

```
κ ::= Type            proper types
    | Unit            the trivial kind, inhabited by ()
    | Name            field names
    | κ -> κ          type-level functions
    | {κ}             type-level records (rows) whose fields have kind κ
    | (κ * κ * ...)   type-level tuples
    | X               kind variable
    | X --> κ         kind-polymorphic
    | __              wildcard (two underscores)
    | (κ)
```

```ur
con t :: Type -> Type                       (* a type family *)
con folder :: K --> {K} -> Type             (* real, top.urs *)
con sql_exp :: {{Type}} -> {{Type}} -> {Type} -> Type -> Type   (* real, basis.urs: rows of rows *)
con colsMeta = fn cols :: {(Type * Type)} => $(map colMeta cols)  (* real, demo/crud.urs: rows of pairs *)
```

### 5.1 Type-level functions and tuples

**(real, tutorial ch. 2)**:

```ur
con id = fn t :: Type => t
con pair = fn t :: Type => t * t
con compose = fn (f :: Type -> Type) (g :: Type -> Type) (t :: Type) => f (g t)
val x : compose pair pair int = ((0, 1), (2, 3))

con fst = fn t :: (Type * Type) => t.1          (* type-level tuple projection *)
con p = (int, float)                            (* type-level tuple *)
val x : fst p = 0

con fst = K1 ==> K2 ==> fn t :: (K1 * K2) => t.1    (* kind-polymorphic *)
con mp = fn (f :: Type -> Type) (t1 :: Type, t2 :: Type) => (f t1, f t2)   (* tuple-pattern binder *)
```

`con f x y = c` is shorthand for `con f = fn x y => c` (manual). The constructor level is a simply typed lambda calculus with tuples and kind polymorphism; there is no type-level recursion, case analysis or `fold`.

### 5.2 Names

```ur
#A            (* the field name A, a constructor of kind Name *)
#1            (* numeric field name, used by tuples *)
[nm :: Name]  (* a parameter ranging over names *)
r.nm          (* projection by a name variable *)
r.A           (* a literal field: #A may be written A wherever a field is expected *)
```

Names have no string form at run time and no operations other than comparison and disjointness: "allowing the syntactic analysis of type-level data would break the celebrated property of parametricity" (tutorial ch. 2).

### 5.3 Rows (type-level records)

```ur
[]                        (* empty row, of kind {K} for any K *)
[A = int, B = float]      (* row of kind {Type} *)
[A, B]                    (* shorthand for [A = (), B = ()], kind {Unit} *)
[nm = t]                  (* singleton row with a name variable *)
[1 = int, 2 = string]     (* numeric names; this is the tuple int * string *)
[A = (int, string)]       (* row of kind {(Type * Type)} *)
```

In `[c1 = c2]` the parser accepts only `X` (meaning `#X`), a lowercase variable, or a natural number on the left (manual).

### 5.4 `$`: from a row to a record type

```ur
$[A = int, B = float]          (* the record type {A : int, B : float} *)
$r                             (* the record type described by a row variable *)
$(map option r)                (* parentheses needed around compound rows *)
con record = fn t :: {Type} => $t     (* real, top.urs *)
```

### 5.5 `++`: concatenation (types and values)

```ur
$([nm = t] ++ ts)              (* row concatenation; the two rows must be disjoint *)
r1 ++ r2                       (* value-level record concatenation *)
{nm = v} ++ vs                 (* extend a record by a field whose name is a variable *)
getA (x -- #A ++ {A = 4})      (* real, intro.ur: replace field A *)
```

`++` is commutative and associative in the type checker; concatenating rows that may overlap is a type error unless disjointness is known (§5.8).

### 5.6 `--` and `---`: removing fields (values)

```ur
x -- #A                        (* remove one field *)
r -- nm                        (* remove a field named by a variable *)
x --- [A = _, B = _]           (* remove several fields, given as a row *)
r --- drop                     (* remove a row variable's fields *)
r --- _                        (* remove whatever the expected type says (as json.ur does) *)
```

These are expression forms; at the type level a smaller row is written with `++` and a variable (`$([A = int] ++ rest)`).

### 5.7 `map`

```ur
map f r                        (* apply type-level f to every field of row r *)
con optionify = map option                   (* real, tlc.ur *)
val x : $(optionify r) = {A = Some 1, B = None, C = Some "hi"}
con stringify = map (fn _ => string)         (* real, tlc.ur *)
con mapU = K ==> fn f :: K => map (fn _ :: Unit => f)   (* real, top.urs: from names to a uniform row *)
$(map (fn t => t -> t') ts)                  (* a record of handlers, one per field (Basis.match) *)
$(map (map f) tables)                        (* nested rows need nested maps *)
```

The checker's definitional equality includes (manual §"Definitional Equality", ASCII) **(real)**:

```
[] ++ c ≡ c              c1 ++ c2 ≡ c2 ++ c1          c1 ++ (c2 ++ c3) ≡ (c1 ++ c2) ++ c3
map f [] ≡ []            map f ([c1 = c2] ++ c) ≡ [c1 = f c2] ++ map f c
map (fn x => x) c ≡ c    map f (map f' c) ≡ map (fn x => f (f' x)) c
map f (c1 ++ c2) ≡ map f c1 ++ map f c2
```

### 5.8 Disjointness constraints

```ur
[r1 ~ r2]                      (* binder: assume rows r1 and r2 share no names *)
[[nm] ~ ts]                    (* name nm does not occur in ts ([nm] is the {Unit} row [nm = ()]) *)
[[Id] ~ cols]                  (* a literal name *)
[[Old, New] ~ tables]          (* several names; real, basis.urs: mayUpdate *)
[r1 ~ r2] => τ                 (* in a type: a guarded type *)
fn [r1 ~ r2] => e              (* in an expression: a guarded abstraction *)
e !                            (* discharge a guard explicitly (only needed under @) *)
constraint [Id] ~ cols         (* as a declaration or signature item *)
```

Obligations are proved by the compiler by decomposing both sides into names and variables; "There is no syntax for writing manual proofs; disjointness proofs are always inferred" (PLDI'10 §2). Failure prints `Couldn't prove field name disjointness`.

### 5.9 Folders

A `folder r` fixes an order for the fields of `r`. It is an ordinary value, inferred from the order fields are written in source, passed explicitly under `@` **(real, `top.urs` and tutorial ch. 2)**:

```ur
con folder :: K --> {K} -> Type

val fold : K --> tf :: ({K} -> Type)
           -> (nm :: Name -> v :: K -> r :: {K} -> [[nm] ~ r] =>
               tf r -> tf ([nm = v] ++ r))
           -> tf []
           -> r ::: {K} -> folder r -> tf r

fun countFields [ts :: {Type}] (fl : folder ts) : int =
    @fold [fn _ => int] (fn [nm ::_] [v ::_] [r ::_] [[nm] ~ r] n => n + 1) 0 fl

val three = countFields [[A = int, B = float, C = string]]     (* folder inferred *)
```

Building folders by hand **(real, `top.urs`)**:

```ur
structure Folder : sig
    val nil : K --> folder (([]) :: {K})
    val cons : K --> r ::: {K} -> nm :: Name -> v :: K
               -> [[nm] ~ r] => folder r -> folder ([nm = v] ++ r)
    val concat : K --> r1 ::: {K} -> r2 ::: {K}
                 -> [r1 ~ r2] => folder r1 -> folder r2 -> folder (r1 ++ r2)
    val mp : K1 --> K2 --> f ::: (K1 -> K2) -> r ::: {K1}
             -> folder r -> folder (map f r)
end
```

`Top` provides the usual traversals over values: `foldR`, `foldR2`–`foldR4`, `foldUR`, `foldUR2`, `map0`, `mp`, `map2`, `map3`, and the XML builders `mapX`, `mapX2`–`mapX4`, `mapUX`, `mapUX2`, `mapUX_rev`. A typical use **(real, tutorial ch. 2)**:

```ur
fun join [ts ::: {Type}] (fl : folder ts) (r : $(map option ts)) : option $ts =
    @foldR [option] [fn ts => option $ts]
     (fn [nm ::_] [v ::_] [r ::_] [[nm] ~ r] v vs =>
         case (v, vs) of
             (Some v, Some vs) => Some ({nm = v} ++ vs)
           | _ => None)
     (Some {}) fl r

val j = join {A = Some 1, B = Some "X"}      (* ts recovered from the argument's type *)
```

### 5.10 Wildcards

```ur
_                  (* a constructor or expression for inference to fill *)
_ :: K             (* a wildcard of a given kind *)
val inj : sql_injectable topic = _     (* real, demo/broadcast.ur: "find the instance" *)
```

Wildcards are not allowed in signatures since 20200209.

## 6. Data type declarations

```ur
datatype tree a = Leaf of a | Node of tree a * tree a    (* real, intro.ur *)
datatype order = Less | Equal | Greater                  (* real, intro.ur: an enumeration *)
datatype t =
  | A                                                    (* a leading bar is allowed *)
  | B of {X : int, Y : string}                           (* one argument; use a record or tuple for several *)
datatype even = Zero | ESucc of odd
and odd = OSucc of even                                  (* mutually recursive datatypes *)
datatype bool' = datatype Basis.bool                     (* re-export a datatype from a module *)
```

**(sketch except where marked)**. No GADTs, no indexed families, no records-with-methods, no objects, no `deriving` (instances are written or built with folders, e.g. `Json.json_record`).

### Classes and instances

A class is declared with `class` in a signature and defined with `con` in the implementing structure; instances are ordinary values (the `class` declaration form was removed from implementations in 20120807) **(real, tutorial ch. 1)**:

```ur
signature DOUBLE = sig
    class double
    val double : a ::: Type -> double a -> a -> a
    val mkDouble : a ::: Type -> (a -> a) -> double a
    val double_int : double int
    val double_string : double string
end

structure Double : DOUBLE = struct
    con double a = a -> a
    fun double [a] (f : double a) (x : a) : a = f x
    fun mkDouble [a] (f : a -> a) : double a = f
    val double_int = mkDouble (times 2)
    val double_string = mkDouble (fn s => s ^ s)
end

open Double
val double_float = mkDouble (times 2.0)      (* a new instance outside the module *)
```

Signature class items (from `urweb.grm`):

```ur
class c                    (* abstract class of kind Type -> Type *)
class c :: K               (* with a kind: constructor class, e.g. class monad :: (Type -> Type) -> Type *)
class c = cexp             (* concrete *)
class c a = cexp           (* shorthand for class c = fn a => cexp *)
class c :: K = cexp
```

A **closed class** is one exported without a constructor function (like `mkDouble`), so no client can add instances; `Basis` uses this for `sql_injectable_prim`, `sql_summable`, `linkable`, `nullify`. A record whose fields are all instance types is itself an instance, so `$(map show ts)` is inferred.

## 7. Patterns

Patterns (manual §"Core Syntax" plus `urweb.grm`) **(sketch)**:

```ur
case v of
    _ => ...                      (* wildcard *)
  | x => ...                      (* variable *)
  | 0 => ...                      (* int literal; also -1 *)
  | "s" => ...                    (* string literal *)
  | #"c" => ...                   (* char literal; no float patterns *)
  | None => ...                   (* nullary constructor *)
  | Some x => ...                 (* unary constructor *)
  | M.C x => ...                  (* constructor from a module *)
  | {A = a, B = b} => ...         (* rigid record pattern: exactly these fields *)
  | {A = a, ...} => ...           (* flexible record pattern: at least these *)
  | {1 = a, 2 = b} => ...         (* numeric fields *)
  | (a, b) => ...                 (* tuple *)
  | () => ...                     (* unit; also {} *)
  | [] => ...                     (* empty list *)
  | x :: xs => ...                (* cons, right-nested *)
  | (x : int) => ...              (* annotated *)
```

Not available: or-patterns, guards, as-patterns, ranges, view patterns, type tests, array patterns. `case` must be exhaustive (`Inexhaustive 'case'` with `Missed case`). Function parameters, `val` and `<-` patterns must be irrefutable.

## 8. Expressions and control flow

```ur
if n >= 1 then Some (n - 1) else None          (* else is mandatory; desugars to case on bool *)

case t of                                       (* real, intro.ur *)
    Leaf _ => 1
  | Node (t1, t2) => size t1 + size t2

case M.compare k k' of                          (* nested case: last in the arm, or parenthesised *)
    Equal => Some v
  | Less => lookup left k
  | Greater => lookup right k

let val x = 1 in x + 1 end                      (* local declarations *)
let x + 1 where val x = 1 end                   (* the same, body first *)

x <- e1; e2                                     (* monadic bind (do-notation) *)
e1; e2                                          (* sequence; e1 : m {} *)
return v                                        (* monadic return *)

a && b      a || b                              (* short-circuit; desugared to if *)
(e : t)                                         (* annotation *)
```

**(sketch except where marked)**. There are no loops, comprehensions, `return` from the middle of a function, `break` or `continue`. Iteration is recursion, `List` functions (`List.mp`, `List.app`, `List.mapM`, `List.foldl`), query folds (`query`, `queryI`, `queryX`, `queryL`), record folds (§5.9), or a client thread that calls itself **(real, `demo/threads.ur`)**:

```ur
fun loop' n =
    Buffer.write buf (prefix ^ ": Message #" ^ show n);
    sleep delay;
    loop' (n + 1)
```

Ternaries are `if`; the SQL sublanguage has its own `IF … THEN … ELSE` (§17.2).

## 9. Operators

Precedence from `urweb.grm`, lowest first; application (`f x`, `f [c]`, `e !`) binds tighter than every infix operator:

| Level | Operators | Assoc | Meaning |
| --- | --- | --- | --- |
| 1 | `-->` | right | kind-polymorphic arrow |
| 2 | `==>` | none | kind-polymorphic abstraction |
| 3 | `;` | right | monadic sequencing |
| 4 | `<-` | none | monadic bind |
| 5 | `if then else` | none | conditional |
| 6 | `=>` | none | `fn`, `case` arms, guarded types |
| 7 | `\|\|` | left | boolean or |
| 8 | `&&` | left | boolean and |
| 9 | `:` | none | type annotation |
| 10 | `::` `:::` | none | kind annotation / binders; `::` is also list cons |
| 11 | `UNION` `INTERSECT` `EXCEPT` `ALL` | left | SQL set operations |
| 12 | `,` | right | tuples, lists of items |
| 13 | `JOIN` `INNER` `CROSS` `OUTER` `LEFT` `RIGHT` `FULL` | right | SQL joins |
| 14 | `OR` | right | SQL or |
| 15 | `AND` | right | SQL and |
| 16 | `=` `<>` `<` `<=` `>` `>=` `IS` `LIKE` | none | comparison (Ur and SQL) |
| 17 | `->` | right | function type / kind arrow |
| 18 | `\|>` | left | reverse application |
| 19 | `<\|` | right | application |
| 20 | `` `f` `` | left | identifier used infix |
| 21 | `<<<` `>>>` | right | composition |
| 22 | `^` `++` | right | string concatenation; record/row concatenation |
| 23 | `--` `---` | left | field removal |
| 24 | `+` `-` | left | addition, subtraction |
| 25 | `*` `/` `%` | left | multiplication, division, modulus (and `*` in tuple types) |
| 26 | `NOT` | left | SQL not |
| 27 | `~` | none | disjointness |
| 28 | `$` | none | row to record type |
| 29 | `.` | left | field/module projection |

Prefix forms: `-e` (`neg`), `#X` (name), `$c`, `@x`, `@@x`. SQL's `<->` (trigram distance, PostgreSQL) has no declared precedence (unverified). Desugarings **(real, manual §"Shorthands")**:

```
=  eq     <> ne      -  neg / minus    +  plus     *  times    /  divide    %  mod
<  lt     <= le      >  gt             >= ge       ^  strcat
f <| x  = f x        x |> f  = f x     f <<< g = Top.compose f g     g >>> f = Top.compose f g
```

The arithmetic and comparison operators are overloaded through the classes `num`, `ord` and `eq`; user types join them by providing instances (`mkEq`, `mkOrd`). There are no user-defined operator symbols or fixity declarations; backticks are the only way to make a new infix operator. In `a * b`, the left operand must be an application or atom (the grammar rule is `eapps STAR eexp`, to keep `*` unambiguous with tuple types).

## 10. Errors

There are no exceptions and no `try`/`catch` syntax. Failure aborts the whole transaction **(real, `basis.urs` and `top.urs`)**:

```ur
val error : t ::: Type -> xbody -> t                  (* abort with an HTML message; usable anywhere *)
val readError : t ::: Type -> read t -> string -> t   (* parse or abort *)
val read : t ::: Type -> read t -> string -> option t
val tryDml : dml -> transaction (option string)       (* None, or the database's error message *)
val tryRpc : t ::: Type -> transaction t -> transaction (option t)
val redirect : t ::: Type -> url -> transaction t
val assert : t ::: Type -> bool -> string -> string -> t -> t   (* Top.assert: check, explanation, location *)

val onError : (xbody -> transaction unit) -> transaction unit       (* client-side handlers *)
val onFail : (string -> transaction unit) -> transaction unit
val onConnectFail : transaction unit -> transaction unit
val onDisconnect : transaction unit -> transaction unit
val onServerError : (string -> transaction unit) -> transaction unit
```

Use **(real, `demo/refFun.ur`)**:

```ur
fun read r =
    o <- oneOrNoRows (SELECT t.Data FROM t WHERE t.Id = {[r]});
    case o of
        None => error <xml>You already deleted that ref!</xml>
      | Some r => return r.T.Data
```

Recoverable errors are ordinary values (`option`, a datatype). There is no `defer`/`finally`; cleanup is the runtime's job (rollback) or the FFI's (`uw_push_cleanup`). The `.urp` directive `onError Module.f` replaces the default error page. Assertions: `Top.assert` with `_LOC_` as the location argument.

## 11. Effects, async and concurrency

There are no effect declarations or handlers. Effects are values of the monad `transaction`; `signal` is a second, pure, client-side monad **(real, `basis.urs`)**:

```ur
class monad :: (Type -> Type) -> Type
val return : m ::: (Type -> Type) -> t ::: Type -> monad m -> t -> m t
val bind : m ::: (Type -> Type) -> t1 ::: Type -> t2 ::: Type
           -> monad m -> m t1 -> (t1 -> m t2) -> m t2
con transaction :: Type -> Type
con signal :: Type -> Type
```

Client state and reactivity **(real, `demo/react.ur`)**:

```ur
fun main () =
  s <- source "You didn't click it yet.";                 (* source : t -> transaction (source t) *)
  return <xml><body>
    <button value="Click me!" onclick={fn _ => set s "Now you clicked it."}/><br/>
    <dyn signal={v <- signal s; return <xml>{[v]}</xml>}/>   (* re-rendered when s changes *)
  </body></xml>
```

```ur
val get : t ::: Type -> source t -> transaction t          (* real, basis.urs *)
val set : t ::: Type -> source t -> t -> transaction unit
val signal : t ::: Type -> source t -> signal t
val current : t ::: Type -> signal t -> transaction t
```

Remote calls, threads and channels:

```ur
rpc (increment ())                 (* client → server; argument must be a call to a named function *)
tryRpc (increment ())              (* None on failure *)
spawn (loop "A" 5000 0)            (* start a cooperative client thread *)
sleep 1000                         (* milliseconds; a context-switch point *)
ch <- channel;                     (* server: new channel for this client (channel t) *)
send ch v                          (* server: queued, delivered at commit *)
v <- recv ch;                      (* client: block until a message arrives *)
me <- self;                        (* server: the current client, type client *)
```

**(sketch, signatures from `basis.urs`)**. Only `sleep`, `rpc`, `tryRpc` and `recv` switch threads; there is no `await`, no thread handle, no cancellation syntax, no `join`.

Tasks run transactions outside requests **(sketch; the `task initialize = fn () =>` form is from `tests/agg.ur`, the task kinds from manual §"Tasks")**:

```ur
task initialize = fn () => dml (INSERT INTO t (A) VALUES (1))
task periodic 60 = fn () => dml (DELETE FROM session WHERE Expires < CURRENT_TIMESTAMP)
task clientLeaves = fn cli => dml (DELETE FROM presence WHERE Client = {[cli]})
```

Resource scopes: none in the language. Each request is one SQL transaction; the runtime commits, rolls back or restarts it.

## 12. Ownership and memory syntax

None. There are no references, pointers, `move`/`borrow` markers, lifetimes, modes, quantities, linearity, allocation expressions or `unsafe` blocks. Server values are immutable and allocated in a per-request heap the runtime resets ([memory](memory.md)). Memory-related settings live in the `.urp` file (`limit heap N`, `minHeap N`) and the C FFI (`uw_malloc`).

## 13. Modules and visibility

### Files

```
foo.ur     implementation: a sequence of declarations           → module Foo
foo.urs    interface: a sequence of signature items (optional)  → Foo's signature
app.urp    project: directives, a blank line, then module names (last one is the main module)
```

A file pair is equivalent to `structure Foo : sig <foo.urs> end = struct <foo.ur> end`; without `foo.urs` the principal signature is inferred (manual). `-root Name PATH` maps `PATH/sub/foo.ur` to module `Name.Sub.Foo`. An interface for a web app's main module lists its entry points **(real, `demo/sql.urs`)**:

```ur
val main : unit -> transaction page
```

### Signatures

**(manual §"Core Syntax" and §"Shorthands", condensed)**:

```
S ::= sig s* end | X | functor (X : S) : S | S where con x = c | M.X
s ::= con x :: κ | con x :: κ = c | type x | type x = τ
    | datatype x x* = dc | ... | datatype x = datatype M.x
    | val x : τ | structure X : S | signature X = S | include S
    | constraint c ~ c | class x :: κ | class x :: κ = c
    | table x : c [constraints] | view x : c | sequence x | cookie x : τ | style x
    | functor X (Y : S1) : S2
```

```ur
signature STACK = sig                           (* real, intro.ur *)
    con t :: Type -> Type
    val empty : a ::: Type -> t a
    val push : a ::: Type -> t a -> a -> t a
    val peek : a ::: Type -> t a -> option a
    val pop : a ::: Type -> t a -> option (t a)
end

signature S2 = sig include STACK val size : a ::: Type -> t a -> int end   (* sketch: include *)
DICTIONARY where type key = M.t                 (* real, intro.ur: where type = where con *)
```

In a signature, `table x : c` means `val x : Basis.sql_table c x_hidden_constraints`; `sequence x`, `cookie x : τ`, `style x` and `view x : c` are likewise `val`s of `Basis` types.

### Structures and functors

```ur
structure Stack : STACK = struct                (* real, intro.ur *)
    con t = list
    val empty [a] = []
    fun push [a] (t : t a) (x : a) = x :: t
    fun peek [a] (t : t a) = case t of [] => None | x :: _ => Some x
    fun pop [a] (t : t a) = case t of [] => None | _ :: t' => Some t'
end

functor BinarySearchTree(M : COMPARABLE) : DICTIONARY where type key = M.t = struct
    type key = M.t
    (* ... *)
end

structure IntTree = BinarySearchTree(struct
                                         type t = int
                                         fun compare n1 n2 = if n1 = n2 then Equal
                                                             else if n1 < n2 then Less else Greater
                                     end)
structure IT = IntTree                          (* rebinding *)
open IT                                         (* bring names into scope *)
IT.lookup t 0                                   (* qualified access; also M.N.x *)
```

**(real, `intro.ur`, the functor body abridged)**. Further forms (grammar):

```ur
functor F (X : S) = struct ... end              (* functor declaration, result signature inferred *)
structure G = functor (X : S) => struct ... end (* anonymous functor (grammar uses =>) *)
open F(struct ... end)                          (* apply and open at once *)
open constraints M                              (* import only M's disjointness facts *)
constraint [Id] ~ cols                          (* declare a disjointness fact *)
export M                                        (* (grammar only; undocumented) *)
```

A functor argument may omit `con`, `constraint`, folder and class-instance members that its signature lets the compiler infer **(real, tutorial ch. 2)**:

```ur
functor ShowRecord(M : sig
                       con ts :: {Type}
                       val fl : folder ts
                       val shows : $(map show ts)
                       val names : $(map (fn _ => string) ts)
                   end) : sig
                            val show_ts : show $M.ts
                          end = struct
    open M
    val show_ts = mkShow (fn r : $ts => (* ... *) "")
end

open ShowRecord(struct
                    con ts = [A = int, B = float, C = bool]
                    val names = {A = "A", B = "B", C = "C"}   (* fl and shows omitted, inferred *)
                end)
```

### Visibility

Signatures are the only visibility mechanism: what a `.urs` or `sig` omits is private; an abstract `type t` hides a representation. There are no `public`/`private` modifiers and no package system. `open constraints M` is inserted implicitly at the start of every functor body for its argument and after every `structure X : S = struct … end` (manual).

Entities have external names from their module path: function `f` in module `M` of the main module serves `/M/f`, table `t` in `Crud1` is `uw_Crud1_t` in SQL. Only functions reachable from the main module's signature become URLs.

### Project files (`.urp`)

**(real, manual §"Project Files")**:

```
database dbname=test
sql crud1.sql

crud
crud1
```

Directives come first, one per line, then a blank line, then the modules (each `M` loads `M.urs` if present and `M.ur`). `#` starts a comment. The complete directive list (manual):

```
allow|deny url|mime|requestHeader|responseHeader|env|meta PATTERN
alwaysInline PATH        neverInline PATH         coreInline TREESIZE      monoInline TREESIZE
benignEffectful M.x      effectful M.x            clientOnly M.x           serverOnly M.x
clientToServer M.t       database DBSTRING        debug                    exe FILENAME
file URI FILENAME [MIME-TYPE]                     filecache PATH           ffi FILENAME
html5                    xhtml                    include FILENAME         jsFile FILENAME
jsFunc M.x=name          jsModule Module          library FILENAME         link FILENAME
limit class num          linker CMD               mimeTypes PATH           minHeap NUMBYTES
noMangleSql              noXsrfProtection URIPREFIX                        onError M.f
path NAME=VALUE          prefix PREFIX            profile
rewrite all|url|table|sequence|view|relation|cookie|style FROM TO [-]
safeGet URI              safeGetDefault           script URL               sigfile PATH
sql FILENAME             timeFormat FMT           timeout N                lessSafeFfi
```

`limit` classes: `cleanup clients database deltas globals headers heap inputs messages page script subinputs time transactionals`. `$/list` refers to the standard library directory (`path` mapping with the empty name). Running `urweb foo` on a lone `foo.ur` behaves like a project containing only `foo` plus `rewrite all Foo/*`.

## 14. Metaprogramming syntax

There are no macros, no quasi-quotation of Ur code, no compile-time evaluation of user code, no attributes or decorators, no `derive`, and no reflection. The metaprogramming facilities are type-level computation (§5.1–5.9), folders, functors, and the built-in quotations for HTML and SQL with their antiquotations:

```ur
<xml>...</xml>          (* XML literal: a value of type xml ctx use bind *)
{e}                     (* inside XML or SQL: splice a fragment or expression that is already typed *)
{[e]}                   (* inside XML: inject a value via show (Top.txt); inside SQL: via sql_inject *)
(SELECT ...)            (* query literal *)
(SQL e)  (WHERE e)      (* an SQL expression literal *)
(FROM ...)              (* a FROM-clause literal *)
(SELECT1 ...)           (* a pre-query (no ORDER BY/LIMIT) *)
{{e}}                   (* SQL antiquote for a table, key set or constraint set *)
{{{e}}}                 (* SQL antiquote for a whole query or ORDER BY list *)
CLASS "a b"             (* parse a CSS class list at compile time *)
STYLE "color: red"      (* parse inline CSS at compile time *)
_LOC_                   (* source location as a string *)
@f   @@f                (* explicit instance / constructor arguments *)
```

Pragmas are `.urp` directives (`alwaysInline`, `neverInline`, `effectful`, `benignEffectful`, `serverOnly`, `clientOnly`, `safeGet`, `noXsrfProtection`, `rewrite`) and compiler flags (`-tc`, `-dumpTypes`, `-explainEmbed`, `-iflow`, `-sqlcache`). `file URI FILENAME` bakes a file into the executable at compile time. Generic code over rows uses folds over folders, e.g. building a form for any row of fields **(real, `demo/metaform.ur`)**:

```ur
@foldUR [string] [fn cols => xml form [] (mapU string cols)]
  (fn [nm :: Name] [rest ::_] [[nm] ~ rest] name acc => <xml>
    <li> {[name]}: <textbox{nm}/></li>
    {useMore acc}
  </xml>)
  <xml/>
  M.fl M.names
```

## 15. Specification and proof syntax

No contracts, invariants, refinements, theorems, tactics or ghost code. What exists:

```ur
[r1 ~ r2]                         (* disjointness assumptions and guarded types; proofs are automatic *)
constraint [Id] ~ cols            (* disjointness as a declaration or signature item *)
assert cond "explanation" _LOC_ v (* Top.assert: a run-time check *)
CONSTRAINT Id CHECK Id >= 0       (* SQL CHECK constraint, enforced by the database *)
```

Information-flow policies for the experimental UrFlow checker (`urweb -iflow`, "intentionally not documented further", manual) **(real, OSDI 2010 paper §2 and `tests/policy.ur`)**:

```ur
policy sendClient (SELECT * FROM user WHERE known(user.Pass))

policy sendClient (SELECT *
                   FROM secret, user
                   WHERE secret.User = user.Id
                     AND known(user.Pass))

policy mayInsert (SELECT *
                  FROM secret AS New, user
                  WHERE New.User = user.Id
                    AND known(user.Pass)
                    AND known(New.Data))
```

Policy constructors in `basis.urs`: `sendClient`, `sendOwnIds`, `mayInsert` (new row as `New`), `mayDelete` (`Old`), `mayUpdate` (`Old`, `New`), `also`; `known(e)` is the SQL function `sql_known`. No test syntax exists.

## 16. Foreign interface

An FFI module is a `.urs` signature named by an `ffi` directive, implemented in C (`uw_Module_ident`, taking a `uw_context` first) and/or JavaScript (`jsFunc`) **(sketch, directives from manual §"The Foreign Function Interface")**:

```
# mylib.urp, included by apps with `library mylib`
ffi mylib                      # mylib.urs declares module Mylib
include mylib.h
link mylib.o
serverOnly Mylib.sendMail
effectful Mylib.sendMail
jsFile mylib.js
jsFunc Mylib.now=myNow
clientOnly Mylib.now
```

```ur
(* mylib.urs *)
val sendMail : string -> string -> transaction unit
val now : unit -> transaction int
```

```c
uw_Basis_unit uw_Mylib_sendMail(uw_context ctx, uw_Basis_string to, uw_Basis_string body);
```

JavaScript representations (manual): records are objects with fields `_A`; the empty record is `null`; `option` is `null` or the value (or `{v:…}`); other FFI datatypes are `"C"` or `{n:"C", v:…}`; HTML and SQL are strings; `transaction t` is like `unit -> t`. FFI modules may declare new HTML tags as values of `Basis.tag` types in their `.urs`.

With the `lessSafeFfi` directive (since 20140531), FFI functions can be declared inline in a `.ur` file, with modifiers before the colon **(real first line, manual §"The Less Safe FFI"; second line sketched from its modifier list)**:

```ur
ffi foo : int -> int
ffi now clientOnly jsFunc "Date.now" : unit -> transaction int
```

## 17. Language-specific forms

### 17.1 XML literals

**(real, manual §"Ur/Web Syntax Extensions")**:

```
L ::= <xml/> | <xml> l* </xml>
l ::= text                      cdata (entities like &amp; and &#123; are decoded)
    | <g/>                      tag with no children
    | <g> l* </x>               tag with children
    | {e}                       computed XML fragment
    | {[e]}                     injected value, via Top.txt (escaped)
g ::= h (x [= v])*
h ::= x | h{c}                  tag name, optionally applied to constructors
v ::= literal | {e}
```

```ur
<xml/>                                          (* empty fragment *)
<xml><b>bold</b> and {[n]} and {frag}</xml>     (* text, escaped value, spliced fragment *)
<xml><head><title>T</title></head><body>…</body></xml>   (* a whole page (type page) *)
<a link={target ()}>Go</a>                      (* link: a call to a page-returning function *)
<a href="http://example.com/">x</a>             (* literal URL: checked against .urp allow url rules *)
<textbox{#A}/>                                  (* tag applied to a name: binds form field A *)
<subform{#Addr}> … </subform>                   (* nested record-valued field *)
<button value="Go" disabled/>                   (* attribute without value means True *)
<div class="a b" style="color: red" data-x="1" aria-label="l"/>
<div class={cls} dynClass={sig} dynStyle={sig2}/>
<body onload={init ()}>…</body>
<button value="Go" onclick={fn _ => doIt ()}/>
<ctextbox source={s}/>                          (* client widget bound to a source *)
<dyn signal={…}/>                               (* reactive region *)
<active code={giveFocus i; return <xml>Done</xml>}/>   (* real, tests/activeFocus.ur *)
```

Name mapping (from `urweb.grm`): attribute `foo-bar` becomes field `Foo_bar`; `type` becomes `Typ`; `name` becomes `Nam`; tag `<table>` is the value `tabl`, `<url>` is `url_`, `<datetime-local>` is `datetime_local`. String literals in `class` and `style` are parsed at compile time ("table" is read as `tabl`, dashes become underscores). A literal `href`/`src` is wrapped in `bless`, checked at compile time.

Tags are ordinary values in `Basis`: structural (`div`, `span`, `p`, `h1`–`h6`, `ul`, `ol`, `li`, `a`, `img`, `tabl`, `tr`, `th`, `td`, `thead`, `tbody`, `tfoot`, `dl`, `dt`, `dd`, `section`, `article`, `nav`, …), form widgets (`form`, `textbox`, `password`, `textarea`, `checkbox`, `hidden`, `number`, `range`, `date`, `select`, `option`, `radio`, `radioOption`, `upload`, `submit`, `image`, `subform`, `subforms`, `entry`) and source-bound client widgets (`ctextbox`, `cemail`, `cnumber`, `crange`, `ccheckbox`, `cradio`, `cselect`, `coption`, `ctextarea`, `cdate`, `ctime`, `button`), plus the pseudo-tags `dyn`, `active` and `script`.

Common type abbreviations **(real, `basis.urs`)**:

```ur
con page  = xhtml [] []
con xbody = xml body [] []
con xtr   = xml tr [] []
con xform = xml form [] []
```

### 17.2 SQL

Declarations **(real grammar, manual §"Table Declarations")**:

```
d   ::= table x : c [pk[,]] cts | view x = V
pk  ::= PRIMARY KEY K
K   ::= f | (f, (f,)+) | {{e}}
cts ::= CONSTRAINT f ct | cts, cts | {{e}}
ct  ::= UNIQUE K | CHECK E
      | FOREIGN KEY K REFERENCES F (K) [ON DELETE pr] [ON UPDATE pr]
pr  ::= NO ACTION | RESTRICT | CASCADE | SET NULL
```

```ur
table t : { Id : int, Nam : string, Parent : option int }   (* real, demo/constraints.ur *)
  PRIMARY KEY Id,
  CONSTRAINT Nam UNIQUE Nam,
  CONSTRAINT Id CHECK Id >= 0,
  CONSTRAINT Parent FOREIGN KEY Parent REFERENCES t(Id)

table s : {Id : int, Client : client, Channel : channel string}
  PRIMARY KEY (Id, Client)                                   (* composite key *)
sequence seq                                                 (* nextval seq : transaction int *)
view v = SELECT t.A AS A FROM t WHERE t.A > 7                (* real, demo/view.ur *)
ensure_index t : {B = equality, C = equality}                (* (grammar only) real, tests/index.ur *)
ensure_index t : {B = trigram}                               (* PostgreSQL trigram index *)
cookie c : {A : string, B : float, C : int}                  (* real, demo/cookie.ur *)
style quote                                                  (* real, demo/css.ur: a CSS class *)
```

A nullable column has type `option t`. Queries **(manual grammar, abridged, with the arithmetic operators, `<->` and named functions added from `urweb.grm`)**:

```
Q ::= q [ORDER BY O] [LIMIT N] [OFFSET N]
q ::= SELECT [DISTINCT] P FROM F,+ [WHERE E] [GROUP BY p,+] [HAVING E]
    | q (UNION | INTERSECT | EXCEPT) [ALL] q | {{{e}}}
P ::= * | p,+
p ::= t.f | t.{{c}} | t.* | E [AS f]
F ::= T | {{e}} | F [INNER | LEFT|RIGHT|FULL [OUTER]] JOIN F ON E | F CROSS JOIN F
    | (Q) AS X | ({{e}}) AS t
T ::= x | x AS X | x AS {c} | {{e}} AS X
E ::= t.f | X | {[e]} | {e} | TRUE | FALSE | literal | NULL | E IS NULL | COALESCE(E, E)
    | CURRENT_TIMESTAMP | NOT E | E b E | COUNT( * ) | a(E) | IF E THEN E ELSE E | (Q) | (E)
    | f(E) | f(E, E)                         (Basis.sql_f: lower, upper, octet_length, known, similarity)
b ::= AND | OR | = | <> | < | <= | > | >= | LIKE | + | - | * | / | % | <->
a ::= COUNT | AVG | SUM | MIN | MAX
O ::= RANDOM [()] | E [ASC | DESC | {e}] [, O] | {{{e}}}
N ::= n | {e}                     window: w [OVER ([PARTITION BY E] [ORDER BY O])]  (PostgreSQL)
```

```ur
(SELECT * FROM t)                                            (* rows: {T : {A : int, ...}} *)
(SELECT t.A, t.B, COUNT( * ) AS N FROM t GROUP BY t.A, t.B)   (* rows: {N : int, T : {A, B}} *)
(SELECT t.Id, u.C FROM t LEFT JOIN u ON t.Id = u.Link)       (* u.C becomes option *)
(SELECT t.A FROM t WHERE t.B = {[x]} ORDER BY t.A DESC LIMIT 10 OFFSET {n})
(SELECT T2.A FROM t AS T2)                                   (* table alias: AS + capitalised name *)
(SELECT (t.A + 1) AS B FROM t)                               (* parenthesised: an expression column *)
(SELECT t.A AS X FROM t UNION SELECT u.A AS X FROM u)        (* set operation inside one pair of parens *)
(WHERE t.A > 3)                                              (* an sql_exp value for later use *)
```

**(sketch, forms from the grammar)**. Selected table columns appear under the table's capitalised name; expression columns at the top level, named by `AS` or numbered from 1. Running a query uses `Basis.query` or the `Top` helpers: `queryX`, `queryX'`, `queryX1`, `queryL`, `queryL1`, `queryI`, `oneRow`, `oneRow1`, `oneOrNoRows`, `hasRows`.

DML **(real grammar)**:

```
(INSERT INTO T (f,+) VALUES (E,+))
(UPDATE T SET (f = E,)+ WHERE E)
(DELETE FROM T WHERE E)          T ::= x | {{e}}
```

```ur
dml (INSERT INTO t (Id, Data) VALUES ({[id]}, {[d]}))        (* real, demo/refFun.ur *)
dml (UPDATE t SET Data = {[d]} WHERE Id = {[r]})             (* bare column names refer to the table *)
dml (DELETE FROM t WHERE Id = {[r]})
```

### 17.3 Page handlers and URLs

```ur
fun main () = return <xml>…</xml>                 (* /Main/main for the main module Main *)
fun counter n = return <xml>…<a link={counter (n + 1)}>+</a></xml>   (* real, demo/counter.ur: /Counter/counter/5 *)
fun handler r = …                                 (* form action: POST, r : $use *)
fun hook (b : postBody) = …                       (* raw POST endpoint (postType, postData) *)
fun cb (q : option queryString) = …               (* receives the raw query string *)
```

An entry point has type `t1 -> … -> tn -> transaction page`. Arguments and captured local variables are serialised into the URL; functions, XML and blobs cannot be. GET handlers may not cause side effects (`safeGet` to override).

## 18. A complete file

A small notes application with a typed schema, a datatype, a form, a query with a filter and limit, an aggregate, an RPC refreshing a reactive region, a cookie and a periodic task **(sketch)**:

```ur
(* notes.ur, built by notes.urp:  database dbname=notes / sql notes.sql / (blank) / notes *)

datatype priority = Low | High

table user : { Id : int, Nam : string }
  PRIMARY KEY Id,
  CONSTRAINT Nam UNIQUE Nam

sequence noteIds
table note : { Id : int, Owner : int, Body : string, Urgent : bool }
  PRIMARY KEY Id,
  CONSTRAINT Owner FOREIGN KEY Owner REFERENCES user(Id) ON DELETE CASCADE,
  CONSTRAINT Body CHECK Body <> ""

cookie session : { User : int }
style urgent

fun prioOf (b : bool) : priority = if b then High else Low

fun showPrio (p : priority) : string =
    case p of
        Low => "low"
      | High => "HIGH"

fun notesOf (uid : int) : transaction xbody =
    queryX (SELECT note.Body, note.Urgent
            FROM note
            WHERE note.Owner = {[uid]}
            ORDER BY note.Id DESC
            LIMIT 20)
           (fn r => <xml><li class={if r.Note.Urgent then urgent else null}>
             {[r.Note.Body]} ({[showPrio (prioOf r.Note.Urgent)]})
           </li></xml>)

fun count (uid : int) : transaction int =
    r <- oneRow (SELECT COUNT( * ) AS N FROM note WHERE note.Owner = {[uid]});
    return r.N

fun add (uid : int) (r : {Body : string, Urgent : bool}) =
    id <- nextval noteIds;
    dml (INSERT INTO note (Id, Owner, Body, Urgent)
         VALUES ({[id]}, {[uid]}, {[r.Body]}, {[r.Urgent]}));
    notesPage uid

and notesPage (uid : int) =
    items <- notesOf uid;
    n <- count uid;
    shown <- source n;
    return <xml>
      <head><title>Notes</title></head>
      <body>
        <h1>Notes ({[n]})</h1>
        <ul>{items}</ul>
        <dyn signal={k <- signal shown; return <xml>Server says {[k]} notes.</xml>}/>
        <button value="Refresh" onclick={fn _ => k <- rpc (count uid); set shown k}/>
        <form>
          <textbox{#Body}/> Urgent: <checkbox{#Urgent}/>
          <submit action={add uid} value="Add"/>
        </form>
      </body>
    </xml>

fun main () =
    c <- getCookie session;
    case c of
        None => return <xml><body>Not logged in.</body></xml>
      | Some s => notesPage s.User

task periodic 86400 = fn () => dml (DELETE FROM note WHERE NOT Urgent)
```

With a `notes.urs` of `val main : unit -> transaction page`, only `main` is a URL entry point; `add` and `notesPage` still get URLs because the form and the page refer to them.

## 19. Syntax that changed recently or is unstable

The language has had no release since `20200209`; nothing below is newer than that. From the CHANGELOG:

| Version | Change |
| --- | --- |
| 20090623 | SML-style pattern matching in `fun`, `fn` and local `val`; formal constructor parameter syntax changed incompatibly |
| 20120512 | `class` and `style` attribute strings parsed as CSS; antiquote `{{e}}` for `PRIMARY KEY` |
| 20120807 | `class` declarations removed from implementations (use `con`; `class` remains in signatures) |
| 20140531 | Optional `lessSafeFfi` with inline `ffi` declarations |
| 20140615 | `let E where DS end` |
| 20150103 | Antiquote `{{{e}}}` for `ORDER BY` |
| 20150412 | `<|`, `|>`, `<<<`, `>>>`, backtick infix; hexadecimal literals |
| 20150819 | `_LOC_` |
| 20161022 | HTML5 output by default (`xhtml` directive for the old behaviour) |
| 20170105 | Qualified variables in record literals |
| 20170720 | Inexhaustive patterns allowed on the left of top-level `val` |
| 20180616 | `<cradio>`; `file URI FILENAME MIME` |
| 20200209 | Wildcards disallowed in signatures; `step` attribute; SQL `similar` |

Unstable or undocumented: `policy` and `-iflow` (UrFlow) and `-sqlcache` are experimental flags the manual declines to document; `ensure_index` and `export` exist in the grammar but not the manual; the LSP server is "experimental". Open, unmerged pull requests (2024–2026) propose SQL `IS NOT NULL` and `ABS`, `HttpOnly` cookies and a stricter `li` context, so `E IS NOT NULL` is currently written `NOT (E IS NULL)`. Kind application cannot be written in source. The manual's math syntax writes functor abstraction as `functor (X : S) : S = M`; the parser's anonymous form uses `=>`.

## Sources

- Ur/Web reference manual, `doc/manual.tex` at https://github.com/urweb/urweb (commit `55a881f`), same text as http://www.impredicative.com/ur/manual.pdf (dated 2020-02-09): §"Ur Syntax" (lexical conventions, core syntax, shorthands), §"Static Semantics" (definitional equality), §"Command-Line Compiler" (project files, directives), §"Ur/Web Syntax Extensions" (SQL, XML), §"The Structure of Web Applications", §"Tasks", §"The Foreign Function Interface".
- Parser and lexer: https://github.com/urweb/urweb/blob/master/src/urweb.grm (precedence declarations, all productions, `makeAttr`, `tagIn`), https://github.com/urweb/urweb/blob/master/src/urweb.lex (identifiers, literals, escapes, keywords); `src/elaborate.sml` (kind names `Type`/`Name`/`Unit`).
- Standard library: `lib/ur/basis.urs` (primitives, classes, tags, SQL combinators, policies, client and channel functions), `lib/ur/top.urs` (folders, `Folder`, folds, query helpers, `assert`).
- Tutorial: `doc/intro.ur`, `doc/tlc.ur` (http://www.impredicative.com/ur/tutorial/).
- Demos and tests: `demo/sql.ur(s)`, `form.ur`, `outer.ur`, `cookie.ur`, `css.ur(p)`, `constraints.ur`, `view.ur`, `refFun.ur(s)`, `broadcast.ur(s)`, `chat.ur(p)`, `react.ur`, `threads.ur`, `metaform.ur`, `crud.urs`, `counter.ur`; `tests/index.ur`, `tests/activeFocus.ur`, `tests/agg.ur`, `tests/policy.ur`.
- CHANGELOG in the repository (versions of syntax changes); GitHub API on 2026-12-20 (latest commit 2024-03-08, latest release `20200209`); GitHub issue #266 (`@@`).
- A. Chlipala, "Ur: Statically-Typed Metaprogramming with Type-Level Record Computation", PLDI 2010 (disjointness proofs); "Static Checking of Dynamically-Varying Security Policies in Database-Backed Applications", OSDI 2010 (policy syntax).
