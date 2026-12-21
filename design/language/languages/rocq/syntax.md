# Rocq: syntax

Describes Rocq 9.3 (9.3.1, December 2026), with forms new in 9.0–9.3 marked by version and unreleased 9.4 changes from `master` (2026-12-19) marked "9.4, unreleased".
Checked against the reference manual sources at `rocq-prover/rocq` master `c522905` (`doc/sphinx`, the source of the [9.3 reference manual](https://rocq-prover.org/doc/v9.3/refman/)), the prelude (`theories/Corelib/Init/Notations.v`) and the 9.0–9.3 release notes (`doc/sphinx/changes.rst`).

Back to [overview](overview.md). Blocks are **(real)** when copied from the manual or a cited library, **(sketch)** when composed here from documented forms (not compiled), and "(unverified)" where no current source was checked.

A Rocq file is a sequence of **sentences**, each ended by a period: **commands** (the "vernacular", capitalized: `Definition`, `Inductive`, `Require`…) and **tactics** (inside a proof). The language of terms inside commands is **Gallina**. The manual's own warning: "Given the complexity of these parsing rules, it would be extremely difficult to create an external program that can properly parse a Rocq document", because notations and plugins extend the parser at run time.

```
document ::= {* sentence }
sentence ::= {? attributes } command .
           | {? attributes } {? natural : } query_command .
           | {? attributes } {? toplevel_selector : } ltac_expr {| . | ... }
           | control_command
```
**(real, manual "Essential vocabulary")**

---

## 1. Lexical structure

### Comments

```coq
(* a comment; (* comments nest *) and may contain "strings" that must be closed *)
(** A documentation comment, rendered by `rocq doc` (formerly coqdoc) and Alectryon.
    [term] is code, # html # is raw output, * Heading *)
(** * Section heading   ** Subsection   *** Subsubsection *)
```
**(sketch)** There are no line comments. `(**` is an ordinary comment to the parser; only the documentation tool treats it specially.

### Identifiers

```
ident ::= first_letter {* subsequent_letter }
first_letter ::= {| a .. z | A .. Z | _ | unicode_letter }
subsequent_letter ::= {| first_letter | digit | ' | unicode_id_part }
```
**(real, manual "Lexical conventions")**

```coq
x  x'  x''  _tmp  H0  IHn  α  x₁  nat_rect  Nat.add  Corelib.Init.Datatypes.nat
```
**(sketch)** Case-sensitive; `_` alone is reserved; primes and Unicode subscripts are allowed. A **qualified identifier** (`qualid ::= ident {* .ident}`) names through modules and library paths. Conventions, not rules: constructors and modules capitalized, functions and lemmas in `snake_case`, hypotheses `H…`, induction hypotheses `IH…`.

### Blanks and layout

Space, tab and newline separate tokens and are otherwise ignored: **no indentation sensitivity**. Every sentence ends with `.` followed by a blank. Inside proofs, the bullets `-`, `+`, `*` and braces `{ }` structure goals (§15) but are tokens, not layout.

### Keywords

```
(* reserved in the main grammar, even with -noinit *)
_ Axiom CoFixpoint Definition Fixpoint Hypothesis Parameter Prop
SProp Set Theorem Type Variable as at cofix else end
fix for forall fun if in is let match of return then where with

(* reserved by notations or plugins loaded in the prelude *)
by exists exists2 using
```
**(real, manual "Keywords")** `is` and `of` became reserved in 9.3 (for `if … is` and `of` constructor arguments). Command names (`Lemma`, `Inductive`, `Module`, `Require`…) are not reserved identifiers in terms; they are recognized at the start of a sentence. Loading libraries can add keywords; `Print Keywords` lists the current set. 9.4 (unreleased) adds `Univ` as a sort keyword.

### Other tokens

```
(* main grammar *)
! # #[ % %_ & ' ( () ) * + , - ->
. .( .. / : :: ::> := :> ; < <+ <- <:
<<: <= = => > >-> ? @ @{ [ [: ] _
`( `[ `{ { {| | |- }

(* from prelude notations and plugins *)
&& ** ++ ... .1 .2 ::= <-> <> >=  /\ \/ || ^ ~
```
**(real, manual "Other tokens")** Lexing is longest-match without cutting a run of letters in the middle; adjacent symbolic tokens sometimes need a space (`~ ~` vs `~~`).

## 2. Literals

Gallina has no built-in literal types: a numeral or string is parsed by whichever **notation scope** is active, which maps it to a term of some inductive or primitive type (§9, §14).

### Numbers

```
number ::= {? - } decnat {? . {+ {| digit | _ } } } {? {| e | E } {? {| + | - } } decnat }
         | {? - } hexnat {? . {+ {| hexdigit | _ } } } {? {| p | P } {? {| + | - } } decnat }
decnat ::= digit {* {| digit | _ } }
hexnat ::= {| 0x | 0X } hexdigit {* {| hexdigit | _ } }
```
**(real, manual "Numbers")**

```coq
Check 3.                 (* 3 : nat   — unary: S (S (S O)) *)
Check 1_000_000.         (* underscores ignored; large nat is slow (abstracted after 5000) *)
Check 0x1F.              (* hexadecimal, nat *)
Check 42%Z.              (* binary integer, Stdlib ZArith *)
Check (-7)%Z.            (* negative numbers need a scope whose type has them *)
Check 5%N.  Check 5%positive.
Check 5.02e-6%R.         (* real-number notation, Stdlib Reals *)
Check 1.5%float.         (* primitive IEEE-754 double, PrimFloat *)
Check 0xAp12%float.      (* hex float: 10 × 2^12 *)
Check 42%uint63.         (* primitive 63-bit integer, unsigned scope *)
Check (-3)%sint63.       (* signed interpretation *)
Check 42%int63.
```
**(sketch)** By default numerals are `nat`. The prelude registers interpretations with `Number Notation` (`nat_scope`, `hex_nat_scope` via `%xnat`, `int63_scope`, `uint63_scope`, `float_scope`); `Z`, `N`, `Q`, `R` come from Stdlib.

### Strings and characters

```coq
Check "hello"%string.            (* Stdlib Strings.String: a list of ascii *)
Check "say ""hi"""%string.       (* "" inside a string is one double quote; no backslash escapes *)
Check "a"%char.                  (* Stdlib Ascii: 8-bit character *)
Check "a"%byte.                  (* Corelib Init.Byte: one of 256 constructors *)
Check "bytes"%pstring.           (* primitive byte string, PrimString (8.20+) *)
Check "A"%char63.                (* primitive char as a 63-bit int *)
```
**(sketch)** Strings begin and end with `"`; `""` is an embedded quote; there are no escapes, raw strings, interpolation or multi-line forms (a string may contain a newline). `String Notation` lets any type define its own string literals.

### Booleans, unit, sorts

```coq
true  false            (* bool, an ordinary inductive *)
tt                     (* the value of unit *)
I                      (* the proof of True *)
Prop  SProp  Set  Type  Type@{u}   (* sorts are terms, §5 *)
```

### Collections

```coq
(1, true, "x"%string)           (* tuples: nested pairs, ( x , y , .. , z ) *)
(x ; y)                         (* dependent pair existT, in Specif's SigTNotations *)
nil  (cons 1 nil)  (1 :: 2 :: nil)
[]  [1]  [1; 2; 3]              (* Stdlib: Import ListNotations *)
[| 1; 2; 3 | 0 : int |]         (* primitive persistent array literal: elements | default : type *)
{| name := "x"%string; age := 3 |}   (* record value, §6 *)
exist _ 4 H                     (* an element of a subset type { x | P x } *)
```
**(sketch)** The array form is in the term grammar (`[| {*; term } | term {? : type } |]`); the others are notations. There are no map, set, range, regex, duration or symbol literals in Corelib; libraries define them as notations (e.g. MathComp's `[seq … | … <- …]`, `'I_n`).

## 3. Bindings and declarations

Everything is immutable. A name is bound by `fun`, `forall`, `let`, `match`, `fix`, or a global command.

### Global definitions

```coq
Definition two : nat := 2.
Definition add3 (n : nat) : nat := n + 3.        (* binders before the colon *)
Definition add3' := fun n => n + 3.              (* type inferred *)
Example ex1 : add3 1 = 4 := eq_refl.             (* Example is a synonym of Definition *)
Definition cube (n : nat) := Eval compute in (n * n * n).   (* reduce the body first *)
Definition later (n : nat) : nat.                (* no body: proof mode builds it *)
Proof. exact (n + 1). Defined.
```
**(sketch)**

```
def_body ::= {* binder } {? : type } := {? reduce } term
           | {* binder } : type
reduce   ::= Eval red_expr in
thm_token ::= Theorem | Lemma | Fact | Remark | Corollary | Proposition | Property
```
**(real, manual "Top-level definitions")**

### Assumptions

```coq
Axiom excluded_middle : forall P : Prop, P \/ ~ P.   (* global, listed by Print Assumptions *)
Parameter A : Type.                                   (* Parameter = Axiom, by convention for data *)
Parameters (f : nat -> nat) (g : nat -> nat).
Conjecture c : 1 = 1.
Section S.
  Variable x : nat.            (* local to the section; discharged as an argument at End *)
  Hypothesis Hx : x > 0.
  Variables (y z : nat).
  Context {T : Type} `{EqDec T}.   (* binder syntax, incl. implicit and class binders *)
  Let y2 := y + y.               (* section-local definition *)
End S.
```
**(sketch)** Assumption keywords: `Axiom(s)`, `Conjecture(s)`, `Parameter(s)`, `Hypothesis/Hypotheses`, `Variable(s)`, optionally `Inline(n)` for module parameters.

### Local `let`

```coq
let x := 3 in x + x
let x : nat := 3 in x
let f (n : nat) := n * 2 in f 5                (* let with binders *)
let (a, b) := p in a + b                       (* destructuring: 2-field inductive *)
let '(a, (b, c)) := t in a + b + c             (* quoted pattern: any irrefutable pattern *)
let 'exist _ x Hx := s in x                    (* destruct a subset type *)
let (a, b) as p' return P p' := p in t         (* dependent destructuring let *)
let fix f n := match n with 0 => 0 | S m => f m end in f 5
let cofix ones := Seq 1 ones in ones           (* local corecursive definition *)
let: (m, n) := u in m + n                      (* SSReflect variant of let ' *)
```
**(sketch)**

```
term_let ::= let name {? : type } := term in term
           | let name {+ binder } {? : type } := term in term
           | destructuring_let
destructuring_let ::= let ( {*, name } ) {? {? as name } return term100 } := term in term
                    | let ' pattern {? in pattern } := term {? return term100 } in term
```
**(real, manual)**

### Scoping and shadowing

Lexical scoping; a later binder of the same name shadows an earlier one (`fun x x => x` is the second `x`). Global names live in modules and are referred to by the shortest unambiguous suffix of their qualified name. Re-declaring a global name in the same module is an error.

## 4. Functions

### Definition forms

```coq
Definition id {A : Type} (x : A) : A := x.             (* implicit type argument *)
Fixpoint len {A} (l : list A) : nat :=                 (* structural recursion *)
  match l with nil => 0 | cons _ t => S (len t) end.
Fixpoint ack (m : nat) : nat -> nat :=                 (* nested local fix *)
  fix ack_m (n : nat) : nat :=
    match m, n with
    | 0, _ => S n
    | S m', 0 => ack m' 1
    | S m', S n' => ack m' (ack_m n')
    end.
Fixpoint even (n : nat) : bool := match n with 0 => true | S m => odd m end
with odd (n : nat) : bool := match n with 0 => false | S m => even m end.  (* mutual *)
Fixpoint add (n m : nat) {struct m} : nat :=           (* explicit decreasing argument *)
  match m with 0 => n | S p => S (add n p) end.
CoFixpoint ones : Stream := Seq 1 ones.                (* corecursion, §6 *)
```
**(sketch)**

```
fix_definition ::= ident_decl {* binder } {? fixannot } {? : type } {? := term } {? decl_notations }
fixannot ::= { struct ident } | { wf one_term ident } | { measure one_term {? ident } {? one_term } }
term_fix ::= let fix fix_decl in term
           | fix fix_decl {? {+ with fix_decl } for ident }
```
**(real, manual "Recursive functions")** `{wf …}` and `{measure …}` are accepted only by `Program Fixpoint` and `Function` (§15).

### Parameters: binders

```
binder ::= name
         | ( {+ name } : type )
         | ( name {? : type } := term )          (* let-binder *)
         | implicit_binders                       (* {x : A}  [x : A] *)
         | generalizing_binder                    (* `{C A}  `(C A)  `[C A] *)
         | ( name : type | term )                 (* subset binder: x : {x : type | term} *)
         | ' pattern0                             (* pattern binder *)
         | & term99                               (* anonymous binder (_ : term), 9.3 *)
```
**(real, manual "Binders", abridged)**

```coq
fun (x y : nat) (b : bool) => if b then x else y
fun {A} (x : A) => x               (* maximal implicit: always inferred *)
fun [A] (x : A) => x               (* non-maximal implicit: inferred only when followed by an argument *)
fun '(a, b) => a + b               (* pattern binder *)
forall (n := 3) (m : nat), m + n = n + m     (* let-binder in a binder list *)
fun (n : nat | n > 0) => n         (* Program-style subset binder *)
fun & nat & bool => 0              (* 9.3: anonymous binders *)
Definition sort `{Ord A} (l : list A) := l.  (* class constraint, generalizing A *)
```
**(sketch)** There are no default values or variadic parameters; optional arguments are `option` or implicit arguments filled by unification or type-class search.

### Implicit and explicit application

```coq
id 3                 (* A inferred *)
@id nat 3            (* @: all arguments explicit *)
id (A := nat) 3      (* named implicit argument *)
f (1 := nat) x       (* positional implicit argument by index *)
f _ x                (* _ : ask unification to fill *)
Arguments id {A} x.                         (* change implicit status after the fact *)
Arguments pair {A B} _ _.
Arguments Nat.add _ _ : simpl nomatch.      (* reduction hints *)
Arguments f x%_Z y : simpl never.           (* argument scopes, §9 *)
Set Implicit Arguments.                     (* infer implicit status automatically *)
```
**(sketch)**

```
term_application ::= term10 {+ arg } | @ qualid_annotated {+ term1 }
arg ::= ( ident := term ) {* scope_delimiter } | ( natural := term ) {* scope_delimiter } | term1
```
**(real, manual)**

### Lambdas, partial application, composition

```coq
fun x => x + 1
fun x y => x * y
fun '(x, y) => x + y
Nat.add 1                        (* partial application: curried by default *)
(fun x => x) ∘ S                 (* compose, Corelib Program.Basics *)
List.map (Nat.mul 2) [1; 2; 3]
(fun x : nat => x) : nat -> nat  (* type ascription by cast, §8 *)
```
**(sketch)** There is no pipeline operator in Gallina (Ltac2 has `|>`, §15). Operators are notations for named functions (`x + y` is `Nat.add x y` in `nat_scope`), so "operators as functions" means naming the function.

### Recursion forms

| Form | Termination evidence |
| --- | --- |
| `Fixpoint`, `fix` | structural, checked by the kernel's guard condition |
| `CoFixpoint`, `cofix` | productivity (guardedness under constructors) |
| `Program Fixpoint … {measure f}` / `{wf R x}` | proof obligations |
| `Function … {wf R x}` / `{measure f x}` | proof + generated induction principle (`From Stdlib Require Import FunInd`) |
| `Equations … by wf x R` | well-founded recursion, Equations plugin |
| `#[bypass_check(guard)]` | none (unsound, reported by `Print Assumptions`) |

## 5. Types

Types are terms; their types are **sorts**.

### Sorts and universes

```
sort ::= Set | Prop | SProp | Type
       | Type @{ {? qualid ; } universe }
       | Univ | Univ @{ {? {| qualid | _ } ; } universe }      (* Univ: 9.4, unreleased *)
universe ::= max ( {+, universe_expr } ) | _ | universe_expr
universe_expr ::= universe_name {? + natural } | natural
```
**(real, manual "Sorts")**

```coq
Check Prop.            (* Prop : Type *)
Check Type@{u}.        (* explicit universe level *)
Check Type@{u+1}.  Check Type@{max(u,v)}.
Polymorphic Definition pid@{u} {A : Type@{u}} (a : A) := a.   (* universe-polymorphic *)
Definition f@{u v | u < v} (A : Type@{u}) : Type@{v} := A.     (* constraints *)
Universe u.  Constraint u < v.                                  (* global universes *)
Inductive eq@{s; u} (A : Univ@{s;u}) (a : A) : A -> Prop := eq_refl : eq A a a.  (* sort polymorphism *)
Sort s.                                                          (* global sort variable *)
```
**(sketch, last-but-one line real from the manual "SProp" section)** Sort polymorphism exists since 8.19; `;` separates sort from universe variables since 9.1 (`|` deprecated); elimination constraints `s -> s'` since 9.2.

### Annotations

```coq
(x : nat)              (* binder annotation *)
(3 : nat)              (* type cast, §8 *)
Definition f : nat -> nat := S.
Check (fun x => x) : nat -> nat.
```

### Primitive and core types

| Type | Defined in | Notes |
| --- | --- | --- |
| `nat`, `bool`, `unit`, `Empty_set`, `option`, `list`, `prod` (`*`), `sum` (`+`) | Corelib `Init.Datatypes` | ordinary inductives |
| `True`, `False`, `and` (`/\`), `or` (`\/`), `not` (`~`), `iff` (`<->`), `ex` (`exists`), `eq` (`=`) | Corelib `Init.Logic` | inductives in `Prop` |
| `sig` (`{x | P}`), `sigT` (`{x & P}`), `sumbool` (`{A} + {B}`), `sumor` (`A + {B}`) | Corelib `Init.Specif` | data with proofs |
| `PrimInt63.int`, `PrimFloat.float`, `PArray.array`, `PrimString.string` | Corelib, via `Primitive` | kernel primitives, axiomatized |
| `positive`, `N`, `Z`, `Q`, `R`, `string`, `ascii` | Stdlib | binary numbers, rationals, reals, strings |

### Function types and dependent products

```coq
nat -> nat                          (* A -> B is forall (_ : A), B *)
forall (A : Type), A -> A           (* polymorphic *)
forall n : nat, Vector.t nat n      (* dependent: the result type mentions n *)
forall {A} (x : A), x = x           (* implicit binder inside a type *)
∀ n, n + 0 = n                      (* with Stdlib Utf8 notations *)
```

### Products, sums, options, subsets

```coq
nat * bool                         (* prod, type_scope *)
nat + bool                         (* sum *)
option nat
{ n : nat | n > 0 }                (* sig: data with a proof *)
{ n : nat & Vector.t bool n }      (* sigT: dependent pair with data second component *)
{ n | n > 0 & n < 10 }             (* sig2 *)
{ '(a, b) : nat * nat | a < b }    (* pattern in a subset type *)
{x = 0} + {x <> 0}                 (* sumbool: a decision with evidence *)
exists n, n > 3                    (* ex: a proposition, not data *)
exists! n, n = 3                   (* unique existence *)
exists2 n, n > 0 & n < 2
```
**(sketch)** There are no union, intersection, literal or row types. Sums are inductives; refinement is `sig`; a "literal type" is a singleton subset type or an enumeration.

### Aliases and newtypes

```coq
Definition Name := string.              (* a transparent alias: convertible with string *)
Notation Name := string (only parsing). (* a syntactic alias *)
Abbreviation Pair A := (A * A)%type.    (* 9.2+: abbreviation command; `Notation ident :=` deprecated *)
Record Name' := mkName { unName : string }.   (* a nominal wrapper ("newtype") *)
```
**(sketch)**

### Generics, constraints, kinds

```coq
Definition swap {A B : Type} (p : A * B) : B * A := (snd p, fst p).
Definition maxl `{Ord A} (l : list A) : option A := None.      (* class constraint *)
Definition F (M : Type -> Type) `{Monad M} := M nat.           (* higher-kinded parameter *)
Check list.                                                     (* list : Type -> Type *)
```
**(sketch)** Kinds are just types of type constructors (`Type -> Type`); constraints are type-class arguments or explicit proof arguments.

### Type-level computation

```coq
Fixpoint Arity (n : nat) : Type := match n with O => nat | S k => nat -> Arity k end.
Definition sum3 : Arity 3 := fun a b c => a + b + c.   (* Arity 3 reduces to nat -> nat -> nat -> nat *)
```
**(sketch)** Type-level operators are ordinary functions returning types; the checker compares types up to reduction.

## 6. Data type declarations

### Inductive types

```
inductive_definition ::= ident {? cumul_univ_decl } {* binder } {? | {* binder } } {? : type }
                         := {? {? | } {+| constructor } } {? decl_notations }
constructor ::= {* #[ {+, attribute } ] } ident {* binder } {? of {+& term99 } } {? of_type_inst }
```
**(real, manual "Inductive types")**

```coq
Inductive color := Red | Green | Blue.                          (* enumeration *)
Inductive tree (A : Type) : Type :=                               (* parameter A *)
| Leaf : tree A
| Node : tree A -> A -> tree A -> tree A.
Inductive tree' (A : Type) := Leaf' | Node' (l : tree' A) (x : A) (r : tree' A).  (* binder style *)
Inductive vec (A : Type) : nat -> Type :=                         (* index nat: a family *)
| vnil : vec A 0
| vcons : forall n, A -> vec A n -> vec A (S n).
Inductive le (n : nat) : nat -> Prop :=                           (* a predicate, in Prop *)
| le_n : le n n
| le_S : forall m, le n m -> le n (S m).
Inductive even : nat -> Prop := ev0 : even 0 | evSS n : even n -> even (S (S n))
with odd : nat -> Prop := odd1 : odd 1 | oddSS n : odd n -> odd (S (S n)).   (* mutual *)
Inductive rose := Rose (kids : list rose).                        (* nested *)
Inductive T (A : Type) | (B : Type) := C : B -> T A B.             (* after |: non-uniform parameters *)
Variant t := C1 of nat & bool | C2 x y of x < y & y < 10.         (* 9.3: `of` anonymous arguments *)
Variant result := Ok (n : nat) | Err.                              (* non-recursive, no induction scheme *)
Inductive expr := Num (n : nat) | Add (a b : expr)
where "a ⊕ b" := (Add a b).                                       (* notation usable in the declaration *)
Private Inductive hidden := mk.                                    (* or #[private(matching)] *)
```
**(sketch)** Each inductive gets eliminators `T_rect`, `T_ind`, `T_rec`, `T_sind` (control with `#[schemes = none]` since 9.2, or `Scheme`). The kernel checks strict positivity. GADTs are inductive families; there is no separate GADT syntax.

### Coinductive types

```coq
CoInductive Stream (A : Type) : Type := Cons : A -> Stream A -> Stream A.      (* positive style *)
Set Primitive Projections.
CoInductive Stream' (A : Type) : Type := Seq { hd : A; tl : Stream' A }.       (* negative style, advised *)
CoFixpoint from (n : nat) : Stream' nat := {| hd := n; tl := from (S n) |}.
CoInductive bisim {A} (s t : Stream' A) : Prop := ...                           (* coinductive predicate *)
```
**(sketch)**

### Records and structures

```
record_definition ::= {? > } ident_decl {* binder } {? : sort } {? := {? ident } { {? {+; record_field } {? ; } } } {? as ident } }
record_field ::= {* #[ {+, attribute } ] } name {? field_spec } {? | natural } {? decl_notations }
of_type_inst ::= {| : | :> | :: | ::> } type
term_record ::= {| {? term1 with } {? record_declaration } |}
term_projection ::= term1 .( qualid {? univ_annot } {* arg } ) | term1 .( @ qualid … )
```
**(real, manual "Record types")**

```coq
Record point := mkPoint { x : nat; y : nat }.             (* constructor mkPoint; default Build_point *)
Record pos := { n : nat; npos : 0 < n }.                  (* a field depending on an earlier field *)
Record monoid := {
  carrier :> Type;                                        (* :> coercion from the record to the field *)
  op : carrier -> carrier -> carrier;
  unit : carrier;
  assoc : forall a b c, op a (op b c) = op (op a b) c }.
Structure s := Pack { obj : Type }.                       (* Structure = Record *)
#[projections(primitive)] Record pair' A B := { fst' : A; snd' : B }.  (* η for records *)

Definition p := {| x := 1; y := 2 |}.                     (* record value *)
Definition p' := mkPoint 1 2.                             (* constructor application *)
Check p.(x).   Check x p.                                 (* projection: two spellings *)
Definition q := {| p with y := 5 |}.                      (* 9.3: defaults from p for omitted fields *)
```
**(sketch)** `::` declares a field as a type-class instance; `::>` both; `| n` a field priority (classes only).

### Type classes and instances

```coq
Class EqDec (A : Type) := { eqb : A -> A -> bool;
                            eqb_leibniz : forall x y, eqb x y = true -> x = y }.
Class Default (A : Type) := default : A.                   (* singleton class: no record *)
Class Ord (A : Type) `{EqDec A} := { le : A -> A -> bool }.  (* superclass via a parameter *)
Class Monoid (A : Type) := { #[canonical=no] mop : A -> A -> A; ... }.

#[export] Instance eqdec_bool : EqDec bool := { eqb := Bool.eqb; eqb_leibniz := ... }.
Instance default_nat : Default nat := 0.
Program Instance prod_eqb `(EA : EqDec A, EB : EqDec B) : EqDec (A * B) :=
  { eqb x y := match x, y with (la, lb), (ra, rb) => andb (eqb la ra) (eqb lb rb) end }.
Instance : Default bool := false.                           (* anonymous instance *)
Existing Instance my_def.                                    (* promote a definition *)
Existing Class foo.                                          (* promote a definition to a class *)
Declare Instance d : Default unit.                           (* in a module type *)
Hint Mode EqDec ! : typeclass_instances.                     (* resolution mode *)
```
**(sketch; `prod_eqb` real, manual "Typeclasses")**

### Canonical structures and coercions

```coq
Canonical Structure nat_EQty : EQ.type := EQ.Pack nat nat_EQcl.   (* (real, manual) *)
Canonical nat_EQty.                                                (* short form *)
Coercion Z.of_nat : nat >-> Z.                                     (* insert Z.of_nat where Z expected *)
Coercion f : A >-> Funclass.   Coercion g : A >-> Sortclass.       (* to functions / to sorts *)
#[reversible] Coercion h : A >-> B.
Identity Coercion id_C : C >-> D.
```
**(sketch)**

### Modules as types (signatures and functors)

```coq
Module Type ORDERED.
  Parameter t : Type.
  Parameter lt : t -> t -> Prop.
  Axiom lt_trans : forall x y z, lt x y -> lt y z -> lt x z.
End ORDERED.

Module NatOrd <: ORDERED.            (* transparent ascription: checked, contents visible *)
  Definition t := nat.  Definition lt := Nat.lt.
  Lemma lt_trans : forall x y z, lt x y -> lt y z -> lt x z. Proof. ... Qed.
End NatOrd.

Module MakeSet (O : ORDERED).         (* functor *)
  Definition set := list O.t.
End MakeSet.
Module NatSet := MakeSet NatOrd.      (* application *)
Module Opaque : ORDERED := NatOrd.    (* opaque ascription: only the signature is visible *)
Module Type SIG := ORDERED with Definition t := nat.    (* refine a signature *)
Module Type BIG := ORDERED <+ OTHER.                    (* inline composition of signatures *)
```
**(sketch)** See §13 for imports.

### Deriving

There is no `deriving` clause. Generation commands:

```coq
Scheme Equality for color.                       (* decidable equality *)
Scheme Boolean Equality for color.
Scheme tree_ind' := Induction for tree Sort Prop.
Scheme All for rose.                              (* 9.2: All predicate for nested induction *)
Combined Scheme even_odd_ind from even_ind', odd_ind'.
Derive Inversion le_inv with (forall n m, le n m) Sort Prop.
Derive Signature NoConfusion Subterm EqDec for vec.   (* Equations plugin *)
```
**(sketch)** Rocq-Elpi's `derive`, Hierarchy Builder and MetaRocq programs generate more ([metaprogramming](metaprogramming.md#2-derived-structural-types)).

## 7. Patterns

```
pattern ::= pattern10 : term | pattern10
pattern10 ::= pattern10 as name | pattern10 {+ pattern1 } | @ qualid {* pattern1 } | pattern1
pattern1 ::= pattern1 % scope_key | pattern1 %_ scope_key | pattern0
pattern0 ::= qualid | {| {* qualid := pattern } |} | _ | ( {+| pattern } ) | number | string
```
**(real, manual "Pattern matching")**

```coq
match t with
| Leaf => 0                              (* constructor *)
| Node l x r => x                        (* constructor with variables *)
end
match n with
| 0 => "zero"                            (* number literal (scope-interpreted) *)
| 1 | 2 => "small"                       (* or-pattern at top level *)
| S (S (S _)) => "big"                   (* nested; _ wildcard *)
end
match p with (a, b) => a end             (* tuple (notation for pair) *)
match l with
| [] => 0
| [x] => x                               (* list notations as patterns *)
| x :: (y :: _) as rest => x + y         (* as-pattern *)
end
match s with {| x := a; y := b |} => a + b end   (* record pattern *)
match v with @vcons _ n h t => n end     (* @: give all constructor arguments, parameters as _ *)
match x with (S (0 | 1)) => true | _ => false end   (* nested or-pattern in parentheses *)
match n, m with                          (* multiple scrutinees *)
| 0, _ | _, 0 => 0
| S a, S b => a + b
end
match z with 0%Z => true | _ => false end      (* pattern in a scope *)
match "a"%string with "a"%string => 1 | _ => 0 end
```
**(sketch)** No guards, no ranges, no view patterns and no type tests in Gallina `match`; guards are written as `if` in the branch. Patterns are linear (a variable once). Dependent forms (`as`, `in`, `return`) are in §8.

Ltac's goal patterns (`?x`, `context [ … ]`), Ltac2 patterns (with `|` and `as`), SSReflect's patterns (`[x y]`, `{occ}`) and Equations' clauses (inaccessible `?(t)`, `!`, `with`) are separate pattern languages, covered in §15.

## 8. Expressions and control flow

### Term grammar (precedence levels)

```
term   ::= term100
term100 ::= term_cast | term99
term99 ::= term10
term10 ::= term_application | term_forall_or_fun | term_let | term_fix | term_cofix | term_if | one_term
one_term ::= term_explicit | term1
term1  ::= term_projection | term_scope | term0
term0  ::= qualid_annotated | sort | number_or_string | term_evar | term_match | term_record
         | term_generalizing | [| {*; term } | term {? : type } |] {? univ_annot } | term_ltac | ( term )
```
**(real, manual "Essential vocabulary")** Notations sit at levels between these (§9).

### `match`

```
term_match ::= match {+, case_item } {? return term100 } with {? | } {*| eqn } end
case_item  ::= term100 {? as name } {? in pattern }
eqn        ::= {+| {+, pattern } } => term
```
**(real, manual)**

```coq
match n with 0 => true | S _ => false end
match v as v' in vec _ k return P k v' with           (* dependent match: name, indices, motive *)
| vnil _ => p0
| vcons _ k h t => pS k h t
end
```
**(sketch)** There is no `match h : e` form naming the equation (Lean has one); the convoy pattern (return a function, pass the hypothesis after `end`) carries refinements to other variables ([type-system](type-system.md#the-convoy-pattern)).

### `if`

```
term_if ::= if term {? {? as name } return term100 } then term else term
          | if term is pattern {? in pattern } {? return term100 } then term else term
```
**(real, manual)**

```coq
if b then 1 else 0                         (* on bool; on any 2-constructor type deprecated in 9.3 *)
if n is S m then m else 0                  (* 9.3: one interesting case *)
if o is Some x then x else default
if l isn't nil then 1 else 0               (* SSReflect only: Import ssreflect *)
if x <? y then x else y                    (* <? is Nat.ltb : bool *)
```
**(sketch)** There is no `else if` keyword (nest `if`), no ternary, and no `switch`/`case` other than `match`.

### Loops, comprehensions, blocks

None: no loops, `while`, `for`, `break`, `continue`, early `return` or statement blocks. Iteration is recursion (`Fixpoint`, `List.fold_left`, `Nat.iter n f x`); comprehension-like syntax is library notation (MathComp `[seq f x | x <- s & p x]`, `\sum_(i < n) f i`). Sequencing exists only in monadic notations (§11).

### Casts

```coq
(t : T)        (* type cast: check t against T *)
(t <: T)       (* check with the bytecode VM *)
(t <<: T)      (* check with native compilation *)
(t :> T)       (* volatile cast: enforce T, leave no trace in the term *)
```
**(real, manual "Type cast")**

### Existential variables and holes

```coq
_              (* a hole: unification or a tactic fills it *)
?[n]           (* a named hole *)
?n@{x := 0}    (* refer to an existing evar with an instance *)
ltac:(exact 0) (* fill a hole by running a tactic *)
ltac2:(exact 0)
```
**(real, manual "Existential variables", forms)**

### Sections and proof terms in expressions

```coq
Definition one_pos : 0 < 1 := le_n 1.                 (* a proof written as a term *)
Definition sqrt_spec n : { r | r * r <= n } := exist _ 0 (Nat.le_0_l n).
Check (fun (P Q : Prop) (p : P) (q : Q) => conj p q) : forall P Q : Prop, P -> Q -> P /\ Q.
```

### Do-notation and with/let-in

There is no `do` in Gallina. Libraries (ExtLib, std++, ITrees) define `x <- m ;; k` (§11). Program's `let` and `with` are only `let … in` (§3).

## 9. Operators

All operators are **notations** (§14) with a level (0 binds tightest, 200 loosest) and an associativity, attached to a **scope**. The prelude fixes these levels **(real, manual "The prelude" + `Init/Notations.v`)**:

| Notation | Level | Assoc | Meaning (default scope) |
| --- | --- | --- | --- |
| `x .1` `x .2` | 1 | left | `projT1`/`projT2` (SigTNotations) |
| `t % key`, `t %_ key` | 1 | — | scope delimiter (term grammar) |
| `t .( f )` | 1 | — | projection (term grammar) |
| application `f x` | 10 | left | (term grammar) |
| `if … is … then … else` | 10 | — | `match` with one case |
| `x ^ y` | 30 | right | `Nat.pow`, `Z.pow` |
| `- x`, `/ x` | 35 | right | negation, inverse (Z, Q, R) |
| `x * y`, `x / y`, `x && y` | 40 | left | `mul`, `div`, `andb`; `A * B` is `prod` in `type_scope` |
| `g ∘ f` | 40 | left | `compose` (`program_scope`, Corelib Program.Basics) |
| `x + y`, `x - y`, `x || y` | 50 | left | `add`, `sub`, `orb`; `A + B` is `sum` |
| `{A} + {B}`, `A + {B}` | 50 | left | `sumbool`, `sumor` |
| `x :: l`, `l ++ m` | 60 | right | `cons`, `app` (`list_scope`) |
| `x = y`, `x = y :> T`, `x = y = z` | 70 | no | `eq` |
| `x <> y`, `x <> y :> T` | 70 | no | `~ (x = y)` |
| `x < y`, `x <= y`, `x > y`, `x >= y` | 70 | no | `lt`, `le` (Prop) |
| `x <= y <= z`, `x < y < z`, `x <= y < z`, `x < y <= z` | 70 | no | conjunctions |
| `x =? y`, `x <=? y`, `x <? y` | 70 | no | `Nat.eqb`, `leb`, `ltb` (bool) |
| `~ x` | 75 | right | `not` |
| `x /\ y` | 80 | right | `and` |
| `x \/ y` | 85 | right | `or` |
| `x <-> y` | 95 | no | `iff` |
| `x -> y` | 99 | right | non-dependent `forall` |
| `t : T`, `t <: T`, `t <<: T`, `t :> T` | 100 | — | casts |
| `forall`, `fun`, `exists`, `let`, `fix`, `match` | 200 → 10 | — | binders (parsed at level 10 since 9.3) |

`Print Notation "_ + _".` shows a notation's level and `Locate "+".` its interpretations.

### Scopes

```coq
Check (2 + 3)%Z.                 (* interpret in Z_scope via its key Z *)
Check (f x%_Z).                  (* %_ : open the scope for x only, not its result's notations *)
Open Scope Z_scope.              (* open for the rest of the section/module *)
Local Open Scope string_scope.
Close Scope Z_scope.
Declare Scope my_scope.
Delimit Scope my_scope with my.  (* key: (…)%my *)
Bind Scope my_scope with mytype. (* arguments of type mytype are read in my_scope *)
Arguments f x%_Z y%_nat.          (* argument scopes *)
```
**(sketch)** Overloading is resolved by scope, not by type.

### User-defined operators

```coq
Infix "+++" := app (at level 60, right associativity) : list_scope.
Notation "x ∈ s" := (In x s) (at level 70, no associativity).
Reserved Notation "x ≡ y" (at level 70).             (* fix level before the meaning *)
Notation "'If' c 'then' a 'else' b" := (if c then a else b) (at level 200).
Notation "[ x ; .. ; y ]" := (cons x .. (cons y nil) ..).   (* recursive notation *)
Notation "'∃∃' x .. y , P" := (ex (fun x => .. (ex (fun y => P)) ..)) (at level 200, x binder).
Notation "f ^-1" := (inverse f) (at level 3, format "f ^-1").
Notation "x 'mod' y" := (Nat.modulo x y) (at level 40, only parsing).
```
**(sketch)** `syntax_modifier`s: `at level n`, `left/right/no associativity`, `x at level n`, `x at next level`, `x ident`, `x name`, `x binder`, `x closed binder`, `x pattern`, `x strict pattern`, `x global`, `x bigint`, `x constr`, `x custom e`, `only parsing`, `only printing`, `format "…"`, `in custom e`, `x in scope s` **(real list, manual)**.

## 10. Errors

Gallina has no exceptions, `throw`, `try`, `finally` or `defer`. Errors are values:

```coq
Definition safe_div (a b : nat) : option nat := if b =? 0 then None else Some (a / b).
Inductive result (E A : Type) := Ok (a : A) | Error (e : E).
Definition head_or {A} (d : A) (l : list A) := match l with [] => d | x :: _ => x end.
Definition hd_safe {A} (l : list A) (H : l <> []) : A :=                 (* precondition as an argument *)
  match l return l <> [] -> A with [] => fun H => match H eq_refl with end | x :: _ => fun _ => x end H.
```
**(sketch)** Impossible cases are closed with `False_rect`, `match (H : False) with end`, or `exfalso` in proofs. Assertions are lemmas. Errors in *commands and tactics* are handled by the vernacular and tactic languages:

```coq
Fail Definition bad := 1 + true.      (* succeed only if the sentence fails; print the error *)
Succeed Definition ok := 1.           (* run, check success, then undo *)
Timeout 5 Compute big.                (* abort after 5 seconds *)
AllocLimit 100 Mw Compute big.        (* 9.3: abort past an allocation budget *)
try tac.  tac1 || tac2.  first [tac1 | tac2].  solve [auto].   (* Ltac failure handling, §15 *)
fail "message".  fail 1 "escape one level".  gfail.  assert_fails tac.
```
**(sketch)** In Ltac2: `Control.throw (Invalid_argument None)`, `Control.zero e` (backtracking failure), `Control.plus`, `Control.case`, `Control.once`.

## 11. Effects, async and concurrency

None in Gallina: no effect declarations, handlers, async, generators, tasks, channels, actors, cancellation or resource scopes ([effects](effects.md#1-pure-and-total-by-construction)). Effects are encoded as data, so all syntax is library notation:

```coq
(* ExtLib / std++ style monadic notation (sketch) *)
Notation "x <- c1 ;; c2" := (bind c1 (fun x => c2)) (at level 61, c1 at next level, right associativity).
Notation "' p <- c1 ;; c2" := (bind c1 (fun x => match x with p => c2 end)) (at level 61, p pattern).
Definition twice : State nat unit := _ <- tick ;; tick.
```

```coq
(* Interaction trees: effect signatures, trigger, handlers (real, ITrees examples/ReadmeExample.v) *)
Variant inputE : Type -> Prop := Input : inputE nat.
Definition echo : itree inputE nat := x <- trigger Input ;; Ret x.
Definition handler {E} (n : nat) : inputE ~> itree E :=
  fun _ e => match e with Input => Ret n end.
Definition echoed (n : nat) : itree void1 nat := interp (handler n) echo.
```

```coq
(* Iris heap_lang: an embedded language with fork, CAS, references (real, Iris) *)
Local Definition try_acquire : val := λ: "l", CAS "l" #false #true.
Definition heap_e : expr := let: "x" := ref #1 in "x" <- !"x" + #1 ;; !"x".
Fork e   Alloc e   Free e   !e   e1 <- e2   FAA l n   CmpXchg l v1 v2      (* heap_lang constructs *)
```

The tactic languages are effectful: Ltac2 has `mutable` record fields, `Ltac2 mutable` definitions with `Ltac2 Set`, exceptions, and first-class backtracking (`Control.plus`, `Control.case`).

## 12. Ownership and memory syntax

None in Gallina: no references, pointers, borrows, lifetimes, modes, quantities, linear markers, allocation or `unsafe`. Values are immutable terms. The nearest surface forms:

```coq
t.[i]           (* PArray.get on a persistent array *)
t.[i <- a]      (* PArray.set: a new version; the old one stays valid (O(n) access later) *)
```

Ownership exists only as notation for embedded logics **(real, Iris and λRust sources)**:

```coq
l ↦ v        l ↦{#q} v      l ↦□ v       (* exclusive / fractional / persistent points-to *)
P ∗ Q        P -∗ Q         □ P          ▷ P        (* separating conj., wand, persistently, later *)
|={E}=> P    inv N P        own γ a                  (* fancy update, invariant, ghost state *)
{{{ P }}} e {{{ x, RET v; Q }}}    WP e {{ v, Φ v }}  (* Hoare triple, weakest precondition *)
&{κ} P       q.[κ]          [†κ]                    (* RustBelt: borrow, lifetime token, dead lifetime *)
```

The unsafe escape hatches are extraction directives (§16) and kernel flags (`#[bypass_check(…)]`, §15).

## 13. Modules and visibility

### Files and libraries

A file `A/B/C.v` compiled with a load path `-Q A Lib` is the library `Lib.B.C`. `Require` loads a compiled library; `Import` brings names into scope.

```coq
From Stdlib Require Import List Arith.        (* load and import from logical prefix Stdlib *)
From Stdlib Require Export Lia.               (* re-export to whoever imports this file *)
Require Import Corelib.Init.Nat.              (* fully qualified *)
From Corelib Require Extraction.              (* load without importing *)
Import ListNotations.                         (* import a loaded module *)
Import List(map, filter).                     (* filtered import: just these names *)
Import -(notations) Nat.                      (* everything except notations *)
Import (notations) ListNotations.             (* only notations *)
Export M.
From Stdlib Extra Dependency "data.txt" as data.   (* declare a non-.v dependency *)
```
**(sketch)**

```
{? From dirpath } Require {? {| Import | Export } {? import_categories } } {+ filtered_import }
filtered_import ::= qualid {? ( {+, qualid {? ( .. ) } } ) }
import_categories ::= {? - } ( {+, qualid } )
```
**(real, manual)** Categories include `notations`, `coercions`, `canonicals`, `hints`, `typeclass_instances`, `options`, `ltac.notations`, `ltac2.notations` (unverified complete list).

### Modules

```coq
Module M.                                  (* interactive module *)
  Definition x := 1.
  Module N. Definition y := 2. End N.
End M.
Check M.N.y.
Module Import M2. Definition z := 3. End M2.    (* define and import *)
Module P := M.                                   (* alias *)
Module Q := MakeSet NatOrd [inline at level 2].  (* functor application with inlining level *)
Module R <: ORDERED := NatOrd.                   (* checked, transparent *)
Module S (X : ORDERED) (Import Y : SIG) : RES := Body X Y.   (* functor with an imported parameter *)
Module T := M <+ N.                              (* include several *)
Module U. Include M. Include Type SIG. End U.     (* Include Type of a module type: deprecated in 9.4 *)
Declare Module D : ORDERED.                      (* inside a module type *)
Print Module M.  Print Module Type ORDERED.  Locate Module M.
```
**(sketch)**

### Sections

```coq
Section Lists.
  Variable A : Type.
  Context {B : Type} (f : A -> B).
  Hypothesis H : inhabited A.
  Let helper := f.                                (* local definition, inlined at End *)
  Definition map' (l : list A) := List.map f l.
  Lemma map'_len l : length (map' l) = length l.
  Proof using f. apply List.length_map. Qed.      (* Proof using: which section variables the proof needs *)
End Lists.                                        (* A, B, f become arguments of map' *)
```
**(sketch)**

### Visibility

```coq
Local Definition hidden := 0.          (* not imported unqualified by Import *)
#[local] Definition hidden' := 0.
#[global] Instance i : Default nat := 0.   (* survives section close; visible on Require *)
#[export] Instance j : Default bool := true.  (* visible when the module is imported *)
#[local] Hint Resolve foo : core.
#[local] Open Scope Z_scope.            (* or Local Open Scope *)
Module Type S. Parameter t : Type. End S.
Module M : S. Definition t := nat. End M.   (* opaque: M.t is abstract outside *)
```
**(sketch)** There are no `public`/`private` modifiers on definitions; abstraction is by opaque module ascription, `Qed`-opacity (`Opaque`/`Transparent`, `Strategy`), or `#[private(matching)]` inductives. Packages are opam packages (`rocq-*`); since 9.3 `-package DEP` sets load paths.

## 14. Metaprogramming syntax

### Attributes

```
attributes ::= {* #[ {*, attribute } ] } {* legacy_attr }
attribute ::= ident {? attr_value }
attr_value ::= = string | = qualid | ( {+, attribute } )
legacy_attr ::= {| Local | Global } | {| Polymorphic | Monomorphic } | {| Cumulative | NonCumulative } | Private | Program
```
**(real, manual "Attributes")**

```coq
#[local] #[export] #[global]
#[universes(polymorphic)] #[universes(cumulative)] #[universes(template)]
#[universes(collapse_sort_variables)]
#[program] #[projections(primitive)] #[private(matching)] #[canonical=no]
#[bypass_check(guard)] #[bypass_check(positivity)] #[bypass_check(universes)]
#[deprecated(since="9.3", note="use g", use=g)] #[warn(note="careful", cats="mine")]
#[warnings="-notation-overridden"] #[warning="..."]
#[schemes=none] #[sealed] #[clearbody] #[using="x y"] #[refine] #[mode="+"] #[defined]
#[reversible] #[add_top] #[abstract]   (* the last for Ltac2 Type *)
Polymorphic Definition f := ...   Program Definition g := ...   (* legacy prefixes *)
```
**(real list of documented attributes; usage sketch)**

### Settings (flags, options, tables)

```coq
Set Implicit Arguments.   Unset Strict Implicit.
Set Universe Polymorphism.   Set Primitive Projections.
Set Printing All.   Set Printing Universes.   Set Printing Coercions.
Set Default Proof Mode "Ltac2".   Set Default Goal Selector "!".
Unset Guard Checking.                 (* disables a kernel check; reported *)
Set Definitional UIP.
Local Set Warnings "-deprecated".
Add Search Blacklist "_subproof".   Test Printing Width.
```
**(sketch)**

### Notations, abbreviations, custom entries, literal parsers

```coq
Notation "x ≤ y" := (le x y) (at level 70, no associativity) : nat_scope.
Abbreviation sq x := (x * x).                         (* 9.2+, parameterized abbreviation *)
Declare Custom Entry expr.                            (* (real, manual) *)
Notation "[ e ]" := e (e custom expr at level 3).
Notation "x + y" := (Add x y) (in custom expr at level 2, left associativity).
Notation "{ x }" := x (in custom expr, x constr).
Number Notation positive Pos.of_num_uint Pos.to_num_uint : positive_scope.
String Notation byte byte_of_byte byte_of_byte : byte_scope.   (* (real, Corelib Init.Byte) *)
Enable Notation "_ + _" (all).   Disable Notation "x ≤ y".
Tactic Notation "my_auto" integer(n) := do n auto.           (* Ltac syntax extension *)
```
**(sketch)**

### Quotation and splicing between languages

```coq
ltac:(tac)                       (* run an Ltac tactic to produce a term *)
ltac2:(exact $x)                 (* Ltac2 inside a term; $x antiquotes an Ltac2 constr *)
constr:(1 + 2)  open_constr:(_)  ident:(x)  pat:(_ + _)  reference:(Nat.add)   (* Ltac2 quotations *)
'(1 + 2)                         (* Ltac2: short for constr:(...) *)
@x   &H                          (* Ltac2: an identifier; a hypothesis reference *)
$constr:x  $preterm:x  $pattern:x  $hyp:x        (* Ltac2 antiquotations in terms *)
<% fun x : nat => x %>           (* MetaRocq: quote to Ast.term *)
MetaRocq Run (tmPrint 0).   MetaRocq Quote Definition q := (fun x => x).   MetaRocq Unquote Definition u := q.
Elpi Command count. Elpi Accumulate lp:{{ main [str S] :- coq.say S. }}. Elpi count "nat".
{{ nat -> lp:X }}                (* Elpi quotation with antiquotation *)
```
**(sketch from manual and plugin READMEs)**

### Compile-time evaluation and reflection

```coq
Compute 2 + 2.                              (* = 4 : nat *)
Eval cbv in (2 + 2).   Eval lazy beta delta [Nat.add] in t.   Eval vm_compute in t.  Eval native_compute in t.
Declare Reduction myred := cbv beta iota.
Check t.   Print f.   About f.   Locate "+".   Search (_ + 0 = _).   SearchPattern (nat -> bool).
Print Assumptions thm.   Print Typing Flags.   Print Grammar constr.   Print Universes.
Opaque f.   Transparent f.   Strategy 100 [f].   Arguments f : simpl never.
```
**(sketch)** There is no runtime reflection.

### Code generation hooks and plugins

```coq
Declare ML Module "rocq-equations.plugin".    (* load an OCaml plugin (findlib name) *)
Register foo as core.bool.type.               (* register a constant for plugins/tactics *)
Register Scheme my_rect as rect_dep for T.    (* (unverified kind name) *)
Primitive int := #int63_type.                 (* bind a kernel primitive *)
Derive f in (forall n, f n = n) as f_spec.    (* build a definition and a proof together *)
```
**(sketch)**

## 15. Specification and proof syntax

### Statements and proof blocks

```coq
Theorem t : forall n, n + 0 = n.        (* also Lemma Fact Remark Corollary Proposition Property *)
Proof.                                   (* 9.3 warns if a proof is not started by Proof *)
  intros n. induction n as [| n IH].
  - reflexivity.                         (* bullets: - + * , nestable, repeated as -- ++ ** *)
  - simpl. rewrite IH. reflexivity.
Qed.                                     (* opaque: body never unfolded *)

Lemma l1 : True. Proof. exact I. Defined.        (* transparent: body unfolds *)
Lemma l2 : 1 = 1. Proof. Admitted.               (* axiom-like, reported *)
Lemma l3 : True. Proof. Abort.                   (* drop the proof *)
Lemma l4 : 2 = 2. Proof eq_refl.                 (* Proof term. *)
Goal 1 + 1 = 2. reflexivity. Qed.                (* anonymous goal (Unnamed_thm) *)
Lemma l5 : P. Proof using x y. ... Qed.           (* section variables used *)
Lemma l6 : P. Proof with auto. split... Qed.      (* `...` = tactic then `with` tactic *)
Lemma a : A with b : B.                          (* mutual lemmas *)
Theorem t' : P. Proof. { intros. auto. } Qed.   (* braces focus one goal *)
Lemma l7 : P /\ Q. Proof. split; [apply p | apply q]. Qed.
Lemma l8 : P. Proof. 2: auto. all: auto. Qed.     (* goal selectors: n:, [name]:, n-m:, all:, !:, par: *)
```
**(sketch)** Proof-mode commands: `Show`, `Show Proof`, `Undo`, `Restart`, `Focus`, `Unfocus`, `Unshelve`, `Guarded`, `Validate Proof`, `Save id`, `Abort All`.

### Ltac (Ltac1)

```
ltac_expr4 ::= ltac_expr4 ; ltac_expr3 | ltac_expr4 ; [ for_each_goal ] | ltac_expr3
ltac_expr3 ::= l3_tactic | ltac_expr2          (* try do repeat timeout time progress once exactly_once only abstract *)
ltac_expr2 ::= ltac_expr1 + ltac_expr2 | ltac_expr1 || ltac_expr2 | l2_tactic   (* tryif *)
ltac_expr1 ::= tactic_value | qualid {+ tactic_arg } | l1_tactic | ltac_expr0
               (* fun let, simple tactics, first solve idtac fail gfail, match variants *)
ltac_expr0 ::= ( ltac_expr ) | [> for_each_goal ] | tactic_atom
```
**(real, manual "Ltac", with the level lists in comments)** So `;` binds loosest, then the level-3 combinators, then `+` (backtracking choice) and `||` (first success).

```coq
Ltac crush := repeat (intros; simpl in *; try discriminate; try congruence; auto).
Ltac solve_le n := let m := fresh "m" in do n constructor.
tac1; tac2                     (* tac2 on every goal produced by tac1 *)
tac; [t1 | t2 | t3]            (* one tactic per generated goal *)
tac; [t1 | .. | tn]            (* .. repeats a tactic for the middle goals *)
[> t1 | t2]                    (* per focused goal *)
t1 + t2                        (* backtracking choice *)
t1 || t2   first [t1 | t2]   solve [t1 | t2]   try t   repeat t   do 3 t   progress t   once t
tryif t then t1 else t2        timeout 5 t   time "label" t   abstract t   only 2: t
idtac "debug" x.               fail.   fail 2 "msg".   gfail.
match goal with
| [ H : ?A /\ ?B |- _ ] => destruct H
| [ |- context C [?x + 0] ] => rewrite Nat.add_0_r
| _ => idtac
end
lazymatch type of t with nat => idtac | _ => fail end
multimatch goal with H : _ |- _ => apply H end
let x := eval cbv in (2 + 2) in pose x.
let n := numgoals in idtac n.
```
**(sketch)**

### Common tactics

```coq
intros.  intros x y H.  intros [a b] [|n'] ->.   intro x.   revert x.   generalize dependent n.
exact t.  apply H.  apply H in H'.  eapply H.  refine (conj _ _).  exfalso.  constructor.  econstructor.
split.  left.  right.  exists 3.  eexists.  reflexivity.  symmetry.  transitivity y.  f_equal.
destruct n as [| m] eqn:E.   induction l as [| x xs IH].   inversion H; subst.   injection H as H1.
discriminate.  contradiction.  congruence.  case_eq b.  elim H.  dependent destruction H.
rewrite H.  rewrite <- H.  rewrite H in H'.  rewrite H at 2.  rewrite !H.  rewrite ?H.  rewrite (H 3).
simpl.  cbn.  cbv.  lazy.  hnf.  red.  unfold f.  fold f.  change (A) with (B).  vm_compute.  native_compute.
assert (H : P).  assert (H : P) by lia.  pose (x := t).  set (y := t).  remember t as x.  specialize (H 0).
replace a with b by ring.  subst.  clear H.  rename H into H'.  move H after H'.
auto.  eauto.  trivial.  easy.  now tac.  tauto.  intuition.  firstorder.
lia.  nia.  lra.  ring.  field.  congruence.  decide equality.  setoid_rewrite H.  autorewrite with db.
```
**(sketch)** Intro patterns: `x`, `?`, `?x`, `_`, `*`, `**`, `[p1 | p2]` (cases), `[p1 p2]` / `(p1, p2)` (conjunction), `(p1 & p2 & p3)`, `->`, `<-`, `[= p1 p2]` (injection), `p %t` (apply `t`).

### Ltac2

```coq
From Ltac2 Require Import Ltac2.          (* or Set Default Proof Mode "Ltac2" *)
Ltac2 Type rec 'a backtracking_stream :=
  [ EmptyStream(exn) | ConsStream('a, (exn -> 'a backtracking_stream)) ].   (* (real, manual) *)
Ltac2 Type point := { x : int; mutable y : int }.          (* record, mutable field *)
Ltac2 Type color := [ Red | Green ].   Ltac2 Type exn ::= [ MyError(string) ].   (* open type extension *)
Ltac2 @ external my_prim : int -> int := "my_plugin" "my_prim".
Ltac2 double (x : int) : int := Int.add x x.
Ltac2 rec fact n := if Int.equal n 0 then 1 else Int.mul n (fact (Int.sub n 1)).
Ltac2 mutable verbose := false.   Ltac2 Set verbose := true.
Ltac2 split_all () := repeat (split).
Ltac2 Notation "my_intro" x(ident) := intro $x.
Ltac2 Notation f(self) "@@" x(self) : 2 := f x.            (* (real, Ltac2/Notations.v, 9.3) *)
Ltac2 Notation x(self) "|>" f(self) : 3 := f x.
Ltac2 Eval double 21.
Goal True.
  let h := Fresh.in_goal @H in
  match! goal with
  | [ |- True ] => exact I
  | [ h : _ |- _ ] => fail
  end.
Qed.
```
**(sketch)** Expressions: `fun x => e`, `let x := e in e`, `let rec`, `e; e`, tuples `(a, b)`, lists `[a; b]`, `x :: l`, records `{ x := 1; y := 2 }`, `r.(f)`, `r.(f) := v`, `match e with | p => e end`, `if b then e else e`, `lazy_match!`, `match!`, `multi_match!`, quotations (§14).

### SSReflect

```coq
From Corelib Require Import ssreflect_rw ssrbool ssrfun.    (* 9.3; Import ssreflect keeps `rewrite` *)
Lemma subnK : forall m n, n <= m -> m - n + n = m.           (* (real, manual) *)
Proof.
move=> m n le_n_m.
elim: n m le_n_m => [|n IHn] m => [_ | lt_n_m].
```

```coq
move=> x y Hxy.          (* intro *)
move=> [a b].  move=> [|n'].  move=> /andP [Ha Hb].   (* destruct, view /andP *)
move: x Hxy.             (* generalize (discharge) *)
move=> {H} /=.           (* clear H, simplify; // close trivial goals; //= both *)
case: b.  case: l => [|x l'] /=.   elim: n => [|n IH].
apply: H.  apply/eqP.  exact: H.
rw addnC.  rw -addnA.  rw !mulnS.  rw ?H.  rw {2}H.  rw [x + _]addnC.  rw /f.  rw -/f.   (* 9.3: rw *)
have H : P by tac.   have := H x.   suff H : P.   wlog H : x y / x <= y.
set n := (_ + _).    pose f x := x + 1.   congr (_ + _).   unlock f.   under eq_map => x do rw H.
by [].   by tac.   done.   last first.   do 2! tac.   tac => {}H.
```
**(sketch)** Grammar keys: `i_item` (intro: `ident`, `_`, `?`, `*`, `+`, `->`, `<-`, `[…|…]`, `-`, `[: ids]`, `/view`, `{H}`, `/=`, `//`, `//=`, `[^ suffix]`), `d_item` (discharge, with `{occ}` and `{clear}` switches), `r_prefix` (`-`, `n!`, `n?`, `{occ}`, `[pattern]`) **(real, manual grammar summary)**.

### Program and obligations

```coq
From Corelib Require Import Program.Wf.     (* (unverified exact module for measure) *)
Program Definition pred' (n : nat | n > 0) : { m | S m = n } :=
  match n with O => _ | S m => m end.
Next Obligation. lia. Qed.
Program Fixpoint div2 (n : nat) : { x : nat | n = 2 * x \/ n = 2 * x + 1 } :=   (* (real, manual) *)
  match n with S (S p) => S (div2 p) | _ => O end.
Program Fixpoint f (n : nat) {measure n} : nat := ...
Obligation Tactic := auto.   Solve All Obligations with lia.   Obligations of f.   Admit Obligations.
```
**(sketch)**

### Equations

```coq
From Equations Require Import Equations.
Equations filter {A} (p : A -> bool) (l : list A) : list A :=     (* (real, Equations examples/Basics.v) *)
filter p nil := nil ;
filter p (cons a l) with p a => {
                         | true := a :: filter p l ;
                         | false := filter p l }.
Equations testn (n : nat) : nat by wf n lt :=
testn 0 := 0 ;
testn (S n) with testn n => { | 0 := S 0 ; | (S n') := S n' }.
Equations vtail {A n} (v : vector A (S n)) : vector A n := vtail (cons a v') := v'.
diag (n:=S ?(n)) (cons (@cons a n v) v') := ...     (* ?( ) inaccessible pattern; (n:=…) implicit *)
f x with inspect (g x) := { | Some p eqn: E => ... ; | None eqn: _ => ... }.
funelim (f x).   simp f.
```
**(sketch except where marked)**

### Contracts, invariants, ghost code, tests

There are no `requires`/`ensures` clauses: contracts are types (`{ r | P r }`, hypotheses as arguments) or separate lemmas. Ghost code is anything in `Prop` or `SProp` (erased by extraction). Tests are `Example`s proved by `reflexivity`, `Compute`, `Fail`/`Succeed` sentences, or QuickChick properties (`QuickChick prop.`).

### Trust-related syntax

```coq
Print Assumptions thm.                   (* axioms, disabled checks, definitional UIP… *)
#[bypass_check(guard)] Fixpoint loop (n : nat) : False := loop n.   (* (real, manual) *)
Unset Guard Checking.   Unset Positivity Checking.   Unset Universe Checking.
Symbol pplus : nat -> nat -> nat.                                   (* (real, manual) rewrite rules, 8.20+ *)
Rewrite Rule pplus_rewrite :=
| ?n ++ 0 => ?n
| ?n ++ S ?m => S (?n ++ ?m).
```

## 16. Foreign interface

There is no FFI in Gallina. The interface is **extraction** **(real command forms, manual "Program extraction")**:

```coq
From Corelib Require Extraction.
Extraction Language OCaml.                       (* OCaml | Haskell | Scheme | JSON *)
Extraction f.                                    (* show f *)
Recursive Extraction f g.                        (* show f, g and dependencies *)
Extraction "out.ml" f g.                         (* write one file *)
Separate Extraction f g.                         (* one file per library *)
Extraction Library Lib.   Recursive Extraction Library Lib.
Extraction TestCompile f.                        (* extract and compile to check *)

Extract Inductive bool => "bool" [ "true" "false" ].
Extract Inductive list => "list" [ "[]" "(::)" ].
Extract Inductive nat => int [ "0" "succ" ] "(fun fO fS n -> if n=0 then fO () else fS (n-1))".
Axiom X : Set.  Axiom x : X.
Extract Constant X => "int".  Extract Constant x => "0".
Extract Constant tree "'a" => "'a Tree.t".        (* type with type variables *)
Extract Inlined Constant Nat.add => "(+)".
Extract Foreign Constant f => "f_impl".          (* OCaml external, i.e. C (OCaml only) *)
Extract Callback "cb_name" g.                    (* register for calls from C (OCaml only) *)
Extraction Inline h.  Extraction NoInline h.  Extraction Implicit f [x].  Extraction Blacklist List String.
Set Extraction Optimize.  Unset Extraction KeepSingleton.  Set Extraction AccessOpaque.
```
Per-target: Haskell and Scheme support `Extract Constant`/`Extract Inductive` but not `Extract Foreign Constant`/`Extract Callback`. CertiRocq (C, Wasm) is a plugin: `CertiRocq Compile f.`, `CertiRocq CompileIO f.` (forms from the CertiRocq README via [runtime](runtime.md#4-certirocq-verified-compilation-to-c-and-wasm); unverified beyond that). Ltac2 binds OCaml with `Ltac2 @ external`.

## 17. Language-specific forms

### The vernacular: queries and control

```coq
Check (fun x => x + 1).      Print nat.      About Nat.add.      Locate "∘".
Search "rev" (_ ++ _).       SearchRewrite (_ + 0).            Print Implicit f.
Time Qed.    Instructions Compute t.    Profile "p" Compute t.    Redirect "out" Print All.
Fail Check 1 + true.    Succeed Check 1.    Timeout 10 Qed.    Comments "anything".
Load "script.v".    Reset Initial.    Back 2.    Pwd.    Cd "dir".
```
**(sketch)**

### Hints and automation databases

```coq
Create HintDb mydb.
#[export] Hint Resolve lemma1 lemma2 : mydb.
#[export] Hint Constructors le : mydb.
#[export] Hint Unfold f : mydb.
#[export] Hint Extern 4 (_ <= _) => lia : mydb.
#[export] Hint Rewrite Nat.add_0_r : arith_db.      (* Create Rewrite HintDb first, 9.2 deprecation *)
#[export] Hint Mode EqDec + : typeclass_instances.
#[export] Hint Cut [_* foo] : mydb.
Typeclasses Opaque f.   Typeclasses eauto := debug.
```
**(sketch)**

### Setoids and generalized rewriting

```coq
From Stdlib Require Import Setoid Morphisms.
#[export] Instance eqmod3_equiv : Equivalence eqmod3.
#[export] Instance add_proper : Proper (eqmod3 ==> eqmod3 ==> eqmod3) Nat.add.
Add Parametric Relation A : (list A) (@Permutation A)
  reflexivity proved by ... symmetry proved by ... transitivity proved by ... as perm_rel.
Add Parametric Morphism A : (@app A) with signature (@Permutation A) ==> (@Permutation A) ==> (@Permutation A) as app_m.
Add Ring myring : my_ring_theory.   Add Field myfield : my_field_theory.
```
**(sketch)**

### Universe and sort declarations

```coq
Set Universe Polymorphism.   Polymorphic Universe u.   Universes u v.
Constraint u < v.   Constraint s1 -> s2.             (* 9.2: sort elimination constraint *)
#[universes(cumulative)] Inductive box@{+u} (A : Type@{u}) := Box (a : A).  (* variance + = * *)
Record RSToS'@{s s'; u u'| s' -> s +} (A : Univ@{s;u}): Univ@{s';u'} := { rsprj : A }.  (* (real, manual) *)
Print Universes.   Print Sorts.
```

### Iris proof mode and specification notations (library)

```coq
Lemma heap_e_spec E : ⊢ WP heap_e @ E {{ v, ⌜v = #2⌝ }}.          (* (real, Iris tests/heap_lang.v) *)
Proof.
  iIntros "". rewrite /heap_e.
  wp_alloc l as "?". wp_pures. wp_bind (!_)%E. wp_load.
  wp_store. by wp_load.
Qed.
iIntros (x) "[H1 #H2]".  iDestruct "H" as (v) "[Hl Hv]".  iFrame.  iApply "H".  iMod "H".
iInv N as "Hinv" "Hclose".  iLöb as "IH".  iSplitL "H1".  iExists v.  iModIntro.
```

### Hierarchy Builder (library)

```coq
HB.mixin Record IsAddComoid A := { zero : A; add : A -> A -> A; addrA : ... }.   (* (real, HB README) *)
HB.structure Definition AddComoid := { A of IsAddComoid A }.
HB.instance Definition Z_CoMoid := IsAddComoid.Build Z 0%Z Z.add Z.add_assoc Z.add_comm Z.add_0_l.
```

## 18. A complete file

**(sketch)** A binary search tree with a type class for keys, a module signature, a functor, a dependent specification, proofs in two styles, notations, a test and extraction.

```coq
(** * Binary search trees over an ordered key type *)
From Stdlib Require Import List Arith Lia.
Import ListNotations.
From Corelib Require Extraction.

Module Type KEY.
  Parameter t : Type.
  Parameter ltb : t -> t -> bool.
  Parameter eqb : t -> t -> bool.
  Axiom eqb_eq : forall x y, eqb x y = true <-> x = y.
End KEY.

Module NatKey <: KEY.
  Definition t := nat.
  Definition ltb := Nat.ltb.
  Definition eqb := Nat.eqb.
  Lemma eqb_eq x y : eqb x y = true <-> x = y. Proof. apply Nat.eqb_eq. Qed.
End NatKey.

Module BST (K : KEY).
  Inductive tree (V : Type) :=
  | Leaf
  | Node (l : tree V) (k : K.t) (v : V) (r : tree V).
  Arguments Leaf {V}.
  Arguments Node {V} l k v r.

  Section Ops.
    Context {V : Type}.

    Fixpoint find (x : K.t) (t : tree V) : option V :=
      match t with
      | Leaf => None
      | Node l k v r =>
          if K.ltb x k then find x l
          else if K.eqb x k then Some v
          else find x r
      end.

    Fixpoint insert (x : K.t) (v : V) (t : tree V) : tree V :=
      match t with
      | Leaf => Node Leaf x v Leaf
      | Node l k v' r =>
          if K.ltb x k then Node (insert x v l) k v' r
          else if K.eqb x k then Node l k v r
          else Node l k v' (insert x v r)
      end.

    Fixpoint size (t : tree V) : nat :=
      match t with Leaf => 0 | Node l _ _ r => size l + 1 + size r end.

    Lemma size_insert x v t : size (insert x v t) <= S (size t).
    Proof.
      induction t as [| l IHl k v' r IHr]; simpl; [lia |].
      destruct (K.ltb x k); [simpl; lia |].
      destruct (K.eqb x k); simpl; lia.
    Qed.

    Definition insert_spec x v t : { t' | size t' <= S (size t) } :=
      exist _ (insert x v t) (size_insert x v t).
  End Ops.

  Notation "k ∈? t" := (find k t) (at level 70, no associativity).
End BST.

Module NatBST := BST NatKey.
Import NatBST.

Definition demo : tree bool := insert 2 true (insert 1 false Leaf).
Example find_2 : (2 ∈? demo) = Some true. Proof. reflexivity. Qed.
Example find_3 : (3 ∈? demo) = None.      Proof. reflexivity. Qed.

Print Assumptions size_insert.
Extraction "bst.ml" NatBST.insert NatBST.find.
```

## 19. Syntax that changed recently or is unstable

| Change | Version |
| --- | --- |
| Renamed to Rocq; one `rocq` binary; `Corelib`/`Stdlib` split, so `From Stdlib Require …` replaces `From Coq Require …` (shims keep `Coq` working) | 9.0 |
| Sort-polymorphic instances separate sorts from universes with `;` (`|` deprecated) | 9.1 |
| `Abbreviation` command; `Notation ident … :=` for abbreviations deprecated | 9.2 |
| Elimination constraints `Constraint s1 -> s2`; `#[schemes]` attribute; `Scheme All` | 9.2 |
| `level-tolerance`: the parser accepting expressions above their level deprecated | 9.2 (removed in 9.4) |
| Custom entry names qualified by module; `Ltac2 Custom Entry` | 9.2 |
| Ltac2 syntactic classes with several scope keys need `delimiters(…)` | 9.2 |
| Implicit creation of hint databases deprecated (`Create HintDb`, `Create Rewrite HintDb`) | 9.2 |
| `if t is p then u else v` (new keyword `is`) | 9.3 |
| `if t then u else v` on a non-`bool` two-constructor type deprecated | 9.3 |
| `of A & B` anonymous constructor arguments and `& T` anonymous binders (new keyword `of`) | 9.3 |
| Record update `{| r with f := v |}` | 9.3 |
| SSReflect `rewrite` renamed `rw` (`Import ssreflect_rw`; `Import ssreflect` keeps the alias) | 9.3 |
| Ltac2 `@@` and `|>`; Ltac2 `match` parsed at level 0; Ltac2 notation scopes | 9.3 |
| Binder notations (`forall`, `exists`, …) at level 200 redirected to level 10 (redirection deprecated) | 9.3 |
| `f (x:=e)%s` parsed as `f (x:=e%s)` | 9.3 |
| `AllocLimit` command, `alloc_limit` tactic | 9.3 |
| `Univ@{s;l}` sort keyword; `Type@{s;l}` deprecated | 9.4, unreleased |
| Including a module type into a module deprecated; `with Module` on non-abstract modules removed | 9.4, unreleased |
| Record values may omit anonymous fields | 9.4, unreleased |
| `tac; [tac|…|tac] => ipat` parses in SSReflect without parser recovery | 9.4, unreleased |
| Experimental: rewrite rules (`Symbol`, `Rewrite Rule`, `-allow-rewrite-rules`), `SProp` ("experimental" per the manual), `native_compute` under OCaml 5 (some platforms) | 8.20 / 8.10 / 9.2 |

Long-deprecated or removed forms still seen in older code: `Require Import Coq.…` (pre-9.0 prefix), `coqc`/`coqtop` (now `rocq compile`/`rocq repl`), `Instance` without `#[export]/#[local]/#[global]` (warning), `Hint Resolve` without a database (warning), `Notation` for abbreviations, `rewrite` in SSReflect.

## Sources

- Rocq reference manual sources, `rocq-prover/rocq` master `c522905` (2026-12-19), `doc/sphinx/`: `language/core/basic.rst` (lexical conventions, keywords, tokens, term grammar, attributes; read in full to the vocabulary section), `assumptions.rst`, `definitions.rst`, `inductive.rst`, `coinductive.rst`, `variants.rst`, `records.rst`, `modules.rst`, `sections.rst`, `sorts.rst`, `primitive.rst`, `language/extensions/match.rst`, `implicit-arguments.rst`, `arguments-command.rst`, `evars.rst`, `user-extensions/syntax-extensions.rst`, `proof-engine/ltac.rst`, `ltac2.rst`, `ssreflect-proof-language.rst`, `vernacular-commands.rst`, `proofs/writing-proofs/proof-mode.rst`, `addendum/extraction.rst`, `program.rst`, `rewrite-rules.rst`, `type-classes.rst`, `universe-polymorphism.rst`, `language/coq-library.rst` (prelude precedence table) — grammar productions extracted from the `prodn::` blocks; online at https://rocq-prover.org/doc/v9.3/refman/
- `doc/sphinx/changes.rst` (9.0–9.3 release notes) and `doc/changelog/**` (unreleased 9.4 entries)
- Prelude and Corelib: `theories/Corelib/Init/{Notations,Datatypes,Logic,Specif,Nat,Byte,Number}.v`, `theories/Corelib/Strings/PrimString.v`, `Floats/PrimFloat.v`, `Numbers/Cyclic/Int63/PrimInt63.v`, `Program/Basics.v`, `Classes/Morphisms.v`; `theories/Ltac2/Notations.v`
- Equations `examples/Basics.v`; Iris `iris_heap_lang/lib/spin_lock.v`, `tests/heap_lang.v`; InteractionTrees `examples/ReadmeExample.v`; Hierarchy Builder README; MetaRocq README and examples (via [metaprogramming](metaprogramming.md#7-metarocq-gallina-over-its-own-syntax))
- Not cloned, written from documented usage: Stdlib modules (`ListNotations`, `ZArith`, `Strings.String`, `Ascii`, `Utf8`, `Setoid`), whose forms are standard but were not re-read for this page
