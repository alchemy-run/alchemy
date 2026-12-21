# F*: syntax

Describes F* at release `v2026.12.20` (20 December 2026), with Pulse (Part II) and Low* (Part III). Checked against the hand-written lexer and parser in the F* repository at that tag ([`src/parser/FStarC.Parser.Lexer.fst`](https://github.com/FStarLang/FStar/blob/v2026.12.20/src/parser/FStarC.Parser.Lexer.fst), [`FStarC.Parser.Grammar.fst`](https://github.com/FStarLang/FStar/blob/v2026.12.20/src/parser/FStarC.Parser.Grammar.fst), [`src/parser/README`](https://github.com/FStarLang/FStar/blob/v2026.12.20/src/parser/README)), the Pulse grammar ([`pulse/src/syntax_extension/PulseSyntaxExtension.Grammar.fst`](https://github.com/FStarLang/FStar/blob/v2026.12.20/pulse/src/syntax_extension/PulseSyntaxExtension.Grammar.fst)), `CHANGES.md`, and the book [*Proof-Oriented Programming in F\**](https://fstar-lang.org/tutorial/).

Blocks are **(real)** when copied from the repository, the book or `CHANGES.md` (file named), **(sketch)** when composed here from documented forms. Anything not confirmed in the grammar or a test file is marked **(unverified)**. F* has no formal published grammar document; the parser source is the reference, and since 2026 it is a Pratt parser written in F* that replaced the Menhir grammar ("meant to produce exactly the same ASTs on base F* as the former Menhir parser").

---

# Part I: F*

## 1. Lexical structure

### Comments

```fstar
// line comment
(* block comment (* which nests *) *)
(** documentation comment, attached to the next declaration by the printer and docs tools *)
/// line documentation comment (used by literate F* files and the examples)
// IN F*: let x = 1     (* the lexer skips "// IN F*:" and lexes the rest of the line as code *)
```

`//` may not appear inside an operator (`+//` stopped being an operator in 0.9.7.0, "since it is ambiguous with the comment syntax").

### Identifiers and naming rules

```fstar
x  x'  _tmp  my_value  'a        // IDENT: starts with a lowercase letter, '_' or '\''
Some  Cons  FStar.List.Tot       // NAME: starts with an uppercase letter; constructors and modules
Cons?  Cons?.hd                  // discriminator and projector generated for constructor Cons
``this is an identifier``        // double-backtick identifier: any characters except ` and newline
α  β  τ                          // Greek letters are type-variable identifiers: 'a 'b 't
ℕ  ℤ  𝔹                          // Unicode names for nat, int, bool
```

- Lowercase start (or `_`, `'`): values, functions, types, type variables. Uppercase start: data constructors, modules, effect names. A type may be named in either case (`type t`, `type Point`), but values may not start uppercase.
- Unicode letters are allowed (`Ll`/`Lu`/`Lo`/`Lm` categories).
- The prefix `uu___` is reserved for compiler-generated names (lex error).
- `'a`-style names are ordinary identifiers; implicit type arguments are usually written `#a:Type`.

### Whitespace and layout

F* is **not** indentation-sensitive. Top-level declarations need no terminator; `;` sequences expressions (`e1; e2`); `begin … end` is a pair of parentheses. Newlines are whitespace except inside strings.

```fstar
let f x =
  let y = x + 1 in       // `let … in` scopes over the rest of the expression
  y; y                   // `;` is sequencing (left value must be unit), not a terminator
let g = begin 1 + 2 end  // same as (1 + 2)
```

### Keywords (complete list, from the lexer table)

```text
and  as  assert  assume  begin  by  calc  class  decreases  effect  eliminate  else  end
ensures  exception  exists  false  forall  friend  fun  function  if  in  include
inline_for_extraction  instance  introduce  irreducible  let  match  module  new  new_effect
noeq  noextract  of  opaque  open  private  quote  range_of  rec  reflectable  reifiable  reify
requires  returns  set_range_of  sub_effect  synth  then  total  true  try  type  unfold
unopteq  val  when  with  _  λ (= fun)

reserved but rejected:   inline      (error: "renamed to unfold")
                         unfoldable  (error: "it is the default qualifier so just omit it")
deprecated with warning: logic

symbolic keywords:  %splice  %splice_t  `%  `#  `@  seq![  %[  !{  returns$  {:pattern  {:well-founded
pragmas:            #set-options  #reset-options  #push-options  #pop-options  #show-options
                    #restart-solver  #print-effects-graph  #check  #eval  #lang-<name>
magic tokens:       __SOURCE_FILE__  __LINE__  __FILELINE__
keyword-operators:  let<op>  and<op>  match<op>  if<op>  exists<op>  forall<op>  ;<op>
                    (e.g. let*  and*  match?  if*  ;?  exists*  forall*)
```

Not keywords, despite looking like them: `not`, `raise`, `failwith`, `Type`, `Type0`, `Tot`, `GTot`, `Lemma`, `Pure`, `Dv`, `ML`, `prop`, `squash`, `admit`, `max` (universe level). They are names from `Prims` and `FStar.Pervasives`. Pulse adds its own contextual keywords inside `#lang-pulse` files (section II.1).

## 2. Literals

```fstar
// integers: unbounded mathematical `int`; no digit separators, no float syntax
42  0x2A  0X2a  0o52  0b101010
-42                       // unary minus applied to a literal (in patterns: a negative constant)

// machine integers: suffix picks the type (u = unsigned; `U` also accepted)
1uy  1y        // FStar.UInt8.t   / FStar.Int8.t
1us  1s        // FStar.UInt16.t  / FStar.Int16.t
1ul  1l        // FStar.UInt32.t  / FStar.Int32.t
1uL  1L        // FStar.UInt64.t  / FStar.Int64.t
1sz            // FStar.SizeT.t
0xFFul  0b1uy  // bases combine with suffixes; out-of-range literals are type errors

// reals (FStar.Real, logic only): mantissa/exponent, canonicalized since 2026
1.5R  01.0R  2.0R
1.5            // ERROR "This is not a valid numeric literal" — there are no float literals

// characters (FStar.Char.char, a Unicode code point)
'a'  '\n'  '\''  '\\'  '\x41'  'λ'

// strings (valid UTF-8 since Dec 2026); escapes: \\ \" \' \b \f \n \r \t \v \0 \xHH \uHHHH
"hello"  "tab\tseparated"  "λ is λ"
"spans
two lines"                     // a raw newline is kept
"joined \
   here"                       // backslash-newline drops the newline and the following indentation
// no raw strings, no interpolation; concatenation is `^`

true  false    // bool
()             // unit
```

Collections and compound literals:

```fstar
[1; 2; 3]              // list (semicolon-separated); [] is Nil; 1 :: [2] is Cons
seq![1; 2; 3]          // FStar.Seq.seq literal
(1, "a", true)         // tuple, type int & string & bool (up to arity 14)
(| 3, v |)             // dependent pair, type x:nat & vec int x
{ x = 1; y = 2 }       // record (type found from the field names, or from the expected type)
%[a; b; c]             // lexicographic tuple, only in `decreases`
!{ r1, r2 }            // set of heap addresses, for old heap-model specs (legacy)
`%List.Tot.length      // a name quote: the string "FStar.List.Tot.Base.length"
```

There are no literal syntaxes for maps, sets, arrays, ranges, regexes, bytes, durations or symbols. Byte buffers in Low*/Pulse are built by library calls.

## 3. Bindings and declarations

```fstar
let x = 42                          // top-level value; immutable
let y : nat = 42                    // with a type annotation
val z : int                         // a declaration (in an .fsti, or before its `let`)
let z = 0

let f () =
  let a = 1 in                      // local binding; scopes over the rest
  let a = a + 1 in                  // shadowing is allowed
  let (p, q) = (a, a) in            // destructuring with any pattern
  let { x = rx; y } = { x = 1; y = 2 } in   // record pattern; `y` puns `y = y`
  let open FStar.List.Tot in        // local module open
  let open r <: point3D in          // local record open: fields of r become variables
  length [rx; y; p; q]

let rec even (n:nat) : bool = if n = 0 then true else odd (n - 1)    // recursion needs `rec`
and odd (n:nat) : bool = if n = 0 then false else even (n - 1)       // mutual recursion with `and`

let h (x:int) =
  [@@inline_let] let k = 3 in       // attributes on a local let
  let unfold v = 1 in               // local `unfold`: inlined for unification and VC generation
  let rec loop (i:nat) : nat = if i = 0 then 0 else loop (i - 1) in   // local recursion
  x + k + v + loop 3
```

**(sketch)** There are no mutable variables in F*. Mutation uses ML references in `St`/`ML` code (`let r = alloc 0 in r := !r + 1`), or Pulse's `let mut` (Part II). Constants are just top-level `let`s; `assume val c : int` declares an unimplemented constant (trusted).

## 4. Functions

```fstar
// definition forms
let add (x:int) (y:int) : int = x + y           // binders with types; result type after `:`
let add2 (x y : int) : Tot int = x + y          // several binders sharing a type; explicit effect
let add3 x y = x + y                            // types inferred
val add4 : int -> int -> int                    // separate signature ...
let add4 x y = x + y                            // ... and definition
val add5 (x y : int) : int                      // signature in binder style

// lambdas and pattern-matching functions
let inc = fun x -> x + 1
let inc' = λ (x:int) -> x + 1                   // λ is a synonym of fun
let is_zero = function 0 -> true | _ -> false

// partial application and pipelines (all functions are curried)
let add_one = add 1
let r1 = [1; 2] |> List.Tot.map add_one         // x |> f  is  f x
let r2 = List.Tot.length <| [1; 2]              // f <| x  is  f x
let r3 = 1 `add` 2                              // backtick infix application

// operators as functions; defining operators
let sum = List.Tot.fold_left ( + ) 0 [1; 2]
let ( +? ) (x y : option int) = match x, y with Some a, Some b -> Some (a + b) | _ -> None
let ( ~- ) (x:t) : t = ...                      // prefix minus is defined as ( ~- ) since 2026
let ( ∈ ) = List.Tot.memP                       // any Unicode "Math Symbol" is an infix operator
```

**(sketch; the last line is real, `CHANGES.md`)**

Parameters and arguments:

```fstar
let id (#a:Type) (x:a) : a = x          // #a: implicit, inferred at call sites
let _ = id #int 3                       // pass an implicit explicitly
let _ = id #_ 3                         // ... or ask for it to be inferred

let app ($f: int -> int) (x:int) = f x  // $: "equality" binder, the argument's type must match exactly
let show (#a:Type) {| printable a |} (x:a) = to_string x   // type-class argument, found by search
let has_eq (a : Type | deq) (x : a) = x = x                // inline constraint: adds {| deq a |}

let pick (#[exact (`0)] n:int) () = n   // #[tac]: a meta-implicit, filled by running a tactic
                                        // (the usual "default argument" idiom)
let unit_arg () = 1                     // () binder: a unit parameter
let attr_arg ([@@@strictly_positive] a:Type) = a   // attributes on binders
```

**(sketch; `has_eq` is real, `tests/micro-benchmarks/TcSyntax.fst`; `#[…]` as in `ulib/FStar.Tactics.V2.Derived.fst`)**

There are no named, optional or variadic parameters. A function returns its body's value; there is no `return` keyword in F* (Pulse has one). Recursion forms: `let rec` with an optional `decreases` clause (section 15), mutual recursion with `and`, and local `let rec … in`.

## 5. Types

```fstar
// annotations: `e : t` in binders and lets; `e <: t` ascription; `e $: t` exact ascription (experimental)
let a = (3 <: nat)

// primitive types (from Prims and the standard library)
int nat pos bool unit string char prop eqtype Type0 Type
FStar.UInt8.t FStar.UInt32.t FStar.Int64.t FStar.SizeT.t FStar.Real.real

// refinements
x:int{x > 0}                     // refined type; `nat` is x:int{x >= 0}
l:list int{Cons? l}              // using a discriminator in the formula
_:unit{p}                        // a refined unit: a proof that p holds

// tuples and dependent pairs
int & string                     // tuple type (`&`, not `*`)
x:nat & vec int x                // dependent pair type

// arrows: always end in a computation type (default Tot)
int -> int
x:int -> y:int{y > x}            // dependent arrow
#a:Type -> a -> a                // implicit binder in a type
{| printable a |} -> a -> string // type-class argument in a type
(x:int) -> Tot nat               // explicit effect
int -> Dv int                    // a possibly divergent function

// computation types
Tot t      GTot t      Dv t      Nd t      St t      ML t      Ex t      Tac t
Pure t (requires p) (ensures fun r -> q r)
Ghost t (requires p) (ensures fun r -> q r)
Lemma (requires p) (ensures q) [SMTPat (f x)]
Lemma q                          // ensures only
Tot t (decreases m)

// common type constructors
option a  either a b  list a  Seq.seq a  erased a  squash p  ref a
```

**(sketch)**

```fstar
// aliases and abbreviations
let pos_int = x:int{x > 0}            // a type is a value: `let` works
type nat_pair = nat & nat             // `type` abbreviation
unfold let my_int = int               // unfolded eagerly during checking

// "newtypes": a single-constructor inductive, or an abstract type in an interface
type meters = | Meters : int -> meters
val secret : Type0                    // in an .fsti: abstract, implementation hidden

// generics are type parameters; constraints are type-class arguments
let pair (#a #b:Type) (x:a) (y:b) : a & b = (x, y)
let max_of (#a:Type) {| ord a |} (x y:a) : a = if x `lt` y then y else x   // (class `ord` assumed)

// kinds and universes
Type0                                 // = Type u#0
Type u#a                              // universe-polymorphic
Type u#(max a b)   Type u#(a + 1)     // universe expressions: max, +, integers, variables
let ty_poly : Type u#(a + 1) = Type u#a     // (real, doc/book/code/Universes.fst)
let f u#a (x:Type u#a) = x            // explicit universe binders (also on Pulse fns)
id u#0 #int 3                         // explicit universe argument (sketch)
```

Not available: untagged unions, intersection types, literal types (use singleton refinements `s:string{s = "GET"}`), structural records or rows, record width subtyping, linear/affine types, higher-rank types beyond what dependent arrows give. Equality of types is extensional: provably equal types convert (type-system page, section 3).

## 6. Data type declarations

```fstar
// variants (inductive types); constructor forms
type shape =
  | Circle of nat                         // ML-style `of`
  | Rect : w:nat -> h:nat -> shape        // GADT-style full type
  | Tri { a:nat; b:nat; c:nat }           // record payload (since 0.9.7.0)
  | Empty                                 // constant constructor

// records
type point3D = { x:int; y:int; z:int }
let p = { x = 1; y = 2; z = 3 }
let p' = { p with x = p.x + 1 }          // functional update
let rx = p.x                              // projection (also Mk… projectors)

// parameters, indices, mutual definitions
type tree (a:Type) =
  | Leaf
  | Node : left:tree a -> v:a -> right:tree a -> tree a

type vec (a:Type) : nat -> Type =         // indexed family: `nat ->` after the colon
  | Nil : vec a 0
  | Cons : #n:nat -> hd:a -> tl:vec a n -> vec a (n + 1)

type expr = | Lit : int -> expr | Let : string -> expr -> stmt -> expr
and stmt  = | Eval : expr -> stmt                       // mutually inductive

// equality qualifiers
noeq type fbox = | FBox : (int -> int) -> fbox        // contains a function: no decidable `=`
unopteq type wrapper (a:Type) = | W : a -> wrapper a   // decidable `=` iff a has it

// positivity annotations on parameters
noeq type rose ([@@@strictly_positive] a:Type) = | Rose : a -> list (rose a) -> rose a
type phantom ([@@@unused] a:Type) = | P : int -> phantom a

// generated names
Node? t            // discriminator: bool
Node?.v t          // projector, argument refined by Node?
Node?.left t
```

**(sketch, constructor and record forms per `CHANGES.md` and book part 1)**

Type classes and instances:

```fstar
class printable (a:Type) = { to_string : a -> string }
instance printable_int : printable int = { to_string = Prims.string_of_int }
instance printable_list (#a:Type) (x:printable a) : printable (list a) =
  { to_string = (fun l -> "[" ^ FStar.String.concat "; " (List.Tot.map to_string l) ^ "]") }
let print_any_list #a {| _ : printable a |} (l:list a) = to_string l
```

**(real, `doc/book/code/Typeclasses.fst`)**

```fstar
class deq (a:Type) = {
  eq : a -> a -> bool;
  [@@@no_method] properties : squash (forall x y. eq x y <==> x == y)  // a proof field, not a method
}
[@@fundeps [1]] class has_pts_to (p:Type) (r:Type) = { … }   // functional dependencies (sketch)
instance val deq_int : deq int                              // instance declared in an interface
class ord (a:Type) = { super : deq a; lt : a -> a -> bool } // "inheritance" is a field (sketch)
```

Other declaration forms:

```fstar
exception Not_found                       // ML exceptions (used in Ex/ML code)
exception Parse_error of string
assume val ext_fun : int -> int           // trusted, unimplemented value (FFI, axioms)
assume new type handle : Type0            // new abstract type constructor
assume Ax : forall (x:int). x + 0 == x    // a named axiom (uppercase name)
```

There is no `deriving` keyword. Instances are derived by splices (section 14), and decidable equality is inferred per type (`eqtype`).

## 7. Patterns

```fstar
match v with
| 0 -> …                              // constant
| -1 -> …                             // negative integer constant (signed types only)
| 'a' | 'b' -> …                      // or-pattern
| x when x > 100 -> …                 // variable with guard
| _ -> …                              // wildcard

match t with
| Leaf -> …                           // constant constructor
| Node l x r -> …                     // constructor with argument patterns
| Node #_ .. -> …                     // `..` fills every remaining argument with _ (only as a constructor argument)
| Node (Node _ _ _) _ Leaf -> …       // nested

match e with
| (a, b) -> …                         // tuple
| (| n, v |) -> …                     // dependent pair
| [] | [_] -> …                       // list literal patterns
| h :: t -> …                         // cons
| { x = 0; y } -> …                   // record: field = pattern, or a punned field
| (x : nat) -> …                      // ascribed pattern
| `%List.Tot.length -> …              // name-quote pattern: the string of a fully qualified name

| Cons #a hd tl -> …                  // binding an implicit argument with #
```

**(sketch, forms from `atomicPattern`/`constructorPattern` in the grammar; `..` desugaring from `ToSyntax.fst`)**

Not available: as-patterns (`p as x`), range patterns, type-test patterns, view patterns, array patterns. Exhaustiveness is semantic: a missing case is fine if Z3 proves it unreachable from refinements (type-system page, section 1). `| p ~> e` is a **focus** branch: when any branch uses `~>`, only focused branches are checked and the rest are admitted (a debugging aid, warning "Focusing on only some cases").

## 8. Expressions and control flow

```fstar
if x > 0 then "pos" else "nonpos"
if debug then print_string "hi"                 // missing `else` means `else ()`

match l with | [] -> 0 | _ :: tl -> 1           // match … with
match n as m returns (y:int{y >= m}) with       // dependent match: name the scrutinee, give the result type
  | _ -> n
match n returns$ nat with | _ -> n              // `returns$`: result type must match exactly
if b returns int then 1 else 2                  // `returns` on if

function | Some x -> x | None -> 0              // match on the implicit last argument

begin e1; e2 end                                // block; same as (e1; e2)
e1; e2                                          // sequencing (e1 : unit)

let? x = opt_value in                           // monadic let (any operator after `let`)
let* x = m1 and* y = m2 in body                 // applicative pairing with `and<op>`
match? c with | true -> … | false -> …          // let? then match
if* cond then a else b                          // let* then if
validate x ;? next                              // e1 ;<op> e2 is let<op> _ = e1 in e2
x <-- m; rest                                   // old do-notation, uses ambient `bind` (deprecated)
m ;; rest                                       // bind ignoring the result (deprecated)
```

**(sketch; let-operator forms from `examples/misc/MonadicLetBindings.fst`, `Match.Returns.fst`)**

There are no loops in F*: use recursion or library combinators (`List.Tot.map`, `fold_left`, `FStar.Seq`). There are no comprehensions, no `break`/`continue`, no early `return`, no ternary operator (use `if`). Pulse adds `while`, `return`, `break`, `continue` and `goto` (Part II).

## 9. Operators

Precedence, loosest to tightest, from the parser README ("higher binds tighter"). An operator's level is fixed by its **first character**; longer symbol sequences inherit it.

```text
level  operators                                   assoc   notes
0      ;   ;<op>  ;;                               right   sequencing / monadic sequencing
1      <-                                          right   only after an indexing term: e.(i) <- v
5      <:   $:   (by …)                            —       ascription
10     <==>                                        right   iff (prop)
20     ==>                                         right   implication (prop)
30     ->                                          right   arrow (types)
40     \/                                          left    disjunction (prop)
50     /\                                          left    conjunction (prop)
60     ,                                           —       tuples
71     :=                                          —       ML reference assignment
72     |…   (||)                                   left    op0a: starts with |
73     &…   (&&)                                   left    op0b: starts with & (but lone & is a type former)
74     =…  <…  >…   (= == <> <= >= < > =!= =^)     left    op0c
75     $…                                          left    op0d
76     |>                                          left    reverse application
77     <|                                          right   application
78     @…  ^…   (@ list append, ^ string concat)   right   op1
79     +…  -…                                      left    op2 (binary minus at the same level)
80     - (prefix)   quote   `e                     —       unary minus, quotations
81     ::                                          right   cons
82     &                                           right   tuple / dependent tuple types
83     *…  /…  %…                                  left    op3L
84     **…                                         right   op3R (Pulse star **)
85     `f`                                         left    backtick infix application
86     |->…   and Unicode Math Symbol characters   right   op4 (Pulse |->, ∈, …)
100    application, atoms, prefix operators        left    f x y, !r, ~p, e.f, e.(i), e.[i]
```

```fstar
!r        ~p        ?x                // prefix operators: start with ! ~ or ? (tightest)
not b                                 // boolean negation is a function
-x                                    // sugar for ( ~- ) x since 2026
e.(i)   e.[i]   e.[|i|]   e.(|i|)     // mixfix indexing: ( .() ) ( .[] ) ( .[||] ) ( .(||) )
e.(i) <- v   e.[i] <- v               // mixfix update: ( .()<- ) …
x.f   M.x   M.(e)                     // projection, qualified name, local open
```

User-defined operators: any sequence of the symbol characters `! $ % & * + - . < > = ? ^ | ~ : @ # \ /` (excluding `//`), or a single Unicode "Math Symbol" character, defined with `let ( op ) …`. Since 2026 an operator's internal name is mangled uniformly by naming each character: `( + )` is `op_Plus`, `( <= )` is `op_Less_Equals`, `( .[] )` is `op_Dot_Lbrack_Rbrack`. Several operators may share a name across modules and are resolved by argument types ("overloading by type", August 2026), which is how machine integers use plain `+ - * / % < <= > >=`. Machine-integer variants keep a `^` suffix for wrapping and bitwise forms:

```fstar
x +%^ y   x -%^ y   x *%^ y           // wrapping (modular) arithmetic
x +?^ y                               // underspecified on overflow
x &^ y   x |^ y   x ^^ y              // bitwise and, or, xor
x <<^ n  x >>^ n                      // shifts
x =^ y   x <>^ y                      // machine-integer equality
```

Unicode alternatives recognized by the lexer: `∀ ∃ ⊤ ⊥ ⟹ ⟺ → ← ≔ ∧ ∨ ¬ ⸬ ▹ ÷ ‖ × ∗ ⇒ ≥ ≤ ≠ ≪ ◃ λ`.

## 10. Errors

```fstar
// ML-style exceptions (effects Ex / ML; checked only for partial correctness)
exception Parse_error of string
let parse (s:string) : ML int =
  if s = "" then raise (Parse_error "empty") else 1
let safe (s:string) : ML int =
  try parse s with
  | Parse_error msg -> 0
  | _ -> -1
let fail () : ML unit = failwith "unreachable"

// in verified code, errors are values
let div (x y:int) : option int = if y = 0 then None else Some (x / y)
let div' (x:int) (y:int{y <> 0}) : int = x / y      // or rule the error out by a precondition

// assertions are compile-time proof obligations, erased at run time
assert (x + 1 > x)
assume (x > 0)              // trusted fact
admit ()                    // give up on the current goal (trusted)
assert_norm (pow2 3 == 8)   // prove by normalization
```

**(sketch)**

There is no `?` operator, no `finally`/`defer` in F* (Pulse has `defer`), and no checked exceptions in F*'s types beyond the effect label. Error propagation in pure code uses `option`/`either` with let-operators (`let?`). Pulse's verified exceptions (`raises`, `try … catch`) are in Part II, section 10.

## 11. Effects, async and concurrency

```fstar
// abbreviations of existing effects
effect Stack (a:Type) = STATE a                          // (sketch, form only)

// a user-defined effect from a representation monad (post-2026 form)
type repr (a:Type) = int -> a & int
let return (a:Type) (x:a) : repr a = fun s -> x, s
let bind (a b:Type) (f:repr a) (g:a -> repr b) : repr b =
  fun s -> let x, s = f s in g x s
reifiable
reflectable
effect { ST with {repr; return; bind} }
let lift_PURE_ST (a:Type) (f:unit -> PURE a) : repr a = fun s -> f (), s
sub_effect Tot ~> ST = lift_PURE_ST
let get () : ST int = ST?.reflect (fun s -> s, s)     // M?.reflect: representation → computation
let put (v:int) : ST unit = ST?.reflect (fun _ -> (), v)
let incr () : ST unit = let n = get () in put (n+1)  // direct style; binds are inserted
let main = let _, n = reify (incr ()) 1 in n          // reify: computation → representation
```

**(real, `examples/layeredeffects/extraction/ParametricST.fst`; first line sketch)**

```fstar
total reifiable reflectable effect { … }   // qualifiers: total (terminating), reifiable, reflectable
new_effect { … }                          // older spelling of `effect { … }`
assume effect STATE                       // an abstract assumed effect (in ulib)
assume sub_effect Div ~> STATE            // an assumed lift
#print-effects-graph                      // pragma: dump the lattice
```

Since August 2026 effects carry **no indices**: the WP-indexed (`PURE a wp`) and layered indexed effect declarations of earlier versions no longer exist. F* has no effect handlers, `async`/`await`, generators, threads, channels or cancellation syntax. Concurrency is a Pulse library (`par`, task pools, locks; Part II).

## 12. Ownership and memory syntax

None in F* proper: values are immutable and garbage-collected (OCaml) or reference-counted (Cherry). ML references exist in `St`/`ML` code:

```fstar
let counter () : St int =
  let r = alloc 0 in      // FStar.All / ulib `alloc : a -> St (ref a)`
  r := !r + 1;            // := assignment, ! dereference
  !r
```

**(sketch)** Erasure markers are the nearest "modes": `GTot` (ghost computation), `erased t` with `hide`/`reveal`, `[@@erasable]` types. Ownership, permissions and manual memory are Pulse syntax (Part II, section 12) or Low* library calls (Part III).

## 13. Modules and visibility

```fstar
module MyProject.Stack            // first line: module name = file name (MyProject.Stack.fst)

open FStar.List.Tot               // bring all names into scope
open FStar.SizeT { v, fits, (+), (<) }        // restricted open (allow-list)
open FStar.UInt32 { (+) as add32 }            // with renaming
include FStar.Seq                 // re-export another module's names
module L = FStar.List.Tot         // module abbreviation
module _ = FStar.Tactics          // load without opening any name (unverified purpose)
friend MyProject.Impl             // see the implementation behind another module's interface

private let helper x = x          // not exported
let api x = helper x
```

**(sketch)**

- **Files**: `M.fst` (implementation) and optional `M.fsti` (interface of `val`s, types, classes). Since 0.9.7.0 the interface is checked first and its `open`s do not leak into the `.fst`.
- **Target-tagged files** (2026): `A-ocaml.fst`, `A-c.cherry.fst`, `A-model.fst` give per-backend implementations of one interface, selected by `--target` and `--codegen`.
- **Qualified names**: `FStar.List.Tot.length`, `L.length`; local open `L.(length x)` or `let open L in …`.
- **Visibility**: `private` hides from other modules; an `.fsti` hides everything it does not mention; `friend` breaks the abstraction. There are no packages or namespaces beyond dotted module names; projects are directories passed with `--include`.

## 14. Metaprogramming syntax

```fstar
// attributes
[@@ inline_let; "opaque_to_smt"]  let f x = x       // declaration attributes: [@@ a1; …; an]
[@ a]                                              // older single-attribute form (deprecated for lists)
let g ([@@@ unused] x:int) = 0                      // binder / field / constructor attributes: [@@@ …]

// qualifiers on declarations
inline_for_extraction noextract let mk_op (f:int -> int) = f   // inline at extraction / never extract
unfold let alias = int          // unfold during unification
irreducible let opaque_def = 3  // never unfold
opaque                         // (qualifier) opaque to SMT and normalizer
noeq  unopteq  private  total  new  assume  reifiable  reflectable

// quotations (Meta-F*, inside Tac code)
`(1 + 2)                        // static quotation: a `term`
`#t                             // antiquotation inside a quotation
`@x                             // splice a value into a quotation by quoting it dynamically
quote x                         // dynamic quotation
`%List.Tot.length               // name quote: the fully qualified name as a string

// tactics
assert (p x) by (norm [delta]; smt ())          // prove one goal with a tactic
let t : int = _ by (exact (`42))                 // synthesize a term
let t2 : int = synth (fun () -> exact (`42))     // same, explicit
[@@ preprocess_with my_tac]  let …               // rewrite syntax before checking
[@@ postprocess_with my_tac] let …               // replace by a provably equal term
[@@ normalize_for_extraction [delta_only [`%f]]] let …

// splices
%splice[] (constant_list "l1" [ 1uy ])           // run a Tac decls metaprogram, add its declarations
%splice[test1_repr; test1_down] (TypeRepr.entry (`%test1))   // names it will define
%splice_t[name] (tac)                            // typed splice: the tactic returns typing proofs

// normalization and evaluation
normalize_term (pow2 10)    norm [delta; zeta; iota; primops] e
reveal_opaque (`%f) f       // unfold an opaque_to_smt definition locally
#check List.Tot.length      // pragma: print the type
#eval get int #_            // pragma: evaluate (real, tests/micro-benchmarks/EvalTc.fst)

// language extensions
#lang-pulse                 // the rest of the file is parsed by the Pulse plugin
```

**(sketch; splice lines real from `examples/tactics/MkList.fst` and `tests/tactics/Test.TypeRepr.fst`)**

A single declaration in an extension language can also be embedded as a triple-backtick block named after the extension (the lexer's `BLOB` token) **(sketch)**:

~~~fstar
```pulse
fn f () { () }
```
~~~

Compile-time options are pragmas: `#set-options "--z3rlimit 20"`, `#push-options "--fuel 0 --ifuel 0"` … `#pop-options`, `#reset-options`, `#restart-solver`, `#show-options`. `reify e`, `M?.reflect e`, `range_of e` and `set_range_of e r` are keyword expressions. There are no macros in the Lisp/Rust sense and no runtime reflection.

## 15. Specification and proof syntax

```fstar
// contracts
val f (x:int) : Pure int (requires x > 0) (ensures fun r -> r > x)
val g (x:nat) : Tot nat (decreases x)
val lem (x:int) : Lemma (requires x > 0) (ensures x * x > 0) [SMTPat (x * x)]
val lem2 (x y:int) : Lemma (x + y == y + x) [SMTPatOr [[SMTPat (x + y)]; [SMTPat (y + x)]]]

// formulas (type prop)
forall (x:int). x + 0 == x
forall x y. {:pattern (f x y)} f x y == f y x        // explicit trigger
exists (n:nat). n > 5
p /\ q    p \/ q    p ==> q    p <==> q    ~p    True    False
x == y    x =!= y                                    // propositional (dis)equality
b2t b                                                // bool → prop (inserted automatically)

// termination
let rec ack (m n:nat) : Tot nat (decreases %[m; n]) = …
let rec walk (x:t) : Tot int (decreases {:well-founded my_rel x}) = …   // custom relation

// proof steps
assert (p);  assert p by tac;  assume p;  admit ();  assert_norm p
calc (==) {                                          // calculational proof
  (a + b) * c;
  == { distributivity a b c }                         // justification term (or {})
  a * c + b * c;
  == { }
  b * c + a * c;
}
introduce forall x. p x with lemma_p x               // since 2026 no hypothesis names
introduce p ==> q with proof_of_q ()                 // p is in context for the proof
introduce exists x. p x with witness and proof
introduce p /\ q with pf_p and pf_q
introduce p \/ q with Left pf_p
eliminate exists x. p x with use_x x                  // x bound in the body
eliminate p \/ q with e1 and e2
eliminate p /\ q with e
eliminate forall x. p x with v
eliminate p ==> q with pf_p

// ghost code and erasure
let rec spec_fun (n:nat) : GTot nat = …
let e : erased int = hide 3
let i : GTot int = reveal e

// tests as syntax
[@@expect_failure [19]] let bad : nat = -1            // must fail, with error 19
let _ = assert_norm (sort [3;1;2] == [1;2;3])         // compile-time unit test
```

**(sketch; `introduce`/`eliminate` forms from `CHANGES.md` "Syntax" and `r_intro`/`r_elim` in the grammar)**

Lemmas are ordinary functions (`let rec lem … : Lemma … = …`); there are no `theorem`/`proof` keywords. Proof-state options: `--fuel`, `--ifuel`, `--z3rlimit`, `--split_queries` (removed in 2026), `--quake N/k`.

## 16. Foreign interface

```fstar
// bind an external implementation; its type is trusted
[@@custard_extern "c_rand"]
assume val rand : unit -> ML int
[@@custard_c_header "mylib.h"]
assume val compress : buf:… -> ST unit

// per-target implementations of one interface (files, not syntax)
// FStar.String.fsti, FStar.String-ocaml.fst, FStar.String-c.cherry.fst, FStar.IO-model.fst

// C-specific attributes (direct C backend)
[@@CPrologue "__device__"]                         // emit a prologue (CUDA via Kuiper)
[@@custard_c_closure_prologue "__attribute__((target(\"avx2\")))"]
[@@custard_c_closure_guard "defined(__x86_64__)"]
[@@custard_c_ifdef "HAS_AVX2"] assume val has_avx2 : bool

// OCaml-side derivation
[@@PpxDerivingShow; PpxDerivingYoJson] type msg = …
```

**(sketch; attribute names from `CHANGES.md` and the runtime page)** Entry points are command-line options, not syntax: `--custard_main`, `--custard_entry M.f`, `--custard_entry_module M`, with `--codegen OCaml|FSharp|C|KrmlC|KrmlRust|Plugin` (and Cherry). Refinements are erased at the boundary: foreign callers are not checked.

## 17. Language-specific forms

**Effects as type annotations.** Every arrow ends in a computation type; `Tot` is the default and the checker lifts silently up the lattice `Tot ~> GTot`, `Tot ~> Nd ~> Div ~> St ~> ML`, `Ex ~> ML`, `Nd ~> Tac`.

**Discriminators, projectors and refinements combine.** `Cons?.hd l` only typechecks where Z3 proves `Cons? l`.

**Type-level programs.** Any total function can compute a type:

```fstar
let rec denote_typ (t:typ) : Type =
  match t with
  | Bool -> bool
  | Int -> int
  | Arrow t1 t2 -> (denote_typ t1 -> denote_typ t2)
```

**(real, `doc/book/code/Part2.HOAS.fst`)**

**Coercions** inserted silently: `bool → prop` (`b2t`), `prop → Type` (`squash`), `t ↔ erased t` (`hide`/`reveal`), and any function marked `[@@coercion]`.

## 18. A complete file

**(sketch)** A bounded stack as a pure module, with a type class, a refined record, a precondition, an exception-free API, a lemma with a trigger, and compile-time tests.

```fstar
module BoundedStack

open FStar.List.Tot

(** A capacity is a positive integer. *)
let capacity = n:nat{n > 0}

noeq type stack (a:Type) = {
  cap   : capacity;
  items : l:list a{length l <= cap};
}

class has_show (a:Type) = { show : a -> string }
instance show_int : has_show int = { show = string_of_int }

let empty (#a:Type) (c:capacity) : stack a = { cap = c; items = [] }

let size #a (s:stack a) : nat = length s.items

let is_full #a (s:stack a) : bool = size s = s.cap

let push #a (x:a) (s:stack a{not (is_full s)}) : r:stack a{size r = size s + 1} =
  { s with items = x :: s.items }

let pop #a (s:stack a) : option (a & stack a) =
  match s.items with
  | [] -> None
  | hd :: tl -> Some (hd, { s with items = tl })

let try_push #a (x:a) (s:stack a) : either string (stack a) =
  if is_full s then Inl "full" else Inr (push x s)

let rec render #a {| has_show a |} (l:list a) : Tot string (decreases l) =
  match l with
  | [] -> ""
  | [x] -> show x
  | x :: tl -> show x ^ ", " ^ render tl

let to_string #a {| has_show a |} (s:stack a) = "[" ^ render s.items ^ "]"

let pop_push (#a:Type) (x:a) (s:stack a{not (is_full s)})
  : Lemma (pop (push x s) == Some (x, s))
          [SMTPat (pop (push x s))]
  = ()

let push_twice (s:stack int{size s + 2 <= s.cap}) : stack int =
  let s1 = push 1 s in
  push 2 s1                    // Z3 proves `not (is_full s1)` from size s1 = size s + 1

let test () =
  let s = push 2 (push 1 (empty #int 3)) in
  assert (size s == 2);
  assert_norm (to_string s == "[2, 1]")

[@@expect_failure [19]]
let overflow () = push 1 (push 0 (empty #int 1))     // rejected: the stack is full
```

## 19. Syntax that changed recently or is unstable

| Change | Version | Old → new |
| --- | --- | --- |
| Hand-written Pratt parser and lexer in F* replace Menhir/sedlex | 2026 (exact release unverified) | Same ASTs; better syntax-error messages |
| Uniform operator mangling | 2026 (master `CHANGES.md`) | `op_Addition` → `op_Plus`; prefix minus defined as `( ~- )` |
| `introduce`/`eliminate` lose hypothesis names and `returns` | 2026 | `introduce P ==> Q with h. e` → `introduce P ==> Q with e`; old form is an error |
| Overloading by type | Aug 2026 | Several `open`ed definitions of one name coexist; `--ext fstar:overload=off` restores scoping |
| Machine-integer operators | Aug 2026 | `+^ -^ *^ /^ %^ <^ <=^ >^ >=^` → `+ - * / % < <= > >=`; old names deprecated (warning 288) |
| Effects without indices | Aug 2026 (PR #4378) | WP-indexed `PURE a wp`, layered indexed effects and DM4F removed; `effect { M with {repr; return; bind} }` |
| `Nd` effect | Sep 2026 | New label between `Tot` and `Dv` |
| `nonempty` moved to `Prims` | 2026 | `FStar.Nonempty` removed |
| `new` on non-type declarations ignored | 2026 | Warning 363 |
| Low* and monotonic heaps leave `ulib` | Feb–Apr 2026 | Now FStarLang/LowStar; HACL* frozen on an older F* |
| `--codegen` values | Oct 2026 | `--codegen Custard --custard_backend X` → `--codegen X`; `krml` → `KrmlC`/`KrmlRust` |
| Type-class argument brackets | 0.9.7.0 | `[| c |]` → `{| c |}` |
| Variants with record payloads, Unicode operators, `if<op>`, operator field names, let-operators, `as` keyword, `&` for tuple types, `[@@ …]` attributes, `[@@@ …]` binder attributes, local record open | 0.9.7.0 | `a * b` tuple types → `a & b` (`*` kept for multiplication) |
| Removed qualifiers | earlier | `abstract` removed (use interfaces); `inline` → `unfold`; `logic` deprecated |
| Equality ascription `e $: t` | experimental | Warning "subject to redesign" |

---

# Part II: Pulse

Pulse is a surface language for separation-logic programs, parsed by a plugin that extends F*'s grammar. A file opts in with `#lang-pulse` after its `module` line; after that it may mix F* declarations and Pulse `fn`s. Checked against `PulseSyntaxExtension.Grammar.fst` and the examples under `pulse/share/pulse/examples/`.

## II.1 Lexical structure

Comments, identifiers, literals and operators are F*'s. Inside a `#lang-pulse` file these identifiers become **keywords** and can no longer be used as names:

```text
mut  invariant  predicate  while  fn  divergent  each  rewrite  fold  atomic  ghost
unobservable  opens  show_proof_state  norewrite  preserves  goto  label  return
continue  break  defer  raises
recognized in statement position only:  raise  catch
```

Statements are separated by `;` and grouped by braces; layout is irrelevant. A trailing `;` before `}` is allowed.

## II.2 Literals

As in F*. Array initializers add one form:

```pulse
let mut a = [| 0uy; 16sz |];      // stack array of 16 zero bytes (length must be a compile-time constant)
```

## II.3 Bindings

```pulse
let x = e;                         // immutable binding (a value)
let (a, b) = pair;                 // destructuring
let [@@@inline_let] (a, b) = e;    // attributes on the whole pattern (Dec 2026)
let mut r = 0;                     // mutable stack local; r : ref int, owned until scope end
let mut r : UInt32.t = 1ul;        // with a type
let mut x : UInt32.t;              // uninitialized local
let v = !r;                        // read
r := v + 1;                        // write
let y = if (b) { 1 } else { 2 };   // statement initializers: if, try
norewrite let x = e;               // keep the binding out of the automatic rewriting of the context
```

**(sketch; uninitialized form real, `pulse/test/Goto.fst`)**

## II.4 Functions

```pulse
fn incr (r:ref int)                       // terminating function: type stt
  requires pts_to r 'v                    // 'v: an implicit ghost variable, bound automatically
  ensures  pts_to r ('v + 1)
{ let x = !r; r := x + 1 }

fn sum (x y:int) returns r:int ensures pure (r == x + y) { x + y }

ghost fn lemma_like (r:ref int) preserves pts_to r 'v { () }        // erased; ghost steps only
atomic fn store (r:A.atomic_ref U32.t) (v:U32.t) … { … }            // one atomic step
unobservable fn step … { … }                                         // no observable step
divergent fn spin (l:lock) … { … }                                   // may loop forever (stt_div)

fn rec length (l:llist) requires … returns n:nat ensures … decreases l { … }   // recursion
divergent fn rec server () … { … }

fn swap u#a (#a: Type u#a) (r0 r1:ref a) … { … }   // universe parameters
fn f : typ = fn (x:int) { … }                      // definition as a lambda with an ascribed type
fn decl_only (x:int) requires p ensures q          // a declaration without a body (in an interface)

// annotations, any order, repeatable (several requires/ensures are joined with **)
requires p    ensures q    preserves p    returns x:t    returns t
opens [i; j]  raises (fun (e:exn_ty) -> r e)  decreases m  norewrite
```

**(sketch, grammar `p_comp_type`, `p_pulse_decl`)**

Local functions and closures are statements:

```pulse
fn new_counter () returns c:ctr ensures c.inv 0
{
  let x = Box.alloc 0;
  fn next (i:erased int) requires pts_to x i returns j:int ensures pts_to x (i + 1) ** pure (j == reveal i)
  { let j = !x; x := j + 1; j };
  …
}
f arg (fn x { body })                 // a Pulse lambda as an argument
```

**(sketch based on `PulseTutorial.HigherOrder.fst`)**

A `fn` type is also an F* term: `fn (x:int) requires p ensures q` is `x:int -> stt unit p (fun _ -> q)`, and `ghost fn …` is `stt_ghost …`.

## II.5 Types

Pulse uses F* types plus computation types and separation-logic propositions (`slprop`):

```pulse
stt a pre post                     // terminating
stt_div a pre post                 // possibly divergent
stt_ghost a opens pre post         // ghost
stt_atomic a #obs opens pre post   // atomic
ref a   box a   array a   vec a   A.atomic_ref t   closure t
```

```pulse
emp                                // no resources
pure p                             // a pure fact
p ** q                             // separating conjunction
exists* x y. p x y                 // existential over resources
forall* x. p x                     // universal
r |-> v                            // points-to, full permission
r |-> Frac f v                     // points-to with fraction f
pts_to r #p v                      // same, explicit permission p : perm (1.0R, 0.5R …)
p @==> q                           // trade: give up p once to get q
inv i p    later_credit 1    live r    is_unreachable
```

**(sketch)**

## II.6 Data type declarations

Types are F* types (records, inductives, `noeq`). Recursive heap structures pair an F* data type with a representation predicate written in F*:

```fstar
noeq type node (t:Type0) = { head : t; tail : llist t; }
and node_ptr (t:Type0) = ref (node t)
and llist (t:Type0) = option (node_ptr t)

let rec is_list #t ([@@@mkey] x:llist t) (l:list t) : Tot slprop (decreases l) =
  match l with
  | [] -> pure (x == None)
  | head::tl -> exists* (p:node_ptr t) (tail:llist t).
      pure (x == Some p) ** pts_to p { head; tail } ** is_list tail tl
```

**(real, `PulseTutorial.LinkedList.fst`)** The grammar also accepts `let predicate name binders = slprop` as a Pulse declaration **(unverified: no use found in the examples)**.

## II.7 Patterns

F* patterns, in `match` statements with braced branches:

```pulse
match l {
  None -> { … }
  Some p -> { … }
  norewrite Some _ -> { … }        // do not rewrite the context with the branch equation
}
```

Since 2026 each branch also knows the scrutinee matched none of the earlier patterns.

## II.8 Expressions and control flow

```pulse
if (x < y) { … } else if (b) { … } else { … }      // parentheses are conventional; braces required
if (!x < !y) requires live y ensures y |-> 42 { y := !x + 36; }  // annotated conditional (2026)

match e ensures post { p -> { … } }

while (!i < len)                                   // condition is a statement
  invariant exists* vi. R.pts_to i vi ** pure (SZ.v vi <= SZ.v len)
  decreases (SZ.v len - SZ.v !i)                   // without decreases the loop is divergent
{ … }
// loop clauses: invariant p | requires p | ensures p | decreases m (repeatable)

{ s1; s2 }                                         // block
{ … } ensures post label done:                     // labelled block (post-annotated)
label fail: { … }                                  // forward-jump label
goto fail;    goto done v;                         // jump forward to a label (with a value)
return;       return e;                            // early return
break;        continue;                            // in loops
open Pulse.Lib.Box;                                // local open
#set-options "--z3rlimit 20" { … }                 // options for a block
```

**(sketch; labels and goto from `pulse/test/Goto.fst`; annotated `if` real from `CHANGES.md`)**

Proof hints are statements:

```pulse
assert (pts_to r 1);                       // check the context
assume (pure (x > 0));                     // trusted
with v. assert (pts_to r v);               // bind existential witnesses from the context
fold (snapshot r v);   unfold pts_to;      // fold / unfold a user-defined predicate
fold [p; q] (my_pred x);                   // restrict which definitions unfold
rewrite (pts_to r a) as (pts_to r b);      // rewrite by equality
rewrite (pts_to x 0) as (c.inv 0) by tac;  // with a tactic
rewrite each x as y, a as b in p;          // rename occurrences
introduce exists* x. p x with w;           // introduce an existential
show_proof_state;                          // print the context and stop
calc (==) { … }                            // calc proofs as statements
```

**(sketch, forms from `proof_hint` in the grammar and `PulseTutorial.MonotonicRef.fst`)**

## II.9 Operators

F*'s, plus the `slprop` operators `**` (op3R) and `|->` (op4), and `@==>`. Array indexing `a.(i)` and update `a.(i) <- v` are statements.

## II.10 Errors

```pulse
divergent fn raise_code (code:nat)
  returns x:int
  ensures is_unreachable
  raises (fun (e:nat) -> pure (e == code))   // an ownership protocol indexed by the payload
{
  raise code
}

divergent fn catch_code ()
  returns x:int
  ensures pure (x == 7)
{
  try
    returns x:int
    ensures pure (x == 7)
    raises (fun (e:nat) -> pure (e == 1))
  {
    raise_code 1
  }
  catch {
    1 -> { 7 }
  }
}
```

**(real, `pulse/share/pulse/examples/native_exceptions/Example.NativeExceptions.Basic.fst`)**

```pulse
let outer = B.alloc "outer";
defer (B.pts_to outer "outer") { note 1ul; B.free outer };   // cleanup, checked from its pre to emp
```

**(real, `Example.NativeExceptions.Stress.fst`)** Native exceptions (December 2026) verify but extraction refuses them. `raises` is not allowed on ghost or atomic functions, and only one `raises` clause is allowed.

## II.11 Effects, async and concurrency

```pulse
divergent
fn par (#preL: slprop) #postL #preR #postR
  {| is_send preL, is_send postL, is_send preR, is_send postR |}
  (f:unit -> stt unit preL (fun _ -> postL))
  (g:unit -> stt unit preR (fun _ -> postR))
  requires preL
  requires preR
  ensures postL
  ensures postR
```

**(real, `Pulse.Lib.Par.fsti`)** Concurrency is library calls (`par`, `par_div`, task pool `spawn`/`await`, `SpinLock`, `Mutex`, `Atomic`), all `divergent`. Invariants: `with_invariants`, `opens`, `later_credit`. No `async`/`await`, no cancellation.

## II.12 Ownership and memory syntax

```pulse
let mut x = 0;                         // stack; must be fully owned again at scope end
let b = Box.alloc 0;  Box.free b;      // heap box
let v = V.alloc 0uy len;  V.free v;    // heap vector
let g = GR.alloc 0;                    // ghost reference, erased
share r;  gather r;                    // split / rejoin fractional permission (ghost)
V.share a;  V.gather a;
#p:perm   #(p /. 2.0R)                 // permission arguments
```

**(sketch)** Escape hatches: `admit ()`, `assume_ p`, `stt_admit`, `as_atomic`.

## II.13 Modules

F*'s (`module`, `open`, `module X = …`); `open M;` is also a statement.

## II.14 Metaprogramming

F* attributes and tactics apply: `[@@ pulse_unfold]`, `[@@ expect_failure]`, `[@@@ Rust_generics_bounds ["Copy"]]`, `rewrite … by tac`. The Pulse checker is itself a typed-splice plugin.

## II.15 Specification and proof

Covered by `requires`/`ensures`/`preserves`/`returns`/`opens`/`raises`/`decreases`, loop `invariant`, and the proof hints in II.8.

## II.16 Foreign interface

As F*: `assume val` with `stt` types, plus Custard attributes. Extraction: `--codegen C`, `KrmlC`, `KrmlRust`, `OCaml`.

## II.17 Language-specific forms

`'v` tick variables: an implicit, erased variable bound for the whole signature. Frames are inferred: a function's `requires` describes only what it touches.

## II.18 A complete file

**(real)** The opening section of the overview (`PulseTutorial.Loops.fst`) and the majority-vote program in [overview](overview.md#try-reading-this) are complete Pulse files.

## II.19 Recent changes

| Change | Version |
| --- | --- |
| `fn` is terminating, `divergent fn` may loop; `while` needs `decreases` to stay terminating | Jul 2026 (PR #4358) |
| `stt` semantically total; only divergent computations storable in the heap | Dec 2026 (PR #4948) |
| `raises`, `raise`, `try … catch`, `defer`; exceptions not extractable | Dec 2026 (PR #4961) |
| `if … requires … ensures` | 2026 |
| Attributes on destructuring `let` | 2026 |
| `Pulse.Lib.BoundedIntegers` removed (use overloading) | Aug 2026 |
| Grammar ported from Menhir (`pulseparser.mly`) to F* | 2026 |

---

# Part III: Low*

Low* is not a separate grammar: it is F* code restricted to a C-like subset and the LowStar libraries (`LowStar.Buffer`, `FStar.HyperStack.ST`). It relies on heap-indexed effects, which the August 2026 effect simplification removed from F*, so the forms below are for the pre-2026 F* that HACL* is frozen on **(inferred from `CHANGES.md` and the LowStar move; FStarLang/LowStar compatibility with `v2026.12.20` unverified)**.

```fstar
module B = LowStar.Buffer
module HS = FStar.HyperStack
open FStar.HyperStack.ST

let on_the_stack (): Stack UInt64.t (fun _ -> True) (fun _ _ _ -> True) =
  push_frame ();                // new stack frame (region)
  let b = B.alloca 0UL 64ul in  // stack array → C local array
  b.(0ul) <- 32UL;              // update (requires live + in bounds)
  let r = b.(0ul) in            // read
  pop_frame ();                 // frame and its allocations die
  r
```

**(real, KaRaMeL manual `Core.rst`)**

```fstar
Stack t (requires fun h -> …) (ensures fun h0 r h1 -> …)   // no heap allocation
ST t (requires …) (ensures …)                              // may allocate on the heap
StackInline t …                                            // inlined into the caller's frame
Unsafe t …                                                 // push_frame/pop_frame themselves

B.malloc HS.root 0uy len   B.free b   B.sub b 1ul 1ul   B.gcmalloc …   // allocation, views
live h b   disjoint b1 b2   modifies (loc_buffer b) h0 h1   loc_union l1 l2   B.as_seq h b
inline_for_extraction noextract let mk_expand … = …       // specialize generic code before KaRaMeL
```

**(sketch, names from the memory page's LowStar excerpts)** Machine integers use the suffix literals of section 2, and every arithmetic operation carries an overflow precondition.

## Sources

- F* repository at tag `v2026.12.20` (https://github.com/FStarLang/FStar), read locally:
  - `src/parser/FStarC.Parser.Lexer.fst` (keyword, operator and Unicode tables; literal, comment and string rules), `FStarC.Parser.Grammar.fst` (atoms, patterns, binders, leading and trailing rules, declarations, qualifiers, pragmas), `src/parser/README` (precedence table), `FStarC.Parser.AST.fst` (focus branches, ref-set literal), `src/tosyntax/FStarC.ToSyntax.ToSyntax.fst` (`..` patterns), `src/basic/FStarC.Ident.fst` (reserved prefix)
  - `pulse/src/syntax_extension/PulseSyntaxExtension.Grammar.fst` (Pulse keywords, statements, annotations)
  - `CHANGES.md` (master section: Syntax, Overloading by type, `Nd`, Pulse, Effects, Core typechecker; 0.9.7.0: Syntax, Typeclass argument syntax, Module system)
  - Tests and examples: `tests/micro-benchmarks/TcSyntax.fst`, `EvalTc.fst`, `Match.Returns.fst`, `tests/prettyprinting/SeqLit.fst`, `examples/misc/MonadicLetBindings.fst`, `examples/layeredeffects/extraction/ParametricST.fst`, `examples/tactics/MkList.fst`, `tests/tactics/Test.TypeRepr.fst`, `pulse/test/Goto.fst`, `pulse/share/pulse/examples/by-example/*.fst`, `pulse/share/pulse/examples/native_exceptions/*.fst`
  - `ulib/Prims.fst`, `ulib/FStar.Tactics.V2.Derived.fst`, `pulse/lib/pulse/lib/Pulse.Lib.Par.fsti`
- *Proof-Oriented Programming in F\** (`doc/book/PoP-in-FStar/book/` and `doc/book/code/`): https://fstar-lang.org/tutorial/
- F* releases page (confirms `v2026.12.20` as the latest release on 2026-12-20): https://github.com/FStarLang/FStar/releases
- KaRaMeL manual (Low* `Stack` example): https://fstarlang.github.io/lowstar/html/
- The other pages in this folder for Low* library names and runtime attributes: [memory](memory.md), [runtime](runtime.md), [effects](effects.md), [type-system](type-system.md)
