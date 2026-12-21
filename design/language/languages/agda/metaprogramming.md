# Agda: metaprogramming

Agda offers two answers to "compute with programs". The first needs no metaprogramming at all: types are values, so a datatype of codes plus an interpretation function gives generic programming, mapped types and literal-like types inside the logic, with proofs about them. The second is **elaborator reflection**: Agda terms as a datatype (`Term`), a type-checking monad (`TC`) exposing unification, normalisation and declaration, and three entry points (macros, `unquoteDecl`/`unquoteDef`, tactic arguments). Syntax extension is limited to mixfix operators, binding `syntax` declarations, pattern synonyms and `do`/idiom-bracket desugaring; there is no user-defined grammar and nothing survives to run time. Back to [overview](overview.md). The type theory behind it is on [type-system](type-system.md).

Version read: user manual on `agda/agda` master (2.10.0-dev, 2026-12-16) and release notes through 2.9.0. Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not compiled. Comparisons: [Lean 4 metaprogramming](../lean4/metaprogramming.md), [Idris 2 metaprogramming](../idris2/metaprogramming.md).

---

## 1. Type-level computation

### Types are terms

A function can return a type, and the checker evaluates it during unification. There is no separate type-level language and no transparency levels: a definition unfolds unless it is `abstract`, `opaque` (with `unfolding` clauses) or a postulate ([type-system](type-system.md#11-rewriting-abstract-and-opaque)). **(real, manual "Positivity checking")**

```agda
Vec : Set → Nat → Set
Vec A zero    = ⊤
Vec A (suc n) = A × Vec A n

data D : Set where
  c : ∀ n → Vec D n → D      -- accepted: Vec uses its Set argument strictly positively
```

### Decidable propositions as types that reduce to ⊤

A Boolean test lifted to a type reduces to `⊤` (solved silently by η) or `⊥` (an unsolvable constraint). This is how Agda gets "the checker proves the side condition" without tactics. **(real, Norell AFP 2008 §3.2)**

```agda
isTrue : Bool -> Set
isTrue true = True
isTrue false = False

postulate _div_ : Nat -> (m : Nat){p : isTrue (nonZero m)} -> Nat
three = 16 div 5          -- isTrue (nonZero 5) reduces to True; solved automatically
```

The standard library generalises this with `Dec`, `Reflects` and `True (m ≤? n)`, and literal overloading uses it: `NumFin .Constraint m = True (suc m ≤? n)`, so `test : Fin 5; test = 3` type-checks and `5 : Fin 5` does not ([type-system](type-system.md#13-mapped-literal-and-derived-structural-types-as-dependent-types)).

### Arity- and level-generic types

Types computed by recursion on `Nat` (n-ary functions, `Vec`, tuples) are routine; the main friction is universe levels, which may need their own computed level (`N-ary-level`) unless `--cumulativity` is on ([type-system](type-system.md#cumulativity-is-a-flag)).

---

## 2. Generic programming with codes

### A universe of polynomial functors

A **universe construction** is a datatype of codes and a decoding function; a **generic program** is then ordinary recursion over codes. Norell's tutorial derives `map` and `fold` for every polynomial functor this way. **(real, Norell AFP 2008 §3.2)**

```agda
data Functor : Set1 where
  |Id| : Functor
  |K| : Set -> Functor
  _|+|_ : Functor -> Functor -> Functor
  _|x|_ : Functor -> Functor -> Functor

[_] : Functor -> Set -> Set
[ |Id| ] X = X
[ |K| A ] X = A
[ F |+| G ] X = [ F ] X ⊕ [ G ] X
[ F |x| G ] X = [ F ] X × [ G ] X

map : (F : Functor){X Y : Set} -> (X -> Y) -> [ F ] X -> [ F ] Y
map |Id| f x = f x
map (|K| A) f c = c
map (F |+| G) f (inl x) = inl (map F f x)
map (F |+| G) f (inr y) = inr (map G f y)
map (F |x| G) f (x , y) = map F f x , map G f y

data µ_ (F : Functor) : Set where
  <_> : [ F ] (µ F) -> µ F
```

The tutorial also shows the cost: the obvious `fold F ϕ < x > = ϕ (map F (fold F ϕ) x)` "does not pass the termination checker since the recursive call to fold is passed to the higher order function map", so `map` and `fold` must be fused by hand.

### Overloading by codes

Before instance arguments existed, Norell showed overloading as a universe whose decoding is injective enough for unification to find the code. **(real, Norell AFP 2008 §3.2)**

```agda
data Type : Set where
  bool : Type
  nat : Type
  list : Type -> Type
  pair : Type -> Type -> Type

El : Type -> Set
El nat = Nat
El bool = Bool
El (list a) = List (El a)
El (pair a b) = El a × El b

_==_ : {a : Type} -> El a -> El a -> Bool
_==_ {nat} zero zero = true
...
example1 : isTrue (2 + 2 == 4)
example1 = _
```

He lists "XML schemas as codes for the types of well-formed XML documents" and "a universe of tables in a relational database" as further uses; the tutorial's exercise defines `XML : Schema → Set`, which is the exact-tree typed DOM idea of [design.md §11.4](../../design.md#114-typed-dom) in 2008 form.

### Mapped types, literal types, derived structural types

Over codes, TypeScript's type operators are total functions with ordinary proofs. **(sketch)**

```agda
data Ty : Set where
  str nat : Ty
  opt : Ty → Ty
  enum : List String → Ty                  -- a literal union

El : Ty → Set
El str        = String
El nat        = Nat
El (opt t)    = Maybe (El t)
El (enum ks)  = Σ String (λ k → k ∈ ks)   -- a string together with a membership proof

Schema = List (String × Ty)
Row : Schema → Set
Row []            = ⊤
Row ((_ , t) ∷ s) = El t × Row s

Partial  : Schema → Schema                 -- mapped type
Partial  = map (λ (k , t) → k , opt t)

Pick : (ks : List String) → Schema → Schema   -- derived structural type
Pick ks = filter (λ (k , _) → k ∈? ks)

partial-length : ∀ s → length (Partial s) ≡ length s   -- provable by induction on s
```

Two gaps remain. The result `Row s` is a nested tuple, not a nominal record with field names, so dot-access needs an indexed family like Lean's `HasCol`. And there is no in-language path from a user's `record Bucket` to its `Schema`; that step needs reflection (§3) or the user writes the schema and derives the record. Descriptions in the style of "The gentle art of levitation" (codes for *all* inductive families, including the code type itself) are known Agda folklore but not in the standard library (unverified whether any maintained library ships them).

| | Codes (§2) | Reflection (§3) |
| --- | --- | --- |
| Works on user `record`s | no | yes |
| Result is nominal, dot-accessible | no | yes (generated `data`/`record`) |
| Provable properties | yes | no: generated once |
| Runs at | type-checking time, in the logic | type-checking time, in `TC` |

---

## 3. Reflection

### The reflected syntax

`Term`, `Sort`, `Pattern`, `Clause` and `Definition` are ordinary Agda datatypes bound to built-ins; variables are de Bruijn indices; every argument carries `ArgInfo` (visibility, relevance, quantity). **(real, manual "Reflection")**

```agda
data Term where
  var       : (x : Nat) (args : List (Arg Term)) → Term
  con       : (c : Name) (args : List (Arg Term)) → Term
  def       : (f : Name) (args : List (Arg Term)) → Term
  lam       : (v : Visibility) (t : Abs Term) → Term
  pat-lam   : (cs : List Clause) (args : List (Arg Term)) → Term
  pi        : (a : Arg Type) (b : Abs Type) → Term
  agda-sort : (s : Sort) → Term
  lit       : (l : Literal) → Term
  meta      : (x : Meta) → List (Arg Term) → Term
  unknown   : Term -- Treated as '_' when unquoting.

data Definition : Set where
  function    : (cs : List Clause) → Definition
  data-type   : (pars : Nat) (cs : List Name) → Definition
  record-type : (c : Name) (fs : List (Arg Name)) → Definition
  data-cons   : (d : Name) (q : Quantity) → Definition
  axiom       : Definition
  prim-fun    : Definition
```

`quote x : Name` is a checked name literal usable in patterns (`isNat (quote Nat) = true`); `quoteTerm e : Term` reflects an elaborated term.

### The `TC` monad

`TC` is the type checker exposed as a monad. Its primitives include `unify`, `inferType`, `checkType`, `normalise`, `reduce`, `getContext`, `extendContext`, `quoteTC`/`unquoteTC`, `freshName`, `declareDef`, `declarePostulate`, `declareData`, `defineData`, `defineFun`, `getType`, `getDefinition`, `catchTC`, `blockTC` (suspend until metavariables are solved), `runSpeculative`, `noConstraints`, `getInstances`, `solveInstanceConstraints` (2.7), `workOnTypes` (enter erased mode, 2.7), `checkFromStringTC` (parse and check a string, 2.8), `pragmaCompile`/`pragmaForeign`, and `debugPrint`. Lean splits this into `MacroM`, `MetaM`, `TermElabM`, `TacticM` and `CommandElabM`; Agda has one monad.

### Macros

A **macro** is a function ending in `Term → TC ⊤` declared in a `macro` block; its `Term`/`Name` arguments are quoted automatically and the last argument is the hole to fill. **(real, manual)**

```agda
macro
    plus-to-times : Term → Term → TC ⊤
    plus-to-times (def (quote _+_) (a ∷ b ∷ [])) hole =
      unify hole (def (quote _*_) (a ∷ b ∷ []))
    plus-to-times v hole = unify hole v

thm : (a b : Nat) → plus-to-times (a + b) ≡ a * b
thm a b = refl

macro
  by-magic : Term → TC ⊤
  by-magic hole =
    bindTC (inferType hole) λ goal →
    unify hole (magic goal)
```

Macros cannot be recursive (call a recursive helper), and quoting a term with an unsolved hole blocks unless `--quote-metas` (2.9) is on. Macros are not hygienic in Lean's sense: they build de Bruijn terms against the current context, so capture is a de Bruijn-shifting problem the author must get right.

### Tactic arguments

An implicit argument can name a tactic to run when the caller omits it, which turns any argument into "proved by automation". **(real, manual)**

```agda
defaultTo : {A : Set} (x : A) → Term → TC ⊤
defaultTo x hole = bindTC (quoteTC x) (unify hole)

g : (x : Nat) {@(tactic defaultTo x) y : Nat} → Nat
g x {y} = x + y

test-g : g 4 ≡ 8
test-g = refl

record Bools : Set where
  constructor mkBools
  field fst : Bool
        @(tactic defaultTo fst) {snd} : Bool
```

Since 2.9 tactic arguments work in module telescopes. This is the closest Agda analogue to Lean's `by` blocks and auto-params.

### Declarations: `unquoteDecl` and `unquoteDef`

`unquoteDecl x = m` runs `m : TC ⊤` at declaration position and must declare and define `x`; `unquoteDef` defines an already-declared name and may sit in a mutual block; `unquoteDecl data D constructor c₁ … = m` generates a datatype. **(real, manual)**

```agda
mkId : (id-name : Name) → TC ⊤
mkId id-name = do
  ty ← quoteTC ({A : Set} (x : A) → A)
  declareDef (arg′ visible id-name) ty
  defId id-name

unquoteDecl id′ = mkId id′
```

Since 2.9 Agda checks that the metaprogram really defines every listed name.

### Deriving via reflection

There is no `deriving` clause in the language or standard library. Deriving is a library pattern: agda-prelude's `Tactic.Deriving.Eq` (Ulf Norell) reads a datatype with `getDefinition` and generates a decidable-equality function and an `Eq` instance. **(real, `UlfNorell/agda-prelude` `src/Tactic/Deriving/Eq.agda` and `test/DeriveEqTest.agda`)**

```agda
deriveEq : Name → Name → TC ⊤
deriveEq iname d =
  declareEqInstance iname d >>
  defineEqInstance  iname d

-- use site
data D (A : Set) (B : A → Set) : Set where
  c : (x : A) → B x → D A B

eqD : {A : Set} {B : A → Set} {{_ : Eq A}} {{_ : {x : A} → Eq (B x)}}
      (p q : D A B) → Dec (p ≡ q)
unquoteDef eqD = deriveEqDef eqD (quote D)

unquoteDecl EqTest = deriveEq EqTest (quote Test)
```

The output is a `Dec (p ≡ q)`, a proof-carrying decision, which the checker verifies like hand-written code; a buggy deriver produces a type error, not unsoundness. agda2hs takes a different route: `{-# COMPILE AGDA2HS iPlanetEq derive #-}` emits a Haskell `deriving` clause without generating Agda code ([runtime](runtime.md#agda2hs-a-common-sublanguage)).

### System calls at type-checking time

`execTC exe args stdin` runs an allow-listed executable (listed in `~/.agda/executables`) during checking, enabled only by `--allow-exec`, which `--safe` forbids. This is how Schmitty calls Z3 ([verification](verification.md#smt-via-schmitty)) and how a "type provider" (reading a spec file to declare types) would be written. **(real, manual)**

```agda
macro
  echo : List String → Term → TC ⊤
  echo args hole = do
    (exitCode , (stdOut , stdErr)) ← execTC "echo" args ""
    unify hole (lit (string stdOut))

_ : echo ("hello" ∷ "world" ∷ []) ≡ "hello world\n"
_ = refl
```

There is no general file IO in `TC`; reading a JSON spec means an external executable (e.g. `cat`) on the allow list, or `checkFromStringTC` on a string obtained that way. Like Lean, the build does not track such reads as dependencies (unverified for Agda beyond the absence of any documented mechanism).

### Proof by reflection

The standard library's ring solver reflects a goal into a polynomial syntax, normalises it, and closes it with a soundness lemma; the user sees one call. **(real, `agda-stdlib` `doc/README/Tactic/RingSolver.agda`)**

```agda
open import Data.Integer.Tactic.RingSolver

lemma₅ : ∀ x y → (x + y) ^ 2 ≡ x ^ 2 + 2 * x * y + y ^ 2
lemma₅ = solve-∀

lemma₆ : ∀ x y z → y ≡ z → x + y * 1 + 3 ≡ 2 + z + x + 1
lemma₆ x y z y≡z = begin
  x + y * 1 + 3 ≡⟨ solve (x ∷ y ∷ []) ⟩
  2 + y + x + 1 ≡⟨ cong (λ v → 2 + v + x + 1) y≡z ⟩
  2 + z + x + 1 ∎
  where open ≡-Reasoning
```

`primEraseEquality` can replace an expensive reflective proof by `refl` once both sides are definitionally equal, which keeps generated proof terms small.

---

## 4. Syntax as a DSL tool

Agda's grammar is fixed; DSLs are built from names.

| Mechanism | What it does | Limit |
| --- | --- | --- |
| Mixfix names | `if_then_else_`, `_⊢_∈_`, `⟦_⟧`, sections | One name per notation; no binders |
| `syntax` | Notation that binds variables: `syntax Σ A (λ x → B) = [ x ∈ A ] × B` | Must be linear, fully applied, on non-operator names |
| Pattern synonyms | `pattern ss x = suc (suc x)`, usable on both sides; overloadable when same shape | Scope-checked but not type-checked |
| `do` and idiom brackets | Desugar to whatever `_>>=_`, `_>>_`, `pure`, `_<*>_`, `_<|>_` are in scope; qualified `M.do` since 2.9 | Before scope checking |
| `DISPLAY` pragma | Fold terms back for goals and errors | Not type-checked; can crash Agda |
| Literal overloading | `FROMNAT`, `FROMNEG`, `FROMSTRING` with instance constraints | Not in patterns; no float/char overloading |
| Literate files | `.lagda.md`, `.lagda.rst`, `.lagda.tex`, `.lagda.org`, `.lagda.typ`, `.lagda.tree` | — |

Equational reasoning is the flagship DSL, built from mixfix plus `syntax`. **(real, PLFA "Equality")**

```agda
module ≡-Reasoning {A : Set} where
  infix  1 begin_
  infixr 2 step-≡-∣ step-≡-⟩
  infix  3 _∎

  begin_ : ∀ {x y : A} → x ≡ y → x ≡ y
  begin x≡y  =  x≡y

  step-≡-⟩ : ∀ (x : A) {y z : A} → y ≡ z → x ≡ y → x ≡ z
  step-≡-⟩ x y≡z x≡y  =  trans x≡y y≡z

  syntax step-≡-⟩ x y≡z x≡y  =  x ≡⟨  x≡y ⟩ y≡z

  _∎ : ∀ (x : A) → x ≡ x
  x ∎  =  refl
```

The manual's `do` example is a correct-by-construction type checker: pattern binds such as `refl ← A =?= A₁` refine types inside the block, and a pattern synonym hides the proof. **(real, manual "Syntactic sugar")**

```agda
pattern _ofType_ x A = ok A x refl

infer Γ (app e e₁) = do
  s ofType A => B ← infer Γ e
    where _ ofType nat → typeError "numbers cannot be applied to arguments"
  t ofType A₁     ← infer Γ e₁
  refl            ← A =?= A₁
  pure (app s t ofType B)
```

A typed HTML or JSX literal would be written as constructor applications or mixfix operators (`div_ ⟦ … ⟧`); there is no way to add `<li>` tokens. Lean's `syntax`/`macro_rules`/`elab` tower and Idris 2's elaborator scripts plus `%runElab` go further (Idris 2 also lacks a user grammar).

---

## 5. Instance search, generalisation and pattern synonyms as computation

Instance arguments make search a small logic program ([type-system](type-system.md#instance-arguments-are-agdas-type-classes)); with constructor instances it proves membership and arithmetic facts, but with no backtracking by default and no output parameters it is weaker as a compute engine than Lean's tabled resolution, which is arguably the right weakness. `variable` generalisation (with hierarchical names such as `x.A.ℓ`) and pattern synonyms carry much of the boilerplate that other languages use macros for; the manual calls pattern synonyms "particularly useful for universe constructions".

---

## 6. `postulate`, `primitive`, `BUILTIN`

Three declaration forms connect Agda to the outside and to the checker.

```agda
postulate String : Set
{-# BUILTIN STRING String #-}          -- the checker learns literals and primitives

primitive
  primStringAppend : String → String → String

postulate
  putStrLn : String → IO ⊤
{-# COMPILE GHC putStrLn = Text.putStrLn #-}
{-# COMPILE JS  putStrLn = … #-}       -- per backend
```
**(real, abridged from manual "Built-ins" and "Compilers")**

A `postulate` is an axiom (forbidden by `--safe`); a `primitive` is implemented inside Agda with no definition the user can see; `BUILTIN` binds a user-declared type or function to a concept the checker knows (naturals, equality, `Σ`, `IO`, reflection types, sorts, sizes, cubical primitives). Built-in `NATPLUS` etc. are checked against their Agda definitions, so proofs about `_+_` use the definition while closed terms use GMP arithmetic. 2.9 fixed #8453, a proof of `⊥` because "the `SIGMA` builtin accepts types that are not Σ-types": binding a built-in is itself part of the trusted surface.

---

## 7. Runtime type and code reflection

None. Types, `Term`s and `Name`s exist only during type checking; compiled programs carry erased types as placeholders (or nothing), and there is no `typeOf`, no `Dynamic`, no access to a function's source or term at run time. `Name` values can be compiled (they are 64-bit word pairs), but nothing at run time can look them up. The nearest thing is staging by hand: a `STATIC` pragma normalises a definition before compilation (intended for "the interpreter of an embedded language"), and `checkFromStringTC` evaluates strings at check time only.

---

## 8. Limits

| Limit | Consequence |
| --- | --- |
| One monad, untyped `Term` | Metaprograms are easy to start, and ill-scoped de Bruijn terms are caught only when unquoted |
| No user grammar | DSLs are mixfix names; no JSX-like literal syntax |
| No compile-time IO except `execTC` | Type providers need allow-listed executables and leave `--safe` |
| Interpreted metaprograms | `TC` code runs in Agda's evaluator, not compiled; large reflective proofs are slow (no measured figures found) |
| `DISPLAY` and pattern synonyms not type-checked | "An ill-typed display form can make Agda crash with an internal error" |
| Breaking changes | 2.7 changed `data-cons`/`defineData` (quantity argument); 2.9 changed instance search and lambda inference under `--erasure` |

---

## 9. Scorecard

| Goal | Agda | Why |
| --- | --- | --- |
| Dependent types | **Strong** | Full inductive families, induction-recursion, universes, several equality theories |
| Mapped types | **Partial** | Total functions over codes (provable), or reflection over records (unprovable); no row types |
| Runtime type reflection | **None** | Types erased; no runtime type identity |
| Runtime code reflection | **None** (compile-time: **Strong**) | `Term`, `quoteTerm`, `TC` at check time; nothing in compiled code |
| Literal types | **Partial** | Singletons as Σ-types with `≡`; literal overloading with instance-checked constraints; no string literal types |
| Derived structural types | **Partial** | Library-level deriving via `unquoteDecl` (agda-prelude); generated code is kernel-checked but no deriving framework in core |

## Takeaways as options

| Option | Gives | Costs |
| --- | --- | --- |
| Codes + interpretation as the primary "type operator" mechanism | Mapped types with proofs, no macro system needed | Results are tuples, not named records; users learn the universe pattern |
| Reflection as one monad over the real checker (`TC`) | Small API; tactics, macros and deriving share it | Untyped terms; de Bruijn bookkeeping; no hygiene |
| Tactic-solved implicit arguments (`@(tactic t)`) | Proof obligations discharged at call sites without syntax | Hidden cost at every call |
| Allow-listed system calls at check time (`execTC`) | SMT, spec files, type providers | Not reproducible unless the build tracks the calls; outside `--safe` |
| Fixed grammar + mixfix + binding `syntax` | Predictable parser, readable maths notation | No custom literal syntax |

## Questions for us

- **Codes or reflection for mapped types?** Agda's codes are provable and its reflection is not; Lean's elaborators are the reverse of Agda in convenience. Could our `Reflect` produce *codes* (a `Schema` value) for a declared record, getting both?
- **One metaprogramming monad or a tower?** Agda's single `TC` is simple; Lean's `MacroM` separation keeps syntax sugar cheap and editor-safe.
- **Is a fixed grammar acceptable given typed JSX is a requirement?** Agda shows how far mixfix goes and where it stops.

## Sources

- Agda user manual (master, 2.10.0-dev), read in full: `language/reflection.lagda.rst`, `syntactic-sugar`, `syntax-declarations`, `pattern-synonyms`, `mixfix-operators`, `literal-overloading`, `generalization-of-declared-variables`, `instance-arguments`, `implicit-arguments` (tactic arguments), `built-ins`, `postulates`, `pragmas`, `positivity-checking`, `lexical-structure`, `tools/literate-programming.rst`: https://agda.readthedocs.io/en/latest/
- Release notes 2.7.0 (reflection breaking change, `workOnTypes`, `solveInstanceConstraints`), 2.8.0 (`checkFromStringTC`), 2.9.0 (`--quote-metas`, tactics in telescopes, `unquoteDecl` check, qualified `do`): `doc/release-notes/` in `agda/agda`
- Norell, *Dependently Typed Programming in Agda* (AFP 2008), §3.2 Universes (full section): https://www.cse.chalmers.se/~ulfn/papers/afp08/tutorial.pdf
- PLFA, `src/plfa/part1/Equality.lagda.md` (`≡-Reasoning`): https://github.com/plfa/plfa.github.io
- agda-prelude, `src/Tactic/Deriving/Eq.agda` (lines 395–423) and `test/DeriveEqTest.agda`: https://github.com/UlfNorell/agda-prelude
- agda-stdlib `doc/README/Tactic/RingSolver.agda`, `doc/README/Design/Decidability.agda`: https://github.com/agda/agda-stdlib
- agda2hs `docs/source/features.md` (derive pragma): https://github.com/agda/agda2hs
- Not read: "The gentle art of levitation" and other descriptions papers (mentioned as folklore only); van der Walt & Swierstra, "Engineering proof by reflection in Agda" (download failed).
