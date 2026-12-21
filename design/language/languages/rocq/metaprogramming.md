# Rocq: metaprogramming

Rocq has no single metaprogramming system. Type-level computation is ordinary reduction in the kernel; surface syntax is extended by notations and custom grammar entries; proofs and terms are built by four tactic languages (Ltac, Ltac2, SSReflect, and the Ltac-like proof scripts of plugins); commands that generate declarations are written in λProlog (Rocq-Elpi), in Gallina itself over quoted syntax (MetaRocq), or in OCaml (plugins). Proof by reflection turns kernel computation into a trusted decision procedure. Nothing survives to run time: there is no runtime reflection. This page measures each mechanism against the six goals and against Lean 4, whose one-language design ([Lean metaprogramming](../lean4/metaprogramming.md)) is the opposite choice. Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written here and not compiled.

---

## 1. Type-level computation

### Types are functions; reduction decides what they mean

A type is a term of a sort, so functions can return types. The type checker compares types up to **conversion** (βδιζη: function application, unfolding constants, `match` on constructors, `let`, and η). **(sketch)**

```coq
Fixpoint Arity (n : nat) : Type :=
  match n with O => nat | S k => nat -> Arity k end.

Definition sum3 : Arity 3 := fun a b c => a + b + c.     (* Arity 3 reduces to nat -> nat -> nat -> nat *)
```

### Several reduction engines, user-visible

| Engine | Where | Strategy | Tunable |
| --- | --- | --- | --- |
| Kernel conversion (`cClosure.ml`, a lazy Krivine-style machine) | type checking | lazy, with an "oracle" of transparency | `Strategy`, `Opaque` (oracle hints) |
| `cbv`, `lazy`, `cbn`, `simpl`, `hnf`, `red` | tactics and `Eval` | various | flags (`delta`, `beta`, `iota`…), `Arguments … : simpl never` |
| `vm_compute` | tactics and kernel cast `<:` | call-by-value bytecode VM in C | none ("cannot be fine-tuned") |
| `native_compute` | tactics and kernel cast `<<:` | compile to OCaml, `ocamlopt`, dynlink | none |

