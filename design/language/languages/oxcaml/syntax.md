# OxCaml (with OCaml 5): syntax

Part I describes upstream OCaml 5.4 and 5.5 (5.5.2, 2026-10-23), checked against the [OCaml 5.5 manual](https://ocaml.org/manual/5.5/) ([lexical conventions](https://ocaml.org/manual/5.5/lex.html), [expressions](https://ocaml.org/manual/5.5/expr.html), [language extensions](https://ocaml.org/manual/5.5/extn.html), [effects](https://ocaml.org/manual/5.5/effects.html)) and the [5.4](https://ocaml.org/releases/5.4.0) / [5.5](https://ocaml.org/releases/5.5.0) release notes.
Part II describes the OxCaml extensions as of `oxcaml/oxcaml` `main` at `87bed6c` (2026-12-19; latest release `5.4.0-ox9`), checked against the [OxCaml documentation](https://oxcaml.org/documentation/) (source: `jane/doc/extensions/`) and the compiler's own grammar, [`parsing/parser.mly`](https://github.com/oxcaml/oxcaml/blob/main/parsing/parser.mly) and [`parsing/lexer.mll`](https://github.com/oxcaml/oxcaml/blob/main/parsing/lexer.mll).

Back to [overview](overview.md). Labels: **(real)** copied or lightly abridged from the cited source; **(sketch)** composed from documented forms, not compiled. Maturity tags **[OxCaml · Stable / Beta / Alpha]** are the compiler's own (`parsing/language_extension.ml`); Stable extensions are on by default, Beta/Alpha need `-extension-universe beta|alpha` or `-extension <name>` (see [tooling](tooling.md#stability-classification)). OxCaml is based on OCaml 5.4, so OCaml 5.5-only forms are marked as such.

## Contents

- [Part I: OCaml 5](#part-i-ocaml-5)
- [Part II: OxCaml extensions](#part-ii-oxcaml-extensions)
- [Sources](#sources)

## Part I: OCaml 5

### 1. Lexical structure

```ocaml
(* a comment (* comments nest *) "strings inside comments are lexed: *)" *)
(** a documentation comment, attached to the next or previous item (odoc) *)
(**/**)  (* odoc: stop/start documentation *)
(*)      (* warning: this is a comment opener followed by ')' *)

let snake_case_value = 1          (* values, functions, fields, labels, type names: lowercase *)
type my_type = My_constructor     (* constructors, modules, module types: Capitalized *)
module Http_client = struct end
let x' = 1 and _unused = 2        (* ' allowed after the first char; leading _ silences "unused" *)
let \#effect = 3                  (* raw identifier: a keyword used as an identifier (5.x) *)
```

- Identifiers: `(letter | _) { letter | 0…9 | _ | ' }`; letters include some Latin-1 letters. Case is significant and carries meaning (lowercase = value/type, capitalised = constructor/module).
- Layout is free-form: whitespace and newlines are insignificant. `;` sequences expressions, `;;` optionally ends a top-level phrase (needed only in the REPL or after a top-level expression).
- `#` at the start of a line followed by a number and a string is a line-number directive. Toplevel directives start with `#` (`#use "f.ml";;`, `#require "core";;`).

Keywords **(real, manual §lexical conventions, 5.5)**; all are reserved, `effect` since 5.3:

```
and         as          assert      asr         begin       class
constraint  do          done        downto      effect      else
end         exception   external    false       for         fun
function    functor     if          in          include     inherit
initializer land        lazy        let         lor         lsl
lsr         lxor        match       method      mod         module
mutable     new         nonrec      object      of          open
or          private     rec         sig         struct      then
to          true        try         type        val         virtual
when        while       with
```

Always-reserved symbol sequences **(real, manual)**:

```
!=    #     &     &&    '     (     )     *     +     ,     -
-.    ->    .     ..    .~    :     ::    :=    :>    ;     ;;
<     <-    =     >     >]    >}    ?     [     [<    [>    [|
]     _     `     {     {<    |     |]    ||    }     ~
```

`.~` is reserved for MetaOCaml. Camlp4-era words to avoid: `parser value $ $$ $: <: << >> ??`.

### 2. Literals

```ocaml
(* integers: int is 63-bit on 64-bit native, 31-bit on 32-bit, 32-bit under js_of_ocaml *)
42  1_000_000  0xFF  0o755  0b1010  -17
42l   (* int32 *)   42L   (* int64 *)   42n   (* nativeint *)

(* floats: always a dot or an exponent; hex floats allowed *)
3.14  1.  1e-9  6.02e23  1_000.5  0x1.8p3  nan  infinity   (* nan, infinity: Stdlib values *)

(* chars: 8-bit bytes *)
'a'  '\n'  '\t'  '\\'  '\''  '\065'  '\x41'  '\o101'

(* strings: immutable byte sequences; no interpolation in the language *)
"hello\n"  "tab\tquote\"backslash\\"  "\u{1F600}"     (* \u{...} only in strings *)
"line one \
   continues here"                                     (* \newline + blanks are skipped *)
{|raw "quoted" string, no escapes|}
{id|may contain |} safely|id}                         (* quoted strings with a delimiter id *)

(* format strings: a string literal typed as a format when used with Printf/Format *)
Printf.printf "%s has %d items (%.2f%%)\n" name n pct

true  false  ()                                        (* bool, unit *)

(* collections *)
[ 1; 2; 3 ]   1 :: 2 :: []   []                        (* list *)
[| 1; 2; 3 |]  [||]                                    (* array; also iarray/floatarray by type (5.4) *)
(1, "a", true)   1, "a"                                (* tuple; parentheses optional *)
(~x:1, ~y:2)     ~x:1, ~y:2                            (* labelled tuple (5.4) *)
{ name = "b"; size = 3 }                               (* record (needs a declared type) *)
{ r with size = 4 }                                    (* functional update *)
`Get   `Tag 42                                         (* polymorphic variant tags *)
Some 3   None   Ok "x"   Error e                       (* constructors from Stdlib *)
lazy (expensive ())                                    (* a lazy value *)
```

No literal syntax for maps, sets, ranges, regexes, bytes, durations or symbols: those are library values (`Map.Make`, `Str.regexp`, `Bytes.of_string`). Character ranges exist only in patterns (`'a'..'z'`).

### 3. Bindings and declarations

```ocaml
let x = 1                                  (* top-level binding: immutable *)
let x = x + 1                              (* shadowing, not mutation *)
let a, b = (1, 2)                          (* destructuring with any irrefutable pattern *)
let { name; size = s } = record            (* record pattern; name is punned *)
let (x : int) = 3                          (* annotated *)
let x : int = 3
let _ = side_effect ()                     (* discard *)
let () = print_endline "run at module init"

let x = 1 and y = 2                        (* simultaneous: y cannot see x *)
let rec even n = n = 0 || odd (n - 1)      (* recursion needs rec *)
and odd n = n <> 0 && even (n - 1)

let total = let a = 1 in let b = 2 in a + b    (* expression-level let ... in *)

let r = ref 0 in r := !r + 1; incr r       (* mutable cell: ref, :=, ! (Stdlib) *)

let module M = Map.Make (String) in ...    (* local module *)
let open List in ...                       (* local open; also M.(expr) *)
let exception Found of int in ...          (* local exception *)
let type t = int in ...                    (* local type: OCaml 5.5; not in OxCaml (5.4 base) *)
let rec ones = 1 :: ones                   (* recursive value definition (cyclic data) *)
```

There are no constants distinct from `let`, no `var`, and no assignment to variables (upstream): mutation goes through `ref`, `mutable` record fields and arrays. OxCaml adds `let mutable` ([Part II §3](#ii3-bindings)).

### 4. Functions

```ocaml
let add x y = x + y                         (* curried: int -> int -> int *)
let add = fun x y -> x + y                  (* the same, as a lambda *)
let add (x : int) (y : int) : int = x + y   (* annotated parameters and result *)
let inc = add 1                             (* partial application *)

let classify = function                     (* one-argument function defined by cases *)
  | 0 -> "zero"
  | n when n < 0 -> "negative"
  | _ -> "positive"

let swap (a, b) = (b, a)                    (* patterns as parameters *)
let get_name { name; _ } = name
let f () = 42                               (* unit parameter *)

(* labelled and optional arguments *)
let make ~name ~size = (name, size)         (* ~name: labelled, punned *)
let make ~name:n ~size:(s : int) = (n, s)   (* label with a different pattern *)
let greet ?(greeting = "hi") name = greeting ^ " " ^ name   (* optional with default *)
let pad ?width s = match width with None -> s | Some w -> ...  (* ?width : int option *)
let pad ?width:(w = 8) s = ...
make ~name:"b" ~size:3                      (* labels can be given in any order *)
make ~size:3 ~name:"b"
let name = "b" and size = 3 in make ~name ~size   (* punning at the call site *)
greet ~greeting:"yo" "sam"
greet ?greeting:None "sam"                  (* pass an option explicitly *)

(* locally abstract types and explicit polymorphism *)
let f (type a) (x : a) : a list = [ x ]
let rec eval : type a. a expr -> a = fun e -> ...      (* polymorphic recursion / GADTs *)
let id : 'a. 'a -> 'a = fun x -> x

(* polymorphic parameters: OCaml 5.5 (also OxCaml · Stable) *)
let extract (getter : 'a. 'a t -> 'a) = (getter t1, getter t2)

(* module-dependent functions ("modular explicits"): OCaml 5.5 only *)
val mapM : (module M : Monad) (f : 'a -> 'b M.t) : 'a list -> 'b list M.t   (* (real, 5.5 notes) *)

(* operators are functions *)
( + ) 1 2                                   (* = 3 *)
List.map (( * ) 2) xs
let ( +^ ) a b = a ^ " " ^ b                (* define an infix operator *)
let ( ~- ) x = Int.neg x                    (* redefine prefix minus *)
let ( !! ) r = !r                           (* prefix operator *)

(* pipelines and application operators (Stdlib functions, not syntax) *)
xs |> List.filter is_even |> List.map succ
print_endline @@ string_of_int @@ 42

(* binding operators: user-defined let*/let+/and* (since 4.08) *)
let ( let* ) = Option.bind
let ( and* ) a b = match a, b with Some a, Some b -> Some (a, b) | _ -> None
let sum = let* a = find "a" and* b = find "b" in Some (a + b)
```

Tail calls are guaranteed on native code. Function application is left-associative and binds tighter than every infix operator.

### 5. Types

```ocaml
(* annotations *)
(e : int)                        (* type constraint *)
(e :> super)                     (* coercion (subtyping: objects, polymorphic variants, private) *)
(e : sub :> super)

(* primitive types *)
int  float  bool  char  string  bytes  unit  exn
int32  int64  nativeint  'a array  'a list  'a option  ('a, 'e) result
'a lazy_t  'a ref  ('a, 'b, 'c) format  floatarray  'a iarray (5.4)

(* type expressions *)
'a                               (* type variable *)
_                                (* anonymous type variable (in annotations) *)
int -> string -> bool            (* function: right-associative *)
name:string -> ?size:int -> unit -> t     (* labelled / optional parameters *)
int * string                     (* tuple *)
x:int * y:int                    (* labelled tuple (5.4) *)
int list    (int, string) Hashtbl.t       (* type application, postfix *)
M.t   M.N.t                      (* path *)
M.(t * u)                        (* local open in a type (since 5.2, unverified) *)
'a. 'a -> 'a                     (* explicit polymorphism (in annotations, records) *)
(module S)                       (* package type of a first-class module *)
(module S with type t = int)
(module M : S) -> M.t            (* module-dependent function type: OCaml 5.5 only *)
< name : string; .. >            (* open object type (row variable) *)
< name : string >                (* closed object type *)
#widget                          (* any object type compatible with class type widget *)
[ `A | `B of int ]               (* exact polymorphic variant type *)
[> `A | `B ]                     (* at least these tags *)
[< `A | `B > `A ]                (* at most A, B; at least A *)
[ base | `C ]                    (* union by inclusion of another variant type *)
int as 'a                        (* name a type in place (also recursive types with -rectypes) *)
```

Aliases, abstraction and constraints:

```ocaml
type id = int                                    (* alias *)
type 'a pair = 'a * 'a                           (* parameterised alias *)
type t                                           (* abstract (in signatures) *)
type ('k, 'v) table = ('k * 'v) list
type +'a box = Box of 'a                         (* variance: + covariant, - contravariant *)
type !'a inj                                     (* ! injective; +- / -+ bivariant (5.4) *)
type 'a t = 'a list constraint 'a = int          (* constraint *)
type t = private int                             (* private abbreviation: readable, not constructible *)
type nonrec t = t list                           (* refer to the outer t *)
type t = external "name"                         (* external types: OCaml 5.5 only *)
```

There are no untagged unions, intersections, literal types (beyond polymorphic variant tags), null, or type-level functions. Optionals are `'a option`. Generic constraints are expressed through modules (functor parameters) or row variables, not bounds on type variables.

### 6. Data type declarations

```ocaml
(* records: nominal, fields may be mutable *)
type bucket = { name : string; mutable size : int; tags : string list }
type 'a node = { value : 'a; next : 'a node option }
type poly = { id : 'a. 'a -> 'a }                (* polymorphic field *)

(* variants (sum types) *)
type shape =
  | Circle of float
  | Rect of float * float
  | Rect' of (float * float)                     (* one tuple argument, not two *)
  | Named of { name : string; sides : int }      (* inline record *)
  | Empty

(* GADTs *)
type _ expr =
  | Int : int -> int expr
  | Pair : 'a expr * 'b expr -> ('a * 'b) expr
  | Exists : 'a show * 'a -> any_shown            (* existential *)

(* extensible variants *)
type event = ..
type event += Click of int | Key of char
exception Not_ready of string                    (* exn is the built-in extensible variant *)
exception Alias = Not_found                      (* rebind *)

(* mutually recursive *)
type tree = Leaf | Node of forest
and forest = tree list

(* representation attributes *)
type t = { x : int } [@@unboxed]                 (* single-field record without a box *)
type small = A | B | C [@@immediate]             (* assert an immediate (non-pointer) type *)

(* deriving (ppx, not core syntax) *)
type t = { a : int } [@@deriving sexp, compare, equal]
```

Objects and classes (structural, row-polymorphic; rare in Jane Street code):

```ocaml
let point = object
  val mutable x = 0                              (* instance variable *)
  method get = x
  method move d = x <- x + d
  method private helper = ()
end
point#move 3; point#get                          (* method call with # *)

class counter ?(start = 0) () = object (self)
  inherit base as super                          (* inheritance, super *)
  val mutable n = start
  method incr = n <- n + 1; self
  method! describe = "counter " ^ super#describe (* ! = explicit override *)
  method poly : 'a. 'a -> 'a = fun x -> x       (* polymorphic method *)
  initializer print_endline "made"
end
class virtual shape = object method virtual area : float end
class type printable = object method print : unit end
let c = new counter ~start:2 ()
let copy = {< n = 0 >}                           (* functional object copy (inside a method) *)
```

There are no type classes, traits or interfaces for values: modules and module types fill that role ([§13](#13-modules-and-visibility)).

### 7. Patterns

```ocaml
match v with
| 0 | 1 -> "small"                    (* literal and or-pattern *)
| 'a' .. 'z' -> "lower"               (* char range *)
| x when x > 100 -> "big"             (* variable + guard *)
| _ -> "other"                        (* wildcard *)

| Some (Circle r) -> ...              (* nested constructor *)
| Rect (w, h) | Rect' (w, h) -> ...   (* or-pattern binding the same variables *)
| Named { name; sides = 3 } -> ...    (* inline record *)
| Named { name; _ } -> ...            (* _ : ignore remaining fields *)
| (a, _, c) -> ...                    (* tuple *)
| (~x, ~y:y0) -> ...                  (* labelled tuple (5.4) *)
| (~x, ..) -> ...                     (* partial labelled tuple (type must be known) *)
| [] -> ... | [ x ] -> ... | x :: rest -> ...   (* list *)
| [| a; b |] -> ...                   (* array of exactly two *)
| { contents = 0 } -> ...             (* record *)
| (Some _ as opt) -> ...              (* as-pattern *)
| `Get | `Head -> ...                 (* polymorphic variant tags *)
| #read_only as m -> ...              (* any tag of variant type read_only *)
| (x : int) -> ...                    (* type constraint *)
| lazy v -> ...                       (* force a lazy value *)
| exception Not_found -> ...          (* exception case inside match *)
| effect (Get), k -> ...              (* effect case (5.3+), see §11 *)
| (module M : S) -> ...               (* unpack a first-class module *)
| M.(A | B) -> ...                    (* local open in a pattern *)
| ".." | "" -> ...                    (* string literals *)
```

Matches are checked for exhaustiveness and redundancy (warnings 8 and 11). There are no view patterns, no regex patterns, and no runtime type-test patterns except `#variant` and `exception`/`effect` cases.

### 8. Expressions and control flow

```ocaml
if c then a else b                         (* an expression; both arms same type *)
if c then print_endline "x"                (* no else: then-arm must be unit *)

match e with p1 -> e1 | p2 -> e2           (* see §7 *)
function p1 -> e1 | p2 -> e2               (* fun x -> match x with ... *)

for i = 0 to n - 1 do body done            (* inclusive bounds *)
for i = n downto 1 do body done
while not (finished ()) do step () done

e1; e2; e3                                 (* sequence; e1, e2 should be unit *)
begin e1; e2 end                           (* same as ( e1; e2 ) *)
(e1; e2)

let x = e1 in e2                           (* scoped binding *)
M.(e)  M.[ e ]  M.[| e |]  M.{ r with f = 1 }   (* local open in an expression *)

assert (n >= 0)                            (* raises Assert_failure; assert false: unreachable *)
lazy e                                     (* suspend; Lazy.force *)
ignore (f x)

(* field, array, string access and update *)
r.name          r.size <- 4                (* record field / mutable update *)
a.(i)           a.(i) <- v                 (* array *)
s.[i]                                      (* string char *)
b.{i}           b.{i, j} <- v              (* Bigarray *)
r := v          !r                         (* ref *)
obj#meth arg                               (* method call *)

(* user-defined indexing operators *)
let ( .%{} ) tbl k = Hashtbl.find tbl k
let ( .%{}<- ) tbl k v = Hashtbl.replace tbl k v
tbl.%{"a"} <- 1; tbl.%{"a"}
```

There is no `return`, `break` or `continue`: early exit is an exception (`raise_notrace Exit`) or a recursive function. There is no ternary beyond `if`, and no comprehension syntax upstream (OxCaml adds one, [Part II §8](#ii8-expressions-and-control-flow)). Monadic code uses binding operators (`let*`) or ppx (`let%bind`, `let%map` in Jane Street code).

### 9. Operators

Precedence, highest first **(real, manual §7.1)**. `*…` means any operator starting with `*`.

| Construction or operator | Associativity |
| --- | --- |
| `!…` `~…` `?…` (prefix) | – |
| `.` `.(` `.[` `.{` | – |
| `#…` | left |
| function application, constructor application, tag application, `assert`, `lazy` | left |
| `-` `-.` (prefix) | – |
| `**…` `lsl` `lsr` `asr` | right |
| `*…` `/…` `%…` `mod` `land` `lor` `lxor` | left |
| `+…` `-…` | left |
| `::` | right |
| `@…` `^…` | right |
| `=…` `<…` `>…` `\|…` `&…` `$…` `!=` | left |
| `&` `&&` | right |
| `or` `\|\|` | right |
| `,` | – |
| `<-` `:=` | right |
| `if` | – |
| `;` | right |
| `let` `match` `fun` `function` `try` | – |

```ocaml
1 + 2 * 3          (* int arithmetic: + - * / mod; unary - ; abs etc. in Stdlib *)
1.0 +. 2.0 *. 3.0  (* float arithmetic has dotted operators: +. -. *. /. ** *)
x land 0xFF  x lor y  x lxor y  lnot x  x lsl 2  x lsr 2  x asr 2
a = b   a <> b     (* structural equality *)
a == b  a != b     (* physical equality *)
a < b  a <= b  a > b  a >= b  compare a b   (* polymorphic comparison *)
not c   c && d   c || d                     (* `&` and `or` are deprecated spellings *)
"a" ^ "b"          (* string concat *)
[1] @ [2]          (* list append *)
x :: xs            (* cons *)
!r   r := v        (* ref deref / assign *)
f @@ x   x |> f    (* application *)
```

User-defined operators take the precedence and associativity of their first character(s) per the table: `let ( <+> ) a b = …` behaves like `<`. Operator grammar **(real, manual)**: `infix-symbol ::= (core-operator-char | % | <) {operator-char} | # {operator-char}+`; `prefix-symbol ::= ! {operator-char} | (? | ~) {operator-char}+`.

### 10. Errors

```ocaml
exception Bad_input of string
raise (Bad_input "x")                        (* with backtrace if recorded *)
raise_notrace Exit                           (* cheap control flow *)
failwith "message"                           (* raises Failure "message" *)
invalid_arg "index"                          (* raises Invalid_argument *)

try risky () with
| Bad_input s -> recover s
| Not_found | Exit -> default
| e -> log e; raise e                        (* re-raise *)

match risky () with                          (* value and exception cases together *)
| v -> use v
| exception Not_found -> default

Fun.protect ~finally:(fun () -> close_in ic) (fun () -> input_line ic)   (* finally *)
assert (x > 0)                               (* Assert_failure *)

(* typed errors as values *)
let parse s : (int, string) result = match int_of_string_opt s with
  | Some n -> Ok n | None -> Error ("not a number: " ^ s)
let ( let* ) = Result.bind
let both a b = let* x = parse a in let* y = parse b in Ok (x + y)
```

There is no `?` operator, no checked exceptions and no `finally` keyword. Exceptions do not appear in function types.

### 11. Effects, async and concurrency

Effect handlers (OCaml 5.0; `effect` pattern syntax since 5.3). **(real, OCaml 5.5 manual)**

```ocaml
open Effect
open Effect.Deep

type _ Effect.t += Xchg : int -> int t          (* declare: extend the open type Effect.t *)
let comp1 () = perform (Xchg 0) + perform (Xchg 1)

try comp1 () with                                (* deep handler *)
| effect (Xchg n), k -> continue k (n + 1)       (* k : one-shot continuation *)

match f () with                                  (* value, exception and effect cases *)
| () -> dequeue ()
| exception e -> print_endline (Printexc.to_string e); dequeue ()
| effect Yield, k -> enqueue k (); dequeue ()
| effect (Fork f), k -> enqueue k (); spawn f

discontinue k Exit                               (* resume by raising at the perform site *)
```

Shallow handlers have no syntax: `Effect.Shallow.fiber f`, `continue_with k v handler`. Before 5.3 the same was written with `match_with f () { retc; exnc; effc }` records, still available.

Parallelism and concurrency are libraries, not syntax:

```ocaml
let d = Domain.spawn (fun () -> work ()) in Domain.join d   (* domains: OS-thread parallelism *)
let c = Atomic.make 0 in Atomic.incr c                       (* atomics *)
Mutex.protect m (fun () -> ...)                              (* Mutex, Condition, Semaphore *)
type t = { mutable readers : int [@atomic] }                 (* atomic record field (5.4) *)
Atomic.Loc.fetch_and_add [%atomic.loc data.readers] 1        (* (real, 5.4 notes) *)
Thread.create f ()                                           (* systhreads *)
(* Lwt / Async: monadic, let*/let%bind;  Eio: direct style on effects, Switch.run *)
```

There is no `async`/`await`, no `spawn` keyword, no channel or actor syntax and no cancellation syntax.

### 12. Ownership and memory syntax

None upstream: memory is managed by the GC, there are no references-to-locals, lifetimes, borrows or `unsafe` blocks. Related forms: `ref`/`mutable` (shared mutation), `[@@unboxed]`, `[@@immediate]`, `[@unboxed]`/`[@untagged]` on externals, `Obj.magic` (unchecked cast). OxCaml's modes are the ownership syntax ([Part II §12](#ii12-ownership-and-memory-syntax)).

### 13. Modules and visibility

Every file `foo.ml` is a module `Foo`; `foo.mli` is its interface, and anything not in the `.mli` is private.

```ocaml
module Stack = struct                       (* structure *)
  type 'a t = 'a list
  let empty = []
  let push x s = x :: s
end

module type STACK = sig                     (* signature (module type) *)
  type 'a t                                 (* abstract: representation hidden *)
  val empty : 'a t
  val push : 'a -> 'a t -> 'a t
  exception Empty
  module Inner : sig end
  module type S = sig end
  include Comparable.S with type t := int   (* include + destructive substitution *)
end

module S : STACK = Stack                    (* seal with a signature *)
module S2 = (Stack : STACK)

module Make (Ord : Map.OrderedType) : S with type key = Ord.t = struct ... end  (* functor *)
module Make = functor (Ord : Map.OrderedType) -> struct ... end
module Gen () = struct let id = ref 0 end   (* generative functor *)
module M = Make (String)                    (* application *)
module rec A : sig ... end = struct ... end and B : sig ... end = struct ... end

(* signature constraints *)
S with type t = int        S with type t := int        (* add equation / substitute away *)
S with module M = N        S with module M := N
S with module type T = U   S with module type T := U
module type of List                         (* the signature of a module *)

(* first-class modules *)
let m = (module Stack : STACK)
let module St = (val m : STACK) in ...
let push (type a) (module St : STACK) (x : a) s = St.push x s

(* opening and including *)
open List                                   (* bring names into scope *)
open! List                                  (* silence shadowing warnings *)
include Stack                               (* copy items into this module *)
List.(map succ xs)                          (* local open *)
module L = List                             (* alias *)
```

There are no visibility keywords: hiding is done by signatures. Packages and namespaces come from the build system (dune libraries, wrapped as `Library.Module`).

### 14. Metaprogramming syntax

The compiler has no macros; ppx rewriters (programs run by the build) transform the syntax tree at these hooks:

```ocaml
expr [@attr payload]                 (* attribute on an expression, pattern, type *)
let x = 1 [@@attr]                   (* attribute on a structure/signature item *)
[@@@warning "-32"]                   (* floating attribute: applies to following items *)
[%ext payload]                       (* extension node in an expression/type/pattern *)
[%%ext payload]                      (* extension node as a structure item *)
let%bind x = e in ...                (* sugar for [%bind let x = e in ...] *)
match%optional e with ...            (* any keyword can carry %ext *)
{%sql|SELECT 1|}                     (* quoted extension: [%sql {|SELECT 1|}] *)
{%%ext id|...|id}
[%expr 1 + 2]   [%e e]               (* ppxlib metaquot *)

(* built-in attributes *)
[@inline] [@inline never] [@unrolled 2] [@tailcall] [@specialise]
[@@deprecated "use g"] [@@alert unsafe "..."] [@@ocaml.warning "-8"]
[@@unboxed] [@@immediate] [@@noalloc] [@unboxed] [@untagged]
[@@deriving sexp, compare]           (* ppx_deriving / ppx_sexp_conv, etc. *)
let%expect_test "name" = ...; [%expect {| output |}]       (* ppx_expect *)
let%test _ = 1 + 1 = 2                                      (* ppx_inline_test *)
```

There is no compile-time evaluation, quotation or reflection upstream; BER MetaOCaml (a separate fork) adds `.< e >.` / `.~e`. OxCaml adds quotations ([Part II §14](#ii14-metaprogramming-syntax)).

### 15. Specification and proof syntax

None in the language. `assert` is a run-time check; Gospel specifications live in special comments read by external tools **(sketch, Gospel style)**:

```ocaml
val push : 'a -> 'a t -> unit
(*@ push x s
    modifies s
    ensures s.view = x :: old s.view *)
```

Tests are attributes or extension points (`let%test`, `let%expect_test`). See [verification](verification.md).

### 16. Foreign interface

```ocaml
external sin : float -> float = "caml_sin_float" "sin" [@@unboxed] [@@noalloc]
  (* bytecode stub name, native stub name; unboxed args/results; no GC interaction *)
external length : string -> int = "%string_length"     (* "%..." = compiler primitive *)
external f : (int [@untagged]) -> (float [@unboxed]) = "f_byte" "f_nat"
external id : 'a -> 'a = "%identity"
```

C stubs use `CAMLparam`/`CAMLreturn` and `value`. JavaScript bindings (js_of_ocaml) use `Js.Unsafe`, the `ppx_js` `##` method syntax (`obj##meth`), and `external` with `[@@js]` in gen_js_api; Melange uses `[@mel.*]` attributes (library syntax, not core).

### 17. Language-specific forms

```ocaml
(* polymorphic variants and row types, the closest thing to TypeScript literal unions *)
let parse = function "GET" -> `Get | "POST" -> `Post | s -> `Other s
(* val parse : string -> [> `Get | `Other of string | `Post ] *)

(* format strings are statically typed *)
let fmt : (int -> string -> unit, unit, string) format = "%d: %s"
Format.printf "@[<v 2>%a@]@." pp_list xs

(* toplevel (utop) directives *)
#use "file.ml";;  #require "core";;  #show List;;  #trace f;;
```

### 18. A complete file

**(sketch)** A small key-value store module: signature, functor, variants, labelled and optional arguments, exceptions, `Result`, binding operators, an effect handler, and an expect test.

```ocaml
(* kv.ml *)
open! Core

module type BACKEND = sig
  type t
  val get : t -> string -> string option
  val set : t -> string -> string -> unit
end

type error =
  | Missing of string
  | Invalid of { key : string; reason : string }
[@@deriving sexp_of]

type _ Effect.t += Audit : string -> unit Effect.t

module Make (B : BACKEND) = struct
  type t = { backend : B.t; mutable writes : int }

  let create backend = { backend; writes = 0 }

  let find t key = match B.get t.backend key with
    | Some v -> Ok v
    | None -> Error (Missing key)

  let set ?(audit = true) t ~key ~data =
    if String.is_empty key then Error (Invalid { key; reason = "empty" })
    else begin
      if audit then Effect.perform (Audit key);
      B.set t.backend key data;
      t.writes <- t.writes + 1;
      Ok ()
    end

  let ( let* ) = Result.bind

  let copy t ~src ~dst =
    let* v = find t src in
    set t ~key:dst ~data:v
end

module Mem = Make (struct
  type t = (string, string) Hashtbl.t
  let get = Hashtbl.find
  let set t k v = Hashtbl.set t ~key:k ~data:v
end)

let with_audit_log f =
  let log = ref [] in
  let result =
    try f () with
    | effect (Audit key), k -> log := key :: !log; Effect.Deep.continue k ()
  in
  result, List.rev !log

let%expect_test "copy" =
  let store = Mem.create (Hashtbl.create (module String)) in
  let r, log =
    with_audit_log (fun () ->
      let open Result.Let_syntax in
      let%bind () = Mem.set store ~key:"a" ~data:"1" in
      Mem.copy store ~src:"a" ~dst:"b")
  in
  print_s [%sexp (r : (unit, error) Result.t), (log : string list)];
  [%expect {| ((Ok ()) (a b)) |}]
```

### 19. Syntax that changed recently or is unstable

| Change | Version |
| --- | --- |
| `match … with effect P, k ->` and `try … with effect` | 5.3 (previously only the `Effect.Deep.match_with` record API) |
| `effect` became a keyword (use `\#effect` as an identifier) | 5.3 |
| Raw identifiers `\#kw` | 5.x |
| Labelled tuples `~x:1, ~y:2`, `x:int * y:int` | 5.4 |
| `[| … |]` disambiguated to `array`, `iarray` or `floatarray` by type | 5.4 |
| `[@atomic]` record fields, `[%atomic.loc …]` | 5.4 |
| `+-` / `-+` bivariance annotations | 5.4 |
| Module-dependent functions `(module M : S) -> M.t`; polymorphic parameters; `let type`, `let type t += …` and other local structure items; `type t = external "name"` | 5.5 |
| Removed: `let rec (_ as x) = …`, `let rec (module M : S) = e1 in e2` | 5.5 |
| Changed: `let module%foo[@bar] …` attaches the extension to the item, not the `let` | 5.5 |

## Part II: OxCaml extensions

Everything in Part I is valid OxCaml up to OCaml 5.4 (OCaml 5.5's module-dependent functions, `let type` and external types are not in the OxCaml parser at `87bed6c`; polymorphic parameters are, as an OxCaml Stable extension). The sections below follow the same numbering.

### II.1. Lexical structure

New keywords, in the lexer's keyword table at `87bed6c` (all end in `_` so ordinary OCaml code keeps working):

```
addr_       addr_imm_   borrow_     deref_      exclave_    implies_
kind_       kind_of_    law_        layout_     overwrite_  poly_
repr_       stack_
```

Mode and modality names (`local`, `unique`, `portable`, …) are **not** keywords: "Modes are in a dedicated namespace separated from variable names or type names, which means you can continue to use `local` or `unique` as variable or type names." The older keyword spellings `local_`, `global_`, `unique_`, `once_` (as in `let local_ x = …`, `fun (local_ x) ->`, `{ global_ f : t }`) are gone from the lexer on `main` (they still appear in older code and editor modes; when they were removed is unverified).

New tokens:

```
@   @@          (* mode / modality annotations *)
#(  #{          (* unboxed tuple / record *)
.#              (* unboxed record field projection *)
#true  #false   (* unboxed bool literals *)
[:  :]          (* immutable array *)
<[  ]>  $       (* quotation, splice (with #syntax quotations on) *)
```

`#syntax quotations on` is a directive that switches the lexer into quotation mode for the rest of the file (`-extension runtime_metaprogramming` must also be enabled).

### II.2. Literals

```ocaml
(* unboxed numbers: a leading # *)
#3.14  -#0.5  #1e9        (* float#   (layout float64) *)
#123l  -#456L  #789n      (* int32_u, int64_u, nativeint_u *)

(* small numbers [OxCaml · Stable, parts Beta] *)
1.0s   #1.0s              (* float32, float32_u *)
42s    #42s               (* int8, int8# *)
42S    #42S               (* int16, int16# *)
#'a'   #'\xff'            (* char# (untagged char) *)

(* unboxed unit and bool *)
#()                       (* unit# : layout void, no runtime representation *)
#true  #false             (* bool# *)

(* immutable arrays [Stable; upstream 5.4 as Iarray, but [: :] is OxCaml syntax] *)
[: "zero"; "one"; "two" :]

(* unboxed tuples and records [Stable] *)
#(1, #2.0, ~lbl:"x")
#{ f = #1.0; s = "a" }

(* type-directed disambiguation of scalar literals [Stable, on by default] *)
let four = Int32.add 2 2                  (* 2 is read as int32 *)
let my_array = [| #10L; 20; 30 |]         (* 20, 30 read as int64_u *)
let two_two_two : uint8_u = 222           (* unsigned unboxed: uint8_u … uint64_u, unativeint_u *)
let _ : uint8_u = 'a'                     (* char literal as uint8_u *)
let f = Float32_u.add 2. 2.               (* float literal as float32_u *)
```

There is no literal syntax for SIMD vectors ("use the `Ocaml_simd_sse` library").

### II.3. Bindings

```ocaml
(* let mutable [OxCaml · Stable]: a mutable local variable, no ref cell *)
let triangle n =
  let mutable total = 0 in
  for i = 1 to n do total <- total + i done;
  total
(* restrictions: not recursive, not at structure level, single variable pattern,
   no `and`, cannot be captured by a closure *)

(* modes on bindings: `pat @ modes` / `pat : ty @ modes` *)
let a : int @ portable = 42 in
let (a, b) : int * int @ once portable = (42, 42) in
let x @ unique = "hello" in
let (f @ local) x = x                              (* the function itself is local *)

(* forced stack allocation *)
let r = stack_ (ref 42) in ...
let p = stack_ (x, y) in ...
```

### II.4. Functions

```ocaml
(* modes on parameters: wherever `x : ty` is allowed, `x @ modes` / `x : ty @ modes` *)
let foo (x @ local) = ..
let foo ((a, b) : int * int @ local) = ..
let foo ~(x : int @ local) = ..
let foo ~x:((a, b) : int * int @ local) = ..
let foo ?(x : int @ local = default) = ..
let foo ?x:((a, b) : int * int @ local = default) = ..
(* not allowed: modes on a sub-pattern, e.g. let foo ((x @ local), y) = .. *)

(* modes on the result / body *)
let foo x y @ local = ..
let foo x y : ty @ local = ..
fun x y @ local -> ..                     (* `fun x y : ty @ modes ->` is not supported *)

(* return a stack value into the caller's region *)
let make () = exclave_ ref 0
let rec maybe_length p l = match l with
  | [] -> Some 0
  | x :: xs -> if p x then None else
      (match maybe_length p xs with None -> None | Some c -> exclave_ Some (c + 1))

(* keep the region open across a call in tail position *)
List.iter xs ~f:(fun x -> acc := !acc + x) [@nontail]

(* polymorphic parameters [OxCaml · Stable; upstream 5.5] *)
let create (f : 'a. 'a field -> 'a) = ..

(* layout-polymorphic functions [OxCaml · Alpha, layout_poly_alpha] *)
let poly_ id x = x                         (* compiled by static evaluation ("slambda") *)
```

### II.5. Types

Modes in arrow types **(real, modes syntax page)**:

```ocaml
a * b @ modes -> b @ modes
foo:a * b @ modes -> b @ modes
?foo:a * b @ modes -> b @ modes
a -> b -> c @ modes          (* modes annotates c *)
a -> (b -> c) @ modes        (* modes annotates b -> c *)
val price : t @ contended -> float @@ portable   (* @@ on a val: the value's modality *)
```

Mode grammar **(real)**:

```
mode ::= locality | uniqueness | linearity | portability | contention
       | yield | statefulness | visibility
locality     ::= global | local
uniqueness   ::= unique | aliased
linearity    ::= many | once
portability  ::= portable | corruptible | shareable | nonportable
contention   ::= uncontended | shared | corrupted | contended
yield        ::= unyielding | yielding
fork         ::= forkable | unforkable
statefulness ::= stateless | writing | reading | stateful
visibility   ::= read_write | read | write | immutable
modes ::= mode | mode modes
```

Legacy (default) modes on unannotated arrows: `global aliased many nonportable uncontended forkable unyielding stateful read_write`. Implications (`local` ⇒ `yielding unforkable`, `immutable` ⇒ `contended`, `stateless` ⇒ `portable`, …) are listed in [modes](modes.md#implications). A `static`/`dynamic` staticity axis exists at Alpha, undocumented.

Kind annotations **(real, kinds syntax page)**:

```ocaml
type ('a : <kind1>) t : <kind2>
let foo (x : ('a : value mod portable)) (y : (_ : bits32 & float64)) = ...
let foo (type (a : value mod portable) (b : bits32 & float64)) (x : a) (y : b) = ...
let bar (type a : value mod portable) (x : a) = ...
val id_float64 : ('a : float64) -> 'a
val id_any : ('a : any). 'a -> 'a
val length_float64 : (_ : float64) array -> int
val ensure_t_is_immediate : t as (_ : immediate) -> unit
type 'a list : immutable_data with 'a
type ('a : any) array : mutable_data with 'a
type (!+'a : float64) t
type (_ : value, _ : float64) t
let f : ('a : float64). 'a -> 'a = ...
let f : type (a : float64). a -> a = ...
```

Kind grammar, informally: `layout [scannable axes] [mod bounds] [with types [@@ modalities]]`. Examples:

```ocaml
value   any   void   float64   float32   bits8   bits16   bits32   bits64   word   vec128   vec256
value_or_null   value mod contended portable   float64 mod everything
bits32 & float64                                  (* unboxed product layout *)
value mod contended portable with 'a with 'b
immutable_data with 'a t with int t with 'a @@ portable with t2
kind_of_ int                                      (* the kind of a type *)
```

Abbreviations: `immediate`, `immediate_or_null`, `immediate64`, `immediate64_or_null`, `immutable_data`, `sync_data`, `mutable_data` (and `_or_null` versions), `value_maybe_separable`, `value_maybe_null`; bounds abbreviation `everything`. Scannable axes: nullability (`non_null`, `maybe_null`), separability (`non_pointer < non_pointer64 < non_float < separable < maybe_separable`).

New types:

```ocaml
float#  float32_u  int32_u (or int32#)  int64_u  nativeint_u  int8#  int16#  char#  (* unboxed scalars *)
uint8_u  uint16_u  uint32_u  uint64_u  unativeint_u                                (* unsigned unboxed *)
float32  int8  int16                                     (* boxed/tagged small numbers *)
unit#  bool#
int8x16#  int16x8#  int32x4#  int64x2#  float32x4#  float64x2#        (* vec128 SIMD *)
int8x32#  …  float64x4#                                              (* vec256 (AVX2) *)
(* 512-bit types: Beta *)
#(int * float# * lbl:string)                             (* unboxed tuple type *)
t#                                                        (* implicit unboxed version of record t *)
'a or_null                                                (* Null | This of 'a, no allocation *)
'a iarray
('a, 'b) idx_imm   ('a, 'b) idx_mut   ('a, 'b) idx_atomic (* block indices, layout bits64 *)
<[int -> int]> expr                                       (* quoted code (Beta) *)
```

Alpha layout-polymorphism type forms (grammar only; undocumented): `(repr_ 'a). t` and `layout_ l. t` bind representation and layout variables (`parser.mly`, `Ptyp_repr` / `Ptyp_newlayout`).

### II.6. Data type declarations

```ocaml
(* kind annotation on a declaration: a check, or the exact kind for an abstract type *)
type t : value mod portable = A | B of string
type t4 : float64
type float_and_int : immutable_data = float * int

(* unboxed records [Stable]; fields projected with .# *)
type t = #{ f : float# ; s : string }
let get_s t = t.#s

(* implicit unboxed record t# from a boxed record t *)
type t = { i : int ; s : string }
let box : t# -> t = fun #{ i ; s } -> { i ; s }

(* mixed blocks: boxed records/constructors with unboxed fields [Stable] *)
type m = { w : float#; x : string; y : int64_u; z : int }
type v = K of int64_u | J of { x : nativeint_u } | P of #(int * float#)

(* modalities on fields: `@@ modalities` *)
type r = { x : string @@ portable }
type r = { x : string @ local -> string @ local @@ portable }
type 'a glob = { g : 'a @@ global }
type t = { mutable x : string option @@ local }  (* overrides the implicit @@ global many *)
type v =
  | K1 of string @@ portable
  | K2 of string @@ portable * int array
  | K4 of (int -> int) @@ portable        (* parentheses around function types required *)
  | K5 : string @@ portable -> v
  | K7 of { x : string @@ portable; y : string @@ contended }

(* atomic fields: OCaml 5.4, also OxCaml *)
type counter = { mutable n : int [@atomic] }

(* kind declarations [Stable per ox9 notes] *)
module type Example = sig
  kind_ k1                                 (* abstract kind *)
  kind_ k2 = value mod portable            (* kind abbreviation *)
  type t1 : k1
end
module Float_example : Example with kind_ k1 = float64 = struct
  kind_ k1 = float64
  kind_ k2 = value mod portable
  type t1 = float#
end
```

Restrictions: unboxed numbers cannot appear in polymorphic variants, exceptions, extensible variants or classes; unboxed record fields cannot be mutable; `deriving` on types with unboxed fields gives "inscrutable type errors".

### II.7. Patterns

```ocaml
let flip #(x, y, ~lbl:z) = #(~lbl:z, y, x)   (* unboxed tuple pattern *)
let inc #{ f ; s } = #{ f = Float_u.add f #1.0 ; s }   (* unboxed record pattern *)
match b with #true -> 1 | #false -> 0         (* bool# *)
match () with #() -> ...                      (* unit# *)
match c with #'a' -> f () | #'a'..#'z' -> g ()   (* char# literals and ranges *)
match x with 'a'..'z' | 'A'..'Z' -> true | _ -> false   (* x : uint8_u, type-directed *)
match o with Null -> 0 | This v -> v          (* or_null *)
let ~y, .. = lt                               (* partial labelled tuple (upstream 5.4) *)
```

Float32 values cannot be pattern-matched. The quotation tests also show `addr_ x`, `addr_imm_ x` and `deref_ x` patterns (`fun (addr_ x) -> x : $('a) addr -> $('a)`); they are undocumented (**unverified** semantics).

### II.8. Expressions and control flow

Comprehensions **[OxCaml · Beta]** **(real, comprehensions intro)**:

```ocaml
[ a, b, c for a = 1 to 10 for b = a to 10 for c = b to 10 when a * a + b * b = c * c ]
[| sprintf "a %s %s" adjective noun
   for noun in [| "light"; "pepper" |]
   and adjective in [| "red"; "yellow"; "green" |] |]
[ 1. /. Float.of_int x for x = 5 downto 0 when x <> 0 ]
[| word for sentence in sentences for word in sentence |]
[: x, y for x = 1 to 3 and y in [: "some"; "thing" :] :]   (* iarray comprehension *)
```

General form: `[ BODY for PAT in SEQ and … and VAR = LOW to HIGH and … when COND … for … ]`. `for … for` nests (later iterators see earlier bindings); `for … and …` iterates in parallel-cartesian style with no dependency; list comprehensions iterate lists and array comprehensions arrays (no mixing).

Uniqueness forms:

```ocaml
(* borrow_: temporary aliased, local use of a unique value [main; not behind a flag] *)
let foo () =
  let x @ unique = "hello" in
  local_aliased_use (borrow_ x);       (* positions: let RHS, function argument, match scrutinee *)
  unique_use x

(* overwrite_: reuse a unique block in place [Alpha; type-checks, not compiled] *)
let rec map f xs =
  match xs with
  | hd :: tl as xs -> overwrite_ xs with f hd :: map f tl
  | [] -> []
let l @ many = lazy (overwrite_ r with { x = 42 })
```

Block indices **[Stable]** **(real, block indices page)**:

```ocaml
let mk_idx () : (line, int) idx_imm = (.q.#y)       (* field access, then unboxed field access *)
let deeper = (.idx_imm(idx).#y)                     (* deepen an existing index *)
Idx_imm.get line i      Idx_mut.set pts i v          (* use through Stdlib_stable *)
```

`_` also parses as an expression hole (`Pexp_hole`, apparently for `overwrite_` records); **unverified**.

### II.9. Operators

No new infix operators. New precedence facts:

```ocaml
a -> b -> c @ m           (* @ in types binds to the nearest arrow result *)
(e : @ local)             (* mode-only constraint; `(e @ local)` is not allowed: @ is list append *)
t.#field                  (* .# projection, same level as . *)
iarr.:(0)                 (* Iarray.O indexing operator: user-defined .:() *)
```

### II.10. Errors

No new syntax. Exceptions must be raised as `global` values (they cannot be stack-allocated), and arguments raised from a `portable` function must be portable.

### II.11. Effects, async and concurrency

```ocaml
(* the safe effect API: a zero-size, local handler token (stdlib, 5.4.0+ox9) *)
type _ Effect.t += Ask : int Effect.t
let body (h : Effect.Handler.t @ local) () = Effect.Safe.perform h Ask + 1
let answer =
  Effect.Deep.Safe.try_with body ()
    { effc = fun (type a) (e : a Effect.t) ->
        match e with
        | Ask -> Some (fun (k : (a, _) Effect.Deep.continuation) -> Effect.Deep.continue k 41)
        | _ -> None }
(* Effect.perform is marked [@@alert unsafe_effects]; the yielding mode axis tracks it *)

(* preemptible fibers [experimental]: a fourth handler field *)
Effect.Deep.Preemptible.match_with f x { retc; exnc; effc; tickc }

(* fiber-local dynamic variables *)
let depth : int Dynamic.t = Dynamic.make ()
Dynamic.with_temporarily depth 1 ~f:current

(* fork/join parallelism (library `parallel`) *)
let #(a, b) = Parallel.fork_join2 par (fun par -> left par) (fun par -> right par)

(* capsules (library `portable` / `basement`): data branded 'k, reached via
   'k Key.t @ unique, 'k Password.t @ local, 'k Access.t, or 'k Mutex.t *)
```

All of this is library API typed with modes; there is no new keyword. See [effects](effects.md) and [memory §11](memory.md#11-concurrency).

### II.12. Ownership and memory syntax

The full set of OxCaml memory syntax, in one place:

```ocaml
(* modes: on parameters, lets, results, arrow types, expressions *)
let f (x @ local unique) = ..        val g : t @ contended -> u @ portable
(e : t @ local)                      (e : @ once)

(* modalities: on record/constructor fields, vals, externals, signatures *)
type r = { f : t @@ global }         val v : t @@ portable
external id : 'a -> 'a @@ portable = "%identity"
sig @@ portable val foo : string val bar : string -> string @@ nonportable end
include S @@ portable

(* allocation and regions *)
stack_ e                             (* allocate e's outermost block on the local stack, or fail *)
exclave_ e                           (* end the region; e runs in (and allocates into) the caller's *)
f x [@nontail]                       (* do not treat as a tail call: region stays open *)
external ref : 'a -> ('a ref [@local_opt]) = "%makemutable"   (* unchecked mode polymorphism *)
external id : ('a [@local_opt]) -> ('a [@local_opt]) = "%identity"

(* uniqueness *)
borrow_ x                            (* temporary aliased local use *)
overwrite_ e with { f = v }          (* Alpha, not compiled *)
```

Mode polymorphism has no surface syntax (inference-only, `mode_polymorphism_alpha`); printing it needs `-extension mode_polymorphism_printing`. Templates ([§II.14](#ii14-metaprogramming-syntax)) are the working substitute.

### II.13. Modules and visibility

```ocaml
(* include functor [Stable] *)
module M = struct
  type t = ... [@@deriving compare, sexp]
  include functor Comparable.Make
end
module type S = sig
  type t [@@deriving compare, sexp]
  include functor module type of Comparable.Make
end

(* module strengthening [Stable]: "S strengthened with M" *)
module type S = sig type t end
module N : (S with M) = M                (* S with M = sig type t = M.t end *)

(* modalities on whole signatures; mode constraints on modules are "being worked on" *)
module type P = sig @@ portable  val f : int -> int  end
(* an .mli file may start with  @@ portable *)

(* kinds in signatures *)
S with kind_ k = float64      S with kind_ k := float64

(* instances / parameterised libraries [Stable] (-extension instances): build-level, not studied *)
```

### II.14. Metaprogramming syntax

Runtime metaprogramming **[OxCaml · Beta]** **(real, Jane Street blog and `testsuite/tests/quotation`)**:

```ocaml
#syntax quotations on

<[ 2 + 3 ]>                            (* : <[int]> expr *)
<[ fun x -> $(power_expr 5 <[x]>) ]>    (* $(e) splices an expr into a quote *)
<[ $xq * 2 ]>                           (* $ident splices a variable *)
let _ : <[$unit]> = ()                  (* quoted types; <[$A]> = A *)
let compiled : int -> int list = Eval.eval <[ fun x -> [ x ; x + 1 ] ]>   (* compile and run *)
```

Templates via `ppx_template` (a Jane Street library, OxCaml ecosystem) **(real, templates intro)**:

```ocaml
let%template[@mode m = (global, local)] id : 'a. 'a @ m -> 'a @ m = fun x -> x
(* generates id and id__local *)
let%template id : 'a. 'a @ m -> 'a @ m = fun x -> x [@@mode m = (global, local)]
[%%template let[@mode m = (global, local)] id ... ]      (* group items; [%%template: ...] in sigs *)
let%template[@kind k = (value, value & value)] id : ('a : k). 'a -> 'a = fun x -> x
module%template.portable F (_ : I) : O = ...
let f x = (id [@mode local]) x                             (* instantiate *)
let%template[@mode m = (global, local)] f x = (id [@mode m]) x [@exclave_if_local m]
(* also [@modality p = (nonportable, portable)], [@alloc a = (heap, stack)], [@exclave_if_stack a] *)
```

Compiler attributes added by OxCaml:

```ocaml
let[@zero_alloc] f x = ...             (* check: no heap allocation on normal returns *)
let[@zero_alloc strict] f x = ...      (* none on any path *)
let[@zero_alloc opt] f x = ...         (* only checked with -zero-alloc-check all *)
let[@zero_alloc assume] f x = ...      (* trusted *)
let[@cold][@zero_alloc assume error] handle_exn e = ...
let[@zero_alloc assume_unless_opt] f x = ...
(log_error [@zero_alloc assume]) "over" n                  (* on an application *)
val[@zero_alloc] f : int -> int        val[@zero_alloc arity 1] f : t
[@@@zero_alloc all]   [@zero_alloc ignore]                 (* file default / opt out *)
[@@@zero_alloc check]  [@@@zero_alloc check_none]  [@@@zero_alloc check_all]  [@@@zero_alloc check_opt]

external[@layout_poly] opaque_identity : ('a : any). 'a -> 'a = "%opaque"   (* per-use layout *)
(x : ((_ : value)[@error_message "only works with values"]))             (* custom error text *)
[%probe "my_first_probe" (myprint "from foo" x y)]                       (* tracing probe *)
```

### II.15. Specification and proof syntax

Laws **[OxCaml · Alpha]** **(real, `testsuite/tests/parsing/laws.ml`)**: they parse and are recorded in `.cmx`/`.cmo` for `ocamllaws extract`, but the type checker answers *"Laws are not supported yet."*

```ocaml
law_? length_nonneg (xs : 'a list) : length xs >= 0

law_? unzip_zip (xs : int list) (ys : int list) :
  length xs = length ys implies_
  let xs', ys' = List.split (List.combine xs ys) in
  xs' = xs && ys' = ys
```

Grammar: `law_? name param* : A1 implies_ … implies_ Ak implies_ C`, each parameter `x` or `(x : T)`.

### II.16. Foreign interface

```ocaml
external add_floats : float# -> float# -> float# =
  "add_floats_bytecode" "add_floats_native"           (* unboxed ABI: float64 -> double *)
external float32_stub : (float32[@unboxed]) -> (float32[@unboxed]) =
  "boxed_float32_stub" "unboxed_float32_stub"
external int16_hash_stub : (int16#[@unsafe_unextended]) -> int16# =
  "tagged_int16_stub" "untagged_int16_stub"           (* bits8/bits16 params need this *)
external sign_extend_int16 : int16# -> int32# = "%int32#_of_int16#"
external id : 'a -> 'a @@ portable = "%identity"      (* modality on an external *)
```

C code reading mixed blocks asserts a layout version (`Assert_mixed_block_layout_v7;`). Layout-to-C mapping: `float64` → `double`, `bits64` → `int64_t`, `bits32` → `int32_t`, `word` → `intnat`, `void` → omitted/`void`.

### II.17. Language-specific forms

Extension selection is part of a program's syntax, set per library in dune:

```
(library
 (name your_lib)
 (flags (:standard -extension-universe beta)))     ; no_extensions | upstream_compatible | stable | beta | alpha
```

Individual flags: `-extension comprehensions`, `-extension layouts_alpha`, `-extension runtime_metaprogramming`, `-extension overwriting`, `-extension laws`. Erasable extensions (modes, uniqueness, layouts, laws, …) can be stripped to produce upstream-OCaml sources; non-erasable ones (comprehensions, include functor, `[: :]`, `let mutable`, SIMD, quotations, …) cannot ([tooling](tooling.md#stability-classification)).

### II.18. A complete file

**(sketch)** Order-book statistics using modes, unboxed types, stack allocation, `[@zero_alloc]`, `let mutable`, labelled tuples, comprehensions and fork/join.

```ocaml
(* book.ml; dune flags: -extension-universe beta *)
open! Core

module Level = struct
  type t = { price : float#; size : int }        (* mixed block: size scanned, price raw *)

  let[@zero_alloc] notional t = Float_u.mul t.price (Float_u.of_int t.size)
end

type side = Bid | Ask

type t =
  { bids : Level.t iarray                        (* immutable: crosses contention *)
  ; asks : Level.t iarray
  }

let[@zero_alloc] best t side : Level.t or_null =
  let levels = match side with Bid -> t.bids | Ask -> t.asks in
  if Iarray.length levels = 0 then Null else This (Iarray.get levels 0)

let[@zero_alloc] mid t : float# or_null =
  match best t Bid, best t Ask with
  | This b, This a -> This (Float_u.div (Float_u.add b.price a.price) #2.0)
  | _ -> Null

(* a labelled tuple result, accumulated without a ref cell *)
let depth t side ~levels : total_size:int * notional:float =
  let book = match side with Bid -> t.bids | Ask -> t.asks in
  let mutable size = 0 in
  let mutable notional = #0.0 in
  for i = 0 to Int.min levels (Iarray.length book) - 1 do
    let l = Iarray.get book i in
    size <- size + l.size;
    notional <- Float_u.add notional (Level.notional l)
  done;
  ~total_size:size, ~notional:(Float_u.to_float notional)

(* both sides at once; each task must be portable, t is immutable data *)
let depth_both par t ~levels =
  let #(bid, ask) =
    Parallel.fork_join2 par
      (fun _ -> depth t Bid ~levels)
      (fun _ -> depth t Ask ~levels)
  in
  ~bid, ~ask

(* a stack-allocated scratch pair passed to a callee that promises not to keep it *)
let spread_bps (t @ local) : float =
  match mid t, best t Bid, best t Ask with
  | This m, This b, This a ->
    let pair = stack_ (b, a) in
    let (b, a) = pair in
    Float_u.to_float (Float_u.div (Float_u.sub a.price b.price) m) *. 10_000.
  | _ -> Float.nan

let sizes t = [: l.size for l in t.bids when l.size > 0 :]     (* iarray comprehension (Beta) *)
```

### II.19. Syntax that changed recently or is unstable

| Form | Status (2026-12-19) |
| --- | --- |
| `local_`, `global_`, `unique_`, `once_` keywords | Removed from the lexer on `main`; replaced by `@ local`, `@@ global`, `stack_` |
| `@ modes` / `@@ modalities` syntax | Stable; "modules with modes" still being designed |
| `borrow_` | On `main`, not behind a flag; not in the ox9 release notes |
| `overwrite_ … with` | Alpha (`overwriting`); type-checks, fails in code generation |
| `law_?`, `implies_` | Alpha (`laws`); parse only |
| `let poly_`, `(repr_ 'a).`, `layout_ l.` | Alpha (`layout_poly_alpha`), undocumented |
| `kind_` declarations, `kind_of_`, `with kind_` | New in 5.4.0+ox9 era |
| `addr_`, `addr_imm_`, `deref_` patterns | Undocumented, seen in quotation tests only |
| Quotations `<[ ]>`, `$`, `#syntax quotations on` | Beta (`runtime_metaprogramming`) |
| Comprehensions | Beta; partial patterns raise at run time ("may change") |
| SIMD 512-bit types, some small-number operations | Beta |
| Mode polymorphism (`'m` variables) | Alpha, no surface syntax; ox9 notes expect ergonomics "in early 2027" |
| Labelled tuples, immutable arrays, polymorphic parameters | Upstreamed (OCaml 5.4, 5.4 as `[| |]`, 5.5) |
| `ppx_template` mangling | "WE DO NOT GUARANTEE STABILITY OF THE MANGLING ALGORITHM" |

## Sources

- OCaml 5.5 manual: [lexical conventions](https://ocaml.org/manual/5.5/lex.html) (keywords, escapes, literal grammar, reserved sequences, raw identifiers), [expressions](https://ocaml.org/manual/5.5/expr.html) (precedence table), [effects](https://ocaml.org/manual/5.5/effects.html); fetched 2026-12-20. Release notes [5.4.0](https://ocaml.org/releases/5.4.0) and [5.5.0](https://ocaml.org/releases/5.5.0). Upstream forms not individually re-checked against the manual (objects/classes, index operators, local-open-in-types version) are written from the manual's language chapters as previously read; local open in types is marked unverified.
- OxCaml repository at `87bed6c` (2026-12-19): `parsing/lexer.mll` (keyword table, tokens, literal regexes), `parsing/parser.mly` (quotes, splices, `borrow_`, `overwrite_`, `stack_`, `exclave_`, laws, kinds, `repr_`/`layout_`), `parsing/parsetree.mli`, `parsing/language_extension.ml`; tests `testsuite/tests/{parsing/laws.ml, parsing/kind_of_attributes.ml, quotation/build_quotation.ml, typing-unique/*}`.
- OxCaml documentation (`jane/doc/extensions/`, the source of [oxcaml.org/documentation](https://oxcaml.org/documentation/)): [modes syntax](https://oxcaml.org/documentation/modes/syntax/), [kinds syntax](https://oxcaml.org/documentation/kinds/syntax/), kind declarations, [unboxed types](https://oxcaml.org/documentation/unboxed-types/intro/), block indices, C ABI, [stack allocation](https://oxcaml.org/documentation/stack-allocation/reference/), uniqueness and borrowing, [comprehensions](https://oxcaml.org/documentation/comprehensions/intro/), [templates](https://oxcaml.org/documentation/templates/intro/), and the miscellaneous pages (let mutable, small numbers, type-directed literals, labelled tuples, immutable arrays, include functor, module strengthening, probes, custom error messages, zero_alloc).
- Jane Street blog, ["Writing a DSL for high performance parallel programming in OxCaml"](https://blog.janestreet.com/writing-a-dsl-for-high-performance-parallel-programming-in-oxcaml/) (quotation examples); Madhavapeddy, ["OxCaml 5.4.0+ox9"](https://anil.recoil.org/notes/oxcaml-ox9-improvements) (`Handler.t`, `Dynamic`, kind declarations).