"Both these tactics ignore `Opaque` markings, nor do they apply unfolding strategies such as from `Strategy`." Lean has transparency levels for the elaborator and a single kernel reducer ([Lean](../lean4/metaprogramming.md#reduction-transparency-and-whnf)); Rocq exposes more engines, each with its own trust story ([verification](verification.md#vm_compute-and-native_compute-in-the-tcb)).

### Computing record types: the universe pattern

There are no row types. As in Lean, a record shape computed from data uses codes plus a meaning function. **(sketch)**

```coq
Inductive ty := TNat | TBool | TString.
Definition denote (t : ty) : Type :=
  match t with TNat => nat | TBool => bool | TString => string end.

Fixpoint Row (schema : list (string * ty)) : Type :=
  match schema with nil => unit | cons (_, t) rest => denote t * Row rest end.

Definition partial (s : list (string * ty)) : Type :=          (* Partial<T>, but only over codes *)
  fold_right (fun '(_, t) acc => option (denote t) * acc)%type unit s.
```

## 2. Derived structural types

Rocq has no `deriving` clause in the language. What exists:

| Mechanism | Derives | Trusted? |
| --- | --- | --- |
| `Scheme` / automatic schemes | eliminators, `Scheme Equality` / `Scheme Boolean Equality` (decidable equality), `Scheme All` (9.2) | Generated terms are kernel-checked |
| Equations `Derive` | `NoConfusion`, `Signature`, `Subterm`, `EqDec` | Kernel-checked |
| Rocq-Elpi `derive` app | equality tests and their proofs, parametricity, lenses, induction principles | Kernel-checked |
| MetaRocq programs | anything expressible over quoted `Ast.term` (example below) | Kernel-checked output; the program itself can be verified |
| OCaml plugins | anything | Output kernel-checked |

### Deriving a new inductive from an old one with MetaRocq

The `add_constructor` example quotes an inductive into Gallina data (`mutual_inductive_body`), edits it with an ordinary function, and declares the result. This is a mapped type over a *declared* nominal type, written in the same language as the program. **(real, MetaRocq `examples/add_constructor.v`, abridged)**

```coq
Polymorphic Definition add_constructor (tm : Ast.term)
            (idc : ident) (type : Ast.term) : TemplateMonad unit
  := match tm with
     | tInd ind0 _ =>
       decl <- tmQuoteInductive (inductive_mind ind0) ;;
       let ind' := add_ctor decl ind0 idc type in
       tmMkInductive' ind'
     | _ => tmPrint tm ;; tmFail " is not an inductive"
     end.

Inductive tm := var : nat -> tm | lam : tm -> tm | app : tm -> tm -> tm.
MetaRocq Run (add_constructor <%tm%> "letin" <% (fun tm' => tm' -> tm' -> tm') %>).
(* Inductive tm' : Type :=
    var' : nat -> tm' | lam' : tm' -> tm' | app' : tm' -> tm' -> tm' | letin : tm' -> tm' -> tm' *)
```

`<% t %>` quotes a term; `tmQuoteInductive` reads a declaration from the environment; `tmMkInductive'` adds one. As in Lean's elaborator route ([Lean](../lean4/metaprogramming.md#mapped-types-two-ways)), nothing connects `tm'` back to `tm` logically unless the program also generates the proof.

### Hierarchy Builder

Hierarchy Builder (HB) is a DSL written in Rocq-Elpi that compiles declarations of algebraic structures to modules, records, coercions and canonical instances ("packed classes"). It derives the plumbing that MathComp used to write by hand. **(real, HB README)**

```coq
HB.mixin Record IsAddComoid A := {
  zero : A;
  add : A -> A -> A;
  addrA : forall x y z, add x (add y z) = add (add x y) z;
  addrC : forall x y, add x y = add y x;
  add0r : forall x, add zero x = x;
}.

HB.structure Definition AddComoid := { A of IsAddComoid A }.

HB.instance Definition Z_CoMoid :=
  IsAddComoid.Build Z 0%Z Z.add Z.add_assoc Z.add_comm Z.add_0_l.
```

## 3. Compile-time execution

Everything at "compile time" is either reduction (`Eval vm_compute in …`, `Compute`) or a tactic/command running in the prover. Gallina computation is pure and total, so it is deterministic and needs no sandbox; tactic languages and plugins have effects (Ltac2 has mutable state and IO-like printing; OCaml plugins can do anything).

```coq
Compute (List.length (List.seq 0 100)).            (* = 100 : nat *)
Eval vm_compute in (Nat.pow 2 20).                 (* bytecode VM *)
```

Since 9.3 `AllocLimit`/`alloc_limit` bound allocation during execution, the analogue of Lean's heartbeats.

## 4. Notations, custom entries and literals

### Notations

A **notation** maps concrete syntax to a term pattern, is used both for parsing and printing, and has precedence levels and **scopes** (`%Z`, `%string`) that choose an interpretation. Overloading is resolved by scope, not by type.

### Custom entries: embedding a DSL grammar

`Declare Custom Entry` creates a new grammar nonterminal with its own levels; notations can enter and leave it, and the same rules print terms back. **(real, manual "Custom entries")**

```coq
Inductive Expr := One : Expr | Mul : Expr -> Expr -> Expr | Add : Expr -> Expr -> Expr.

Declare Custom Entry expr.
Notation "[ e ]" := e (e custom expr at level 3).
Notation "1" := One (in custom expr at level 0).
Notation "x y" := (Mul x y) (in custom expr at level 1, left associativity).
Notation "x + y" := (Add x y) (in custom expr at level 2, left associativity).
Notation "( x )" := x (in custom expr, x at level 3).
Notation "{ x }" := x (in custom expr, x constr).          (* escape back into ordinary terms *)
Notation "x" := x (in custom expr at level 0, x ident).

Check fun x y z => [1 + y z + {f x}].
Check fun e => match e with
| [1 + 1] => [1]                                          (* notations work in patterns too *)
| [x y + z] => [x + y z]
| y => [y + e]
end.
```

Since 9.2 custom entry names are qualified by module. Notations are declarative (no code runs), which keeps them safe and printable, but limits them: there is no way to compute during parsing. For a JSX-like grammar that needs computation, the routes are Elpi, an OCaml grammar plugin, or `Number Notation`/`String Notation`, which call a user Gallina function at parse time to turn a literal into a term. **(sketch)**

```coq
Number Notation positive Pos.of_num_uint Pos.to_num_uint : positive_scope.   (* literal ↔ inductive *)
```

| | Rocq notations | Lean `syntax` + macros |
| --- | --- | --- |
| New grammar categories | Custom entries (qualified since 9.2) | `declare_syntax_cat` (global) |
| Code at parse time | Only number/string notation functions | Arbitrary `MacroM`/elaborators |
| Printing | Automatic from the same rule | Unexpanders/delaborators, automatic only for simple notations |
| Hygiene | Notation variables are substituted; no macro scopes | Hygienic macro scopes |

## 5. Tactic languages

A **tactic** is a program that builds part of a proof term from a goal; tactics run in the elaborator and are untrusted.

### Ltac (Ltac1)

The original, untyped language with goal pattern matching and backtracking. The manual is blunt. **(real, manual "Ltac", Defects)**

> "The Ltac tactic language is probably one of the ingredients of the success of Rocq, yet it is at the same time its Achilles' heel. Indeed, Ltac: has often unclear semantics; is very non-uniform due to organic growth; lacks expressivity (data structures, combinators, types, …); is slow; is error-prone and fragile; has an intricate implementation."

```coq
Ltac crush := repeat (intros; simpl in *; try discriminate; try congruence; auto).   (* (sketch) *)
```

### Ltac2: a typed ML with first-class backtracking

Ltac2 is "a member of the ML family … an effectful call-by-value functional language, with static typing à la Hindley-Milner". It does *not* type Rocq terms: "there is no way to statically guarantee that a Rocq term resulting from an Ltac2 computation will be well-typed … well-typedness is deferred to dynamic checks." Its effects are a backtracking monad over the proof state, specified by equations. **(real, manual "Ltac2")**

```coq
Ltac2 Type rec 'a backtracking_stream :=
  [ EmptyStream(exn) | ConsStream('a, (exn -> 'a backtracking_stream)) ].

(* primitives in Control *)
val zero : exn -> 'a
val plus : (unit -> 'a) -> (exn -> 'a) -> 'a
val case : (unit -> 'a) -> ('a * (exn -> 'a)) result

(* laws *)
plus t zero ≡ t ()
plus (fun () => zero e) f ≡ f e
let x := plus t f in u ≡ plus (fun () => let x := t in u) (fun e => let x := f e in u)
```

Abstract types enforce invariants inside the metalanguage. **(real, manual)**

```coq
Module PositiveInt.
  #[abstract] Ltac2 Type t := int.
  Ltac2 make (x:int) : t := if Int.le 0 x then x else Control.throw (Invalid_argument None).
  Ltac2 get (x:t) : int := x.
End PositiveInt.
```

9.2 added `Ltac2 Custom Entry` for richer notations; 9.3 added OCaml-style `@@` and `|>`. Ltac2's backtracking monad is itself a small algebraic-effects design worth comparing with ours ([effects](effects.md#7-the-metalanguage-is-effectful-ltac2)).

### SSReflect

A proof language for **small-scale reflection** (turning decidable propositions into `bool` computations), with explicit bookkeeping on the goal stack: `=>` introduces, `:` generalizes, `/view` applies a reflection lemma. **(real, manual "SSReflect", `subnK`)**

```coq
Lemma subnK : forall m n, n <= m -> m - n + n = m.
Proof.
move=> m n le_n_m.
elim: n m le_n_m => [|n IHn] m => [_ | lt_n_m].
```

9.3 renamed SSReflect's `rewrite` to `rw` (the old name stays under `Import ssreflect`).

## 6. Type classes and canonical structures as logic programming

Instance resolution is proof search (`eauto` over the `typeclass_instances` database) with modes (`Hint Mode`) and priorities; canonical structures are unification hints keyed on head symbols ([type-system](type-system.md#9-records-type-classes-canonical-structures-coercions)). Both are used to *compute*: canonical structures implement MathComp's "phantom types" and proof-search idioms (Gonthier et al.'s "lemma overloading"), and type classes drive `Proper` resolution for setoid rewriting. As in Lean, using search as a compute engine produces failures far from their cause.

## 7. MetaRocq: Gallina over its own syntax

MetaRocq (formerly MetaCoq) has two halves.

**Template-Rocq** quotes terms and declarations into an inductive `Ast.term` that mirrors the kernel's term representation, and provides a `TemplateMonad` to query the environment and add declarations, run with `MetaRocq Run`. **(real, MetaRocq `examples/demo.v`)**

```coq
MetaRocq Test Quote (fun x : nat => x).
MetaRocq Quote Definition add_syntax := Eval compute in add.
MetaRocq Unquote Definition zero_from_syntax :=
  (Ast.tConstruct (mkInd (MPfile ["Datatypes"; "Init"; "Corelib"], "nat") 0) 0 []).
```

**The verified half** formalizes PCUIC (the polymorphic cumulative CIC, "shown equivalent to the one of Rocq") and proves its metatheory: confluence, subject reduction (case/cofix reduction excluded), principality, canonicity, and "consistency under the assumption of strong normalization". On top sit a verified type checker (`MetaRocq SafeCheck`), a verified erasure (`MetaRocq Erase`), and certified plugins (translations such as parametricity). The README gives "~300kLoC of Rocq, ~30kLoC of OCaml". Its typing rules cover "all of Rocq except eta-expansion and template polymorphism" ([verification](verification.md#metarocq-a-verified-model-of-the-kernel)).

What MetaRocq gives a language designer: quotation into a *datatype the language itself defines*, so a metaprogram can be proved correct against a formal typing relation. Lean's `Expr` is also data, but there is no formal typing relation for it inside Lean.

## 8. Rocq-Elpi: λProlog for commands and tactics

Rocq-Elpi embeds Elpi, "a dialect of λProlog, a programming language well suited to manipulate abstract syntax trees containing binders and unification variables", using **higher-order abstract syntax** (binders of the object language represented by binders of the metalanguage). It has quotations `{{ nat -> lp:X }}` and an FFI to OCaml. HB, `derive`, `Trocq` (proof transfer) and tactics are built on it; the authors list "an alternative elaborator for Rocq" as ongoing research. **(sketch, after the Rocq-Elpi tutorials)**

```coq
From elpi Require Import elpi.
Elpi Command count_ctors.
Elpi Accumulate lp:{{
  main [str S] :-
    coq.locate S (indt I), coq.env.indt I _ _ _ _ Ks _,
    std.length Ks N, coq.say S "has" N "constructors".
}}.
Elpi count_ctors "nat".
```

## 9. OCaml plugins

Anything not expressible above is an OCaml plugin linked into the prover (Equations, CoqHammer, SMTCoq, extraction itself). The ML API is explicitly unstable. **(real, `dev/ci/README-users.md`)**

> "Rocq's OCaml API is not stable. We hope to improve this in the future but as of today you should expect to have to merge a fair amount of 'overlays', usually in the form of Pull Requests from Rocq developers in order to keep your plugin compatible with Rocq master."

## 10. Proof by reflection: compile-time computation that is trusted

**Proof by reflection** writes a decision procedure in Gallina, proves it sound once, and lets the kernel *run* it on each goal. The `ring` tactic is the manual's example: a syntax of polynomials, a normalizer, two interpretation functions and one correctness lemma. **(real, manual "How does it work?", `ring`)**

```coq
Inductive PExpr : Type :=
  | PEc : C -> PExpr | PEX : positive -> PExpr
  | PEadd : PExpr -> PExpr -> PExpr | PEsub : PExpr -> PExpr -> PExpr
  | PEmul : PExpr -> PExpr -> PExpr | PEopp : PExpr -> PExpr
  | PEpow : PExpr -> N -> PExpr.

Definition PEeval : list R -> PExpr -> R := [...].
Definition Pphi_dev : list R -> Pol -> R := [...].
Definition norm : PExpr -> Pol := [...].
Lemma Pphi_dev_ok :
   forall l pe npe, norm pe = npe -> PEeval l pe == Pphi_dev l npe.
```

"First a little piece of ML code guesses the type of `p`, the ring theory `T` to use, an abstract polynomial `ap` and a variables map `v` such that `p` is βδι-equivalent to `(PEeval v ap)`." The ML guess (reification) is untrusted; if it is wrong, the kernel's conversion check fails.

`lia`, `lra`, `nia`, `psatz` (Micromega) split the work differently: an untrusted **oracle** (possibly numeric, possibly external) searches for a Positivstellensatz certificate, and a reflective checker in Gallina verifies it: "the oracle returns a cone expression that is normalized by the `ring` tactic … and checked to be −1". This oracle-plus-checker shape is how Rocq connects to SMT solvers too ([verification](verification.md#hammers-and-smt-with-checkable-certificates)).

| | Rocq | Lean 4 |
| --- | --- | --- |
| Evaluator for reflective proofs | Kernel lazy machine, VM (`vm_compute`, `<:`), native (`native_compute`, `<<:`) | Kernel reducer (`decide +kernel`), compiled code (`native_decide`) |
| Recorded trust | VM/native are part of the kernel's trusted base, not listed by `Print Assumptions` | `native_decide` adds a named axiom per call |
| Flagship reflective tactics | `ring`, `field`, `lia`/`nia` (Micromega), MathComp's `bool` reflection, Fiat-Crypto's rewriter | `decide`, `omega`, `grind` (proof-producing rather than reflective) |

## 11. Extraction as code generation

Extraction is a whole-program code generator from Gallina to OCaml, Haskell, Scheme (or JSON of its intermediate ML term). It is the only way Rocq programs reach run time apart from CertiRocq. Details and trust are on [runtime](runtime.md#2-extraction-what-is-erased-and-what-is-trusted).

## 12. Runtime type and code reflection

None. Types and proofs are erased by extraction; extracted OCaml has no access to Rocq terms. A program can carry its own syntax only if the programmer quotes it with MetaRocq and extracts the *data* (`Ast.term`), as MetaRocq does when it extracts its own checker. Closures extracted to OCaml are opaque OCaml closures.

| What | Compile time | After extraction |
| --- | --- | --- |
| Types, universes | Kernel terms | Erased (`Obj.t`/`__` placeholders where needed) |
| Proofs | Kernel terms, opaque after `Qed` | Erased |
| Definitions' bodies | Kernel terms, quotable by MetaRocq | OCaml code only |
| Notations | Parser/printer tables | Gone |

## 13. DSL support in practice

| DSL | Mechanism | Notes |
| --- | --- | --- |
| Iris proof mode (`iIntros "H1 H2"`, `{{{ P }}} e {{{ Q }}}`) | Notations + Ltac tactics over a logic embedded as a type | The most successful embedded logic in any prover |
| Iris `heap_lang` (`λ: "l", CAS "l" #false #true`) | Notations over a deep embedding (an inductive of expressions) | Strings for variable names |
| VST's `PROP() LOCAL() SEP()` and `DECLARE _f WITH … PRE … POST` | Notations | C programs come in as ASTs produced by CompCert's `clightgen` |
| MathComp big operators `\sum_(i < n) f i` | Notations + canonical structures | Printing round-trips |
| Fiat-Crypto, bedrock2 | Gallina functions generating code, proved correct | Output printed as C/Rust/Go/Java |

## 14. Limits

- **Several systems, little sharing.** Ltac, Ltac2, Elpi, MetaRocq and OCaml plugins each have their own term representation and API.
- **Ltac2 does not type object terms**; MetaRocq's syntax is typed only by proofs the user writes.
- **Unstable ML API** for plugins.
- **Notations cannot compute** at parse time beyond number/string notation hooks.
- **The elaborator is untrusted but large**: unification, type class resolution and tactics can loop or be slow; robustness is not soundness, and the kernel re-checks.

## 15. Scorecard

| Goal | Rocq | Lean 4 ([scorecard](../lean4/metaprogramming.md#8-scorecard)) | Why |
| --- | --- | --- | --- |
| Dependent types | **Strong** | Strong | Full CIC with cumulative universes, sort polymorphism, coinductive types |
| Mapped types | **Partial** | Partial | Over codes (universe pattern) in Gallina; over declared types only by metaprograms (MetaRocq, Elpi) generating new declarations |
| Runtime type reflection | **None** | None to Partial | Extraction erases types; no `TypeName`/`Dynamic` equivalent in common use |
| Runtime code reflection | **None** (Partial at compile time) | Partial | MetaRocq quotes terms into a Gallina datatype at compile time; nothing at run time unless the data is extracted |
| Literal types | **Weak** | Partial | No literal types; number/string notations are parsing sugar; singletons by `sig` |
| Derived structural types | **Partial** | Strong (instances), Partial (types) | `Scheme`, Equations `Derive`, Elpi `derive`, HB; no built-in `deriving` for user classes |

## Options and questions

- **An option is quotation into a datatype the language defines (MetaRocq)**, so metaprograms and derivations can be proved against a formal typing relation. The cost is a second formalization of the calculus that must track the real kernel (MetaRocq still lacks η and template polymorphism).
- **An option is a typed tactic language with algebraic laws (Ltac2's backtracking stream).** Ltac2 shows the laws can be stated; it does not type the object terms it builds.
- **λProlog with HOAS (Elpi) handles binders well** and powers HB; it is a third language for users to learn.
- **Declarative notations print as well as parse.** A design with computing macros needs delaborators to get the same round-trip.
- **Reflection's trust**: should the evaluator used by reflective proofs be in the kernel (Rocq) or an explicit axiom (Lean)?

## Sources

- Rocq reference manual sources (`doc/sphinx`, master 2026-12-19): `proof-engine/ltac.rst` (defects section), `proof-engine/ltac2.rst` (design, types, backtracking; first ~1,000 lines), `proof-engine/ssreflect-proof-language.rst` (introduction, bookkeeping), `user-extensions/syntax-extensions.rst` (custom entries section), `language/extensions/canonical.rst`, `addendum/type-classes.rst`, `addendum/ring.rst` ("How does it work?"), `addendum/micromega.rst` (Positivstellensatz section), `proofs/writing-proofs/equality.rst` (reduction tactics, `vm_compute`, `native_compute`), `addendum/extraction.rst`
- `doc/sphinx/changes.rst` (9.2: `Ltac2 Custom Entry`; 9.3: `@@`/`|>`, `rw`, `AllocLimit`; 9.2: qualified custom entries)
- MetaRocq (https://github.com/MetaRocq/metarocq, shallow clone): `README.md` (read in full), `examples/demo.v`, `examples/add_constructor.v`
- Sozeau et al., *The MetaCoq Project* (JAR 2020) and *Correct and Complete Type Checking and Certified Erasure for Coq, in Coq* (JACM 2025): cited via the README's summaries; not re-read in full here
- Rocq-Elpi README (https://github.com/LPCIC/coq-elpi); the Elpi snippet is a sketch after its tutorial style
- Hierarchy Builder README (https://github.com/math-comp/hierarchy-builder); Cohen, Sakaguchi, Tassi, *Hierarchy Builder: algebraic hierarchies made easy in Coq with Elpi*, FSCD 2020 (cited, not re-read)
- `dev/ci/README-users.md` (plugin API stability)
- Iris and VST sources (see [memory](memory.md#sources)) for the DSL table
