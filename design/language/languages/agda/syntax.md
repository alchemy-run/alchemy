# Agda: syntax

Describes Agda 2.9.0 (released 2026-11-13), with notes where master (2.10.0-dev, commit `153f16c`, 2026-12-16) differs. Checked against the [user manual](https://agda.readthedocs.io/en/latest/) (`doc/user-manual/` at that commit), the lexer [`Lexer.x`](https://github.com/agda/agda/blob/master/src/full/Agda/Syntax/Parser/Lexer.x), the grammar [`Parser.y`](https://github.com/agda/agda/blob/master/src/full/Agda/Syntax/Parser/Parser.y), the attribute table [`Attribute.hs`](https://github.com/agda/agda/blob/master/src/full/Agda/Syntax/Concrete/Attribute.hs) and the release notes for 2.7.0, 2.8.0 and 2.9.0.

Blocks are **(real)** when copied or lightly abridged from the manual or a named source file, **(sketch)** when composed for this page from documented forms. Back to [overview](overview.md). Semantics live on [type-system](type-system.md) and [metaprogramming](metaprogramming.md).

A note on scope: much of what looks like syntax in Agda code (`_+_`, `_≡_`, `_,_`, `Σ[ x ∈ A ] B`, `begin … ∎`, `if_then_else_`, `case_of_`) is ordinary library code built from mixfix names. This page marks such forms **(library)** and says where they come from.

---

## 1. Lexical structure

### Files and encoding

```text
Foo.agda                 -- plain source, UTF-8 (a leading BOM is ignored)
Foo.lagda / .lagda.tex   -- literate LaTeX: code inside \begin{code} … \end{code}
Foo.lagda.md             -- literate Markdown: code in ``` or ```agda blocks
Foo.lagda.rst            -- literate reStructuredText: code after ::
Foo.lagda.org            -- literate Org mode
Foo.lagda.typ            -- literate Typst (since 2.8)
Foo.lagda.tree           -- literate Forester (2.8–2.9)
A/B/C.agda               -- must contain `module A.B.C where`
```

### Comments, pragmas and holes

**(real, manual "Lexical structure")**

```agda
{- Here is a {- nested -}
   comment -}
s : String --line comment {-
s = "{- not a comment -}"

{-# OPTIONS --safe --without-K #-}     -- pragma: {-# NAME args #-}
x = {! f {!x!} 5 !}                    -- a hole with contents (nested holes allowed)
y = ?                                  -- an empty hole
```

There are no doc comments in the language; documentation is literate Agda or ordinary comments.

### Names

A **name** is name parts separated by single underscores; a **name part** is any run of non-whitespace Unicode except `_`, the special symbols `.;{}()@"`, and the keywords below, and may not start with `'`. A **qualified name** is names separated by `.`. **(real, manual)**

```text
valid:   data?   ::   if_then_else_   0b   _⊢_∈_   x=y   x₁   ℕ   ≡-Reasoning
invalid: data_?  foo__bar   _   a;b   [_.._]
```

Because almost any character sequence is a name, whitespace separates tokens: `1+2` is one name, `1 + 2` is an application of `_+_`. Naming is convention only: types and constructors are often capitalised or symbolic, but nothing is enforced. Subscripts and primes are part of names (`xs₁`, `+-assoc′`).

### Keywords (complete, from `Lexer.x`)

```text
reserved (cannot be a name part):
  =  |  ->  →  :  ?  \  λ  ∀  ..  ...  ←  <-
  abstract  coinductive  constructor  data  do  eta-equality  field  forall
  hiding  import  in  inductive  infix  infixl  infixr  instance  interleaved
  let  macro  module  mutual  no-eta-equality  opaque  open  overlap  pattern
  postulate  primitive  private  public  quote  quoteTerm  record  renaming
  rewrite  syntax  tactic  unfolding  unquote  unquoteDecl  unquoteDef  using
  variable  where  with

contextual:
  to            reserved only inside a renaming (…) directive
  as            special only in `import M as N`
  codata        still lexed as a keyword, but removed from the grammar since 2.6.1

pragma names (only inside {-# … #-}):
  BUILTIN CATCHALL COMPILE DISPLAY ETA_EQUALITY FOREIGN INCOHERENT INJECTIVE
  INJECTIVE_FOR_INFERENCE INLINE NOINLINE NON_COVERING NON_TERMINATING
  NO_POSITIVITY_CHECK NO_TERMINATION_CHECK NO_UNIVERSE_CHECK NOT_PROJECTION_LIKE
  OPTIONS OVERLAPPABLE OVERLAPPING OVERLAPS POLARITY REWRITE STATIC TERMINATING
  WARNING_ON_IMPORT WARNING_ON_USAGE
  (also lexed but undocumented/internal: ETA (removed 2.9), IMPOSSIBLE, LINE, MEASURE)
```

Names such as `Set`, `Prop`, `Setω`, `SSet`, `Level` are not keywords: they are bound by `Agda.Primitive`, which every module imports implicitly unless `--no-import-sorts` is given.

### Special symbols and Unicode/ASCII pairs

```text
.  ;  {  }  (  )  @  "  '  _       special symbols
{{ }}   ⦃ ⦄                         instance braces (mixing ASCII and Unicode is an error since 2.9)
(| |)   ⦇ ⦈    (|)  ⦇⦈             idiom brackets, empty idiom bracket
->  →     \  λ     forall  ∀     <-  ←
{! !}                               hole
```

### Layout

Agda is layout-sensitive like Haskell, but layout is mandatory: explicit `{ ; }` cannot replace indentation. A block starts after one of these keywords, and the first token after it sets the block's column. **(real, manual)**

```text
layout keywords: abstract constructor do field instance let macro mutual opaque
                 postulate primitive private variable where
```

```agda
data Nat : Set where -- starts a layout block
    -- comments are not tokens
  zero : Nat      -- statement 1
  suc  : Nat →    -- statement 2
         Nat      -- also statement 2

one : Nat -- outside the layout block
one = suc zero

module Example where
NotIndented : Set₁         -- top-level module contents need not be indented
NotIndented = Set
```

Semicolons appear only inside braces that are not layout: record expressions (`record { a = 1; b = 2 }`), pattern lambdas (`λ { p → e ; q → e′ }`), `using (a; b)` lists, and between declarations on one line inside a layout block (`field fst : A; snd : B`, `inductive; no-eta-equality`).

---

## 2. Literals

Four kinds: natural-number, float, character, string. **(real, manual "Lexical structure")**

```agda
123   0xF0F080   0b11001001   1_000_000_000   0b01001000_01001001   -- naturals
-42   -0xF                                    -- negative: only via FROMNEG overloading
1.0   -5.0e+12   1.01e-16   4.2E9   50e3      -- floats (IEEE binary64, one NaN)
'A'   '∀'   '\x2200'   '\ESC'   '\32'   '\n'   '\''   '"'          -- chars
"Привет \"мир\"\n"                            -- string
```

```text
float    ::= [-] decimal . decimal [exponent] | [-] decimal exponent
exponent ::= (e | E) [+ | -] decimal
escapes  ::= \a \b \t \n \v \f \\ \' \"  \NUL \SOH … \DEL  \<decimal>  \x<hex>   (up to 0x10ffff)
```

There are no multi-line, raw or interpolated strings, no byte strings, no regex, no ranges and no unit/duration literals. Booleans, unit, lists, tuples and records have no literal syntax of their own: they are constructors.

```agda
true   false                    -- constructors of Bool (Agda.Builtin.Bool)
tt                              -- the element of ⊤ (Agda.Builtin.Unit)
[]   1 ∷ 2 ∷ 3 ∷ []             -- List (Agda.Builtin.List, infixr 5 _∷_)
(1 , "one")                     -- Σ / × pair (Agda.Builtin.Sigma, infixr 4 _,_)
record { fst = 1 ; snd = 2 }    -- record expression (§6)
```

**Literal overloading.** Naturals, negative integers and strings desugar to `fromNat n`, `fromNeg n`, `fromString s` when bound by `BUILTIN FROMNAT`/`FROMNEG`/`FROMSTRING`; each takes an instance-solved side condition. Floats and characters cannot be overloaded, and overloaded literals do not work in patterns. **(real, manual "Literal overloading")**

```agda
record Number {a} (A : Set a) : Set (lsuc a) where
  field
    Constraint : Nat → Set a
    fromNat : (n : Nat) {{_ : Constraint n}} → A
open Number {{...}} public using (fromNat)
{-# BUILTIN FROMNAT fromNat #-}

test : Fin 5
test = 3                        -- Constraint 3 reduces to ⊤, solved silently
```

**Name literals** (reflection): `quote f : Name`, usable in patterns. **Term literals**: `quoteTerm e : Term` (§14).

---

## 3. Bindings and declarations

All bindings are immutable; there is no mutable variable syntax.

```agda
-- (sketch) top-level definitions: a type signature, then clauses
answer : Nat
answer = 42

_ : answer ≡ 42                 -- `_` as the name: an anonymous, checked definition
_ = refl

x y z : Nat                     -- several names sharing one signature (then define each)
```

```agda
-- (real, manual "let and where") let: an abbreviation, no recursion, no data matching
f : Nat
f = let h : Nat → Nat
        h m = suc (suc m)
    in  h zero + h (suc zero)

g : Nat
g = let h : Nat × Nat → Nat
        h (x , y) = x + y           -- record patterns are allowed in let (since 2.8: any lambda-style pattern)
     in h (1 , 2)

sum-let : Pair Nat Nat → Nat
sum-let p = let (x , y) = p in x + y   -- destructuring an η-record

u = let z = x + y
        open M z                    -- let can open a module locally
    in  …
```

```agda
-- (real, manual) where: attached to a clause, may recurse and pattern-match
reverse : {A : Set} → List A → List A
reverse {A} xs = rev-append xs []
  where
  rev-append : List A → List A → List A
  rev-append [] ys = ys
  rev-append (x ∷ xs) ys = rev-append xs (x ∷ ys)

reverse′ : {A : Set} → List A → List A
reverse′ {A} xs = rev-append xs []
  module Rev where                  -- a named where-module: Rev.rev-append is visible outside
  rev-append : List A → List A → List A
  …
```

```agda
-- (real, 2.9 release notes) modality annotations on let and where bindings (since 2.9)
split : {A B C : Set} (@0 p : A × B) (k : @0 A → @0 B → C) → C
split p k = let @0 (x , y) = q in k x y
  where
  @0 q = p
```

Scoping: later `let` bindings see earlier ones; a `where` block sees the clause's pattern variables but not the names bound only in the type signature (hence the `{A}` above). Shadowing of local variables is allowed; since 2.10-dev the `ShadowingInTelescope` warning is on by default. Two top-level definitions of the same name in one module are an error (`ClashingDefinition`); importing two is fine until the ambiguous name is used.

**Generalised variables.** Declared once, implicitly bound wherever they occur free in a signature. **(real, manual "Generalization of declared variables")**

```agda
variable
  ℓ : Level
  A : Set ℓ
  x : A

refl′ : x ≡ x
refl′ = refl
-- means  refl′ : {x.A.ℓ : Level} {x.A : Set x.A.ℓ} {x : x.A} → x ≡ x
```

**Postulates** declare names without definitions (axioms; refused by `--safe`). **(real, manual)**

```agda
postulate
  A B    : Set
  a      : A
  isAProp : ∀ (a′ : A) → a ≡ a′
```

---

## 4. Functions

### Definition by clauses

```agda
-- (real, manual "Function definitions")
not : Bool → Bool
not true  = false
not false = true

_+_ : Nat → Nat → Nat               -- a mixfix name: clauses use the operator form
zero  + m = m
suc n + m = suc (n + m)

(f ∘ g) x = f (g x)                 -- an operator applied to more arguments than it has holes
```

Every clause gives the full left-hand side; there is no `case` keyword and no `if` keyword (§8).

### Parameters and arguments

```agda
-- (sketch) explicit, implicit, instance, named, and modal parameters
id : {A : Set} → A → A                    -- {A : Set}: implicit, solved by unification
id x = x

id′ : ∀ {A} → A → A                       -- ∀ lets the type be omitted
_ = id {Nat} 3                            -- give an implicit positionally
_ = id {A = Nat} 3                        -- … or by name

subst : {A : Set} (C : A → Set) {x y : A} → x ≡ y → C x → C y
_ = subst C {y = e}                       -- skip earlier implicits, name a later one

show′ : {A : Set} {{_ : Show A}} → A → String   -- instance argument (also ⦃ ⦄)
_ = show′ {{showNat}} 3                    -- pass an instance explicitly

div : (m n : Nat) .(nz : NonZero n) → Nat  -- irrelevant argument (dot)
len : ∀ {@0 n} → Vec A n → Nat            -- erased argument (§12)

g : (x : Nat) {@(tactic defaultTo x) y : Nat} → Nat   -- tactic argument: filled by a metaprogram
g x {y} = x + y
```

There are no default values, optional parameters or variadic functions; defaults are tactic arguments, and arity-generic functions compute their type by recursion on a number.

```agda
-- (real, manual "Telescopes") binding variables in a function type
f  : (A : Set) (n : Nat) (u v : Vec A n) → Vec A n     -- (x y : A) shares a type
f′ : ∀ A n (v : Vec A n) → Nat                         -- untyped binders after ∀
g  : (x : Nat) (let y = x + x) (v : Vec Nat y) → Nat  -- a let inside a telescope
proj₂ : ((a , _) : Σ A B) → B a                       -- an irrefutable record pattern as a binder
eta : (p@(a , b) : Σ A B) → p ≡ (a , b)              -- with an as-pattern
```

### Lambdas

```agda
-- (real, manual "Lambda abstraction")
myFun = \ x → x + x                         -- \ or λ; -> or →
example₁ = \ (A : Set)(x : A) → x           -- typed binders
implicit-lambda = λ {A : Set} (x : A) → x
instance-lambda = λ (A : Set) {{monoid-A : Monoid A}} → mempty
succeeds = λ (@ω x) → x + x                 -- under --erasure, inferred lambdas need @0/@ω (2.9)

and : Bool → Bool → Bool                    -- pattern lambda, braces form
and = λ { true x → x ; false _ → false }

eq : Bool → Bool → Bool                     -- pattern lambda, where form
eq = λ where
  true  true  → true
  false false → true
  _ _ → false

swap′ : {A B : Set} → A × B → B × A         -- copatterns in a pattern lambda
swap′ = λ where
  (a , b) .fst → b
  (a , b) .snd → a

absurd-lambda : 0 ≡ 1 → ⊥                   -- absurd lambda
absurd-lambda = λ ()
absurd-lambda-list = λ x xs ()              -- arguments before the absurd one
```

Pattern lambdas cannot contain `where` or `with`, and are generative (two identical ones are not definitionally equal).

### Application, sections, partial application, pipelines

```agda
-- (sketch)
f a b                       -- application: juxtaposition, left-associative, curried
f a                         -- partial application is just fewer arguments
_+_ 1 2                     -- an operator used prefix, by its full name
(_+ 1)   (1 +_)             -- sections: leave holes as underscores
(if_then y else z) x        -- section of a mixfix operator (manual "Mixfix operators")
xs |> map suc |> sum        -- pipeline: library operator _|>_ (Function.Base, infixl 0)
f $ g $ x                   -- application operator: library _$_ (infixr -1)
(f ∘ g) x                   -- composition: library _∘_ (infixr 9)
```

### Recursion forms

```agda
-- (real, manual "Termination checking") structural and lexicographic recursion
ack : Nat → Nat → Nat
ack zero    m       = suc m
ack (suc n) zero    = ack n (suc zero)
ack (suc n) (suc m) = ack n (ack (suc n) m)

-- (real, manual "Mutual recursion") interleaved mutual block
interleaved mutual
  even : Nat → Bool
  odd  : Nat → Bool
  even zero = true
  odd  zero = false
  even (suc n) = odd n
  odd  (suc n) = even n

-- forward declarations: signatures first, then definitions (the block is inferred)
data Vec (A : Set) : Nat → Set        -- note: no `where`
data Vec A where                      -- note: no type signature
  []   : Vec A zero
  _::_ : {n : Nat} → A → Vec A n → Vec A (suc n)

mutual                                 -- old-style mutual block, still accepted
  f : Nat → Nat
  f = …
```

Well-founded recursion is a library pattern over `Acc` (`Induction.WellFounded` in the standard library); corecursion is by copatterns (§6, §17).

---

## 5. Types

### Annotations and the absence of an ascription expression

Types appear in signatures (`x : A`), telescopes and binders. There is no expression-level ascription `(e : A)`; the standard library provides `_∋_` (`A ∋ e`) and `the A e`. **(library, `Function.Base`)**

### Function types

```agda
-- (real, manual "Function types")
Nat → Nat → Nat                               -- non-dependent; → is right-associative
(A : Set) → (n : Nat) → Vec A n → Vec A n     -- dependent (Π)
(A : Set) (n : Nat) (u v : Vec A n) → Vec A n -- arrows between binders may be omitted
∀ (x : A) → C     ∀ x → C     ∀ x y → C       -- forall/∀: binder types may be omitted
{A : Set} → A → A                             -- implicit Π
{{_ : Eq A}} → A → A → Bool                   -- instance Π
.(p : P) → A    @0 (n : Nat) → A    (@0 n : Nat) → A   -- modal domains
```

### Sorts and universes

```agda
-- (sketch, from manual "Universe levels" and "Sort system")
Set   Set₀   Set₁   Set1   Set₂         -- Set = Set₀; Set1 is the ASCII spelling of Set₁
Set ℓ                                   -- ℓ : Level
Setω   Setω₁   Setω1                    -- the non-polymorphic hierarchy above all Set ℓ
Prop   Prop ℓ   Propω                   -- with --prop: definitionally proof-irrelevant
SSet   SSet ℓ   SSetω                   -- with --two-level: strict (outer) types
Level   lzero   lsuc ℓ   ℓ₁ ⊔ ℓ₂        -- levels (Agda.Primitive; _⊔_ is infixl 6)
LevelUniv   SizeUniv   IUniv   LockUniv  -- special sorts (--level-universe, sizes, Cubical interval, ticks)

data List {n : Level} (A : Set n) : Set n where …          -- (real) level-polymorphic
data _×_ {n m : Level} (A : Set n) (B : Set m) : Set (n ⊔ m) where …
```

### Primitive and built-in types

No type is primitive in the grammar; built-in types are ordinary declarations bound with `BUILTIN` pragmas (§14) and shipped as `Agda.Builtin.*` modules.

```agda
-- (sketch) the built-in modules
open import Agda.Builtin.Nat      -- Nat, zero, suc, _+_ _-_ _*_ _==_ _<_ div-helper mod-helper
open import Agda.Builtin.Int      -- Int, pos, negsuc
open import Agda.Builtin.Word     -- Word64, primWord64ToNat, primWord64FromNat
open import Agda.Builtin.Float    -- Float, primFloatPlus, …
open import Agda.Builtin.Char     -- Char, primCharToNat, …
open import Agda.Builtin.String   -- String, primStringAppend, primStringToList, …
open import Agda.Builtin.Bool     -- Bool, true, false
open import Agda.Builtin.Unit     -- ⊤, tt
open import Agda.Builtin.List     -- List, [], _∷_
open import Agda.Builtin.Maybe    -- Maybe, nothing, just
open import Agda.Builtin.Sigma    -- Σ, _,_, fst, snd
open import Agda.Builtin.Equality -- _≡_, refl
open import Agda.Builtin.IO       -- IO
open import Agda.Builtin.Size     -- Size, Size<_, ↑_, ∞, _⊔ˢ_ (with --sized-types)
```

### Records, tuples, sums, optionals

```agda
-- (sketch) all are user/library declarations
A × B                    -- non-dependent pair: library (Data.Product), infixr 2
Σ A (λ x → B x)          -- dependent pair: Agda.Builtin.Sigma
Σ[ x ∈ A ] B x           -- binding notation: library `syntax` for Σ (Data.Product)
∃[ x ] B x               -- exists: library `syntax`
A ⊎ B                    -- binary sum: library (Data.Sum), infixr 1
Maybe A                  -- optional: Agda.Builtin.Maybe / Data.Maybe
⊤   ⊥                    -- unit and empty types (Data.Unit, Data.Empty)
¬ A                      -- negation A → ⊥ (Relation.Nullary), infix 3
```

There are no union or intersection types, no literal types, no structural records and no subtyping (except optional cumulativity between universes, `--cumulativity`). A literal type is written as a Σ-type with an equality proof (see [type-system](type-system.md#13-mapped-literal-and-derived-structural-types-as-dependent-types)).

### Aliases, newtypes, generics, kinds

```agda
-- (sketch)
Context : Set
Context = List Type        -- an alias is a definition returning a type; it unfolds

Context′ = List Type       -- the signature can be omitted when inferable

record Meters : Set where  -- a "newtype": a one-field record (η-equal, compiled to a newtype)
  constructor meters
  field value : Nat

-- Generics are ordinary Π over Set; constraints are instance arguments;
-- kinds are just types of types (Set → Set : Set₁).
fmap : {F : Set → Set} {{_ : Functor F}} {A B : Set} → (A → B) → F A → F B
```

### Type-level operators

Any function can compute a type. Equality `_≡_` (infix 4) is a type; `Dec`, `T`, `True` turn Booleans into types. **(real, Norell AFP 2008 §3.2)**

```agda
isTrue : Bool -> Set
isTrue true = True
isTrue false = False

postulate _div_ : Nat -> (m : Nat){p : isTrue (nonZero m)} -> Nat
three = 16 div 5          -- the implicit proof is ⊤ after evaluation, so it is solved
```

---

## 6. Data type declarations

### Inductive types and families

```agda
-- (real, manual "Data types")
data Bool : Set where
  true false : Bool                         -- several constructors share a signature

data Vector (A : Set) : Nat → Set where     -- A: parameter (before :), Nat: index (after :)
  []  : Vector A zero
  _∷_ : {n : Nat} → A → Vector A n → Vector A (suc n)

data D' A n (v : Vec A n) : Set where       -- parameter types may be omitted (= _)

data ⊥ : Set where                          -- no constructors

data @0 D : Set where                       -- an erased datatype (--erasure)
  c : D

data D₂ : Set where
  always : D₂
  @0 compile-time-only : D₂                 -- an erased constructor
```

```agda
-- (real, manual "Mutual recursion") constructors in several blocks inside interleaved mutual
interleaved mutual
  data U : Set
  El : U → Set
  data U where `Nat : U
  El `Nat = Nat
  data _ where                              -- `_`: add constructors to the data type in scope
    _`×_ : (A B : U) → U
  El (A `× B) = El A × El B
```

GADTs are inductive families. Induction-recursion and induction-induction use forward declarations or `interleaved mutual`. Higher inductive types are `data` with path constructors under `--cubical` (§17). Positivity can be switched off per declaration with `{-# NO_POSITIVITY_CHECK #-}` (unsafe), and `{-# POLARITY #-}` declares variance for postulates (unsafe).

### Records

```agda
-- (real, manual "Record types") the general form
record <recordname> <parameters> : Set <level> where
  <directives>                    -- eta-equality | no-eta-equality | pattern | inductive | coinductive
  constructor <constructorname>   -- optional
  field
    <fieldname1> : <type1>
    <fieldname2> : <type2>        -- later field types may depend on earlier fields
  <declarations>                  -- extra definitions in the record module
```

```agda
-- (real, manual) declaring, building, projecting, updating
record Pair (A B : Set) : Set where
  constructor _,_
  field
    fst : A
    snd : B

p23 = record { fst = 2; snd = 3 }       -- record expression
p45 = 4 , 5                             -- named constructor
a45 = Anon.constructor 4 5              -- unnamed constructor (since 2.8: R.constructor)
Pair.fst p34 = 3                        -- definition by prefix copatterns
p56 .Pair.fst = 5                       -- … or postfix copatterns
p78 = λ where                           -- copatterns in a pattern lambda
  .Pair.fst → 7
  .Pair.snd → 8
r   = record { M; z = 3 }               -- fields taken from module M
r2 a = record { M hiding (y); M2 a renaming (w to y) }

sum-prefix  p = Pair.fst p + Pair.snd p -- prefix projection
sum-postfix p = p .Pair.fst + p .Pair.snd   -- postfix projection
swap p = snd , fst where open Pair p    -- open the record module on a value

new  = record old { a = 0; c = 5 }      -- record update
new′ = record { MyRecord old; a = 0; c = 5 }

record VList : Set where                -- an implicit field
  field
    {length} : Nat
    vec      : Vec Nat length
```

```agda
-- (real, manual) recursive records
record Tree (A : Set) : Set where
  inductive
  constructor tree
  field
    elem     : A
    subtrees : List (Tree A)

record Stream (A : Set) : Set where
  coinductive
  constructor _::_
  field
    head : A
    tail : Stream A

record HereditaryList : Set where
  inductive
  no-eta-equality
  pattern                               -- allow matching despite no η
  field sublists : List HereditaryList

{-# ETA_EQUALITY #-}                    -- force η on a record Agda flags as unguarded (2.9)
record NonEmptyTuple (A : Set) (n : Nat) : Set where …
```

### Type classes as records, and instances

```agda
-- (real, manual "Instance arguments" / "Record types")
record Eq (A : Set) : Set where
  field _==_ : A → A → Bool
open Eq ⦃ ... ⦄                          -- fields as overloaded functions

record Ord (A : Set) : Set where
  field
    _<_             : A → A → Bool
    overlap ⦃ eqA ⦄ : Eq A             -- a superclass field; `overlap` permits overlapping supers
open Ord ⦃ ... ⦄ hiding (eqA)

record Ex2 (A : Set) : Set where
  field
    instance ⦃ both ⦄ : Ex1 A          -- an instance projection that is also a superclass field

instance
  ListMonoid : ∀ {a} {A : Set a} → Monoid (List A)
  mempty {{ListMonoid}} = []            -- instance defined by copatterns with instance-argument syntax
  _<>_   {{ListMonoid}} xs ys = xs ++ ys

  EqNat : Eq Nat
  EqNat ._==_ = Agda.Builtin.Nat._==_    -- … or with postfix copatterns

sum xs = let instance                   -- a local instance
               NatMonoid : Monoid Nat
               NatMonoid = record { mempty = 0; _<>_ = _+_ }
         in mconcat xs

data _≡_ {a} {A : Set a} (x : A) : A → Set a where
  instance refl : x ≡ x                 -- a constructor usable by instance search

postulate instance showNat : Show Nat   -- an instance postulate

{-# OVERLAPPABLE pretty-show #-}        -- per-instance overlap: OVERLAPPABLE | OVERLAPPING | OVERLAPS | INCOHERENT
```

### Modules as structure

Every `data` and `record` declaration also defines a module of the same name (constructors or projections inside), and parameterised modules play the role of functors (§13). There are no objects, classes with inheritance, or `deriving` clauses; deriving is done by reflection libraries (§14) or the agda2hs pragma `{-# COMPILE AGDA2HS Pair newtype deriving ( Show, Eq ) #-}`.

---

## 7. Patterns

```agda
-- (sketch) every pattern form on a left-hand side
f zero            = …            -- constructor
f (suc n)         = …            -- constructor with argument (parentheses required)
f _               = …            -- wildcard
f x               = …            -- variable
f 0               = …            -- literal (built-in Nat/String/Char/Float literals only; not overloaded ones)
f (x , y)         = …            -- constructor of an inductive record / Σ
f record { fst = x ; snd = y } = …   -- record pattern by field name
f record{}        = …            -- record pattern binding nothing (brings superclass fields into scope)
f xs@(x ∷ xs₁)    = …            -- as-pattern (manual "Function definitions")
f {n = k} v       = …            -- named implicit pattern
f {k} v           = …            -- positional implicit pattern
f ⦃ eqA ⦄ x       = …            -- instance pattern
f .(m * m) (sq m) = …            -- dot pattern: value forced by unification
f ()              -- absurd pattern: no right-hand side
f {()} x          -- absurd pattern in an implicit position
f (c {x})         = …            -- pun: with --hidden-argument-puns, {x} means {x = x}
p .fst            = …            -- copattern: postfix projection
fst p             = …            -- copattern: prefix projection
f (loop i)        = …            -- Cubical: path constructor applied to an interval variable
f i (i = i0)      = …            -- Cubical: a face pattern (for Partial elements)
```

```agda
-- (real, manual "Pattern synonyms") usable on both sides; scope-checked, not type-checked
pattern z    = zero
pattern ss x = suc (suc x)

f : Nat → Nat
f z       = z
f (suc z) = ss z
f (ss n)  = n

pattern [] = lnil                 -- overloaded synonyms must have the same shape
pattern [] = vnil

pattern p {{d}} = c {{d}}         -- exposing an existing instance argument (2.7)
```

Overlapping clauses are allowed and tried top to bottom; with `--exact-split`, a clause that does not hold definitionally must be marked `{-# CATCHALL #-}`. **(real, manual)**

```agda
eq zero    zero    = true
eq (suc m) (suc n) = eq m n
{-# CATCHALL #-}
eq _       _       = false
```

There are no or-patterns, guards, view patterns, range patterns or type-test patterns. Guards and views are written with `with` (§8); `with p ← e` and `using p ← e` bind irrefutable patterns on the left.

---

## 8. Expressions and control flow

### Conditionals and case analysis

```agda
-- (sketch) no if/case keywords; all of these are library functions or definitions
if_then_else_ : {A : Set} → Bool → A → A → A     -- Data.Bool, infix 0
if true  then x else y = x
if false then x else y = y

case xs of λ where                             -- Function.Base: case_of_ (infix 0)
  []      → 0
  (x ∷ _) → x

case_returning_of_ / case_return_of_            -- dependent variants (Function.Base)
```

### `with`: matching on an intermediate value

```agda
-- (real, manual "With-abstraction")
filter : {A : Set} → (A → Bool) → List A → List A
filter p [] = []
filter p (x ∷ xs) with p x
...                  | true  = x ∷ filter p xs   -- ... repeats the parent left-hand side
...                  | false = filter p xs

compare x y with x < y | y < x                   -- several scrutinees separated by |
...            | true  | _     = less
...            | _     | true  = greater
...            | false | false = equal

compare x y with x < y                           -- nested with: ... binds to the closest
...            | false with y < x
...                       | false = equal
...                       | true  = greater
compare x y    | true = less                     -- outer case: write the full lhs

filter-filter p (x ∷ xs) with p x in eq          -- remember the equation p x ≡ v as eq
... | false = filter-filter p xs
... | true rewrite eq = cong (x ∷_) (filter-filter p xs)

double m with n ← m + m in eq = m , n , eq      -- name the result and keep the equation

f $ x with .{f} | .(f x) | .{{x}}                -- hidden/irrelevant/instance with-abstractions
... | y = recompute y
```

```agda
-- (real, manual) rewrite = with-abstraction over an equation, then match on refl
thm : (a b : Nat) → P (a + b) → P (b + a)
thm a b t rewrite plus-commute a b = t
-- f ps rewrite eq = v   ⟶   f ps with lhs | eq
--                           ...    | .rhs | refl = v

thm₁ a b t rewrite plus-commute a b with isEven a   -- with after rewrite
...
```

```agda
-- (real, manual) irrefutable left-hand-side bindings
pred-correct n pr with suc p ← n = refl                          -- pattern-matching with
splitAt (suc m) (x ∷ xs) with (ys , zs) ← splitAt m xs = (x ∷ ys , zs)
splitAt (suc m) (x ∷ xs) using (ys , zs) ← splitAt m xs = (x ∷ ys , zs)   -- no abstraction (2.7)
contrived m xs p q using (ys , zs) ← splitAt m xs
                   with p ys
... | true = true
... | false with q zs
...   | true  = false
...   | false = true
```

Since 2.9 a clause with `with`, `rewrite` or `with p ← e` may not carry a named `where` module (`NamedWhereModuleUnderWith`).

### Loops, blocks, early exit

There are no loops, statements, `return`, `break` or `continue`. Iteration is recursion (structural, or corecursion for infinite processes); a "block" is a `let … in` or a `do` block; early exit is a monad (`Maybe`, `Either`) or a pattern-bind failure branch in `do`.

### `do` notation and idiom brackets

```text
do-stmt    ::= pat ← expr [where lam-clauses]
             | let decls
             | expr
lam-clause ::= pat → expr
```

**(real, manual "Syntactic sugar")**

```agda
filter : {A : Set} → (A → Bool) → List A → List A
filter p xs = do
  x    ← xs
  true ← p x ∷ []
    where false → []           -- the other cases of a refutable pattern bind
  x ∷ []

pure-do n = do                 -- with no binds, do is sugar for let
  let p2 m = m * m
      p4 m = p2 (p2 m)
  p4 n

qualified-example = Add.do     -- qualified do: _>>=_ and _>>_ come from module Add (2.9)
  1
  2
  3
```

```text
do x ← m ; m'            ⟶  m >>= λ x → m'
do p ← m where pᵢ → mᵢ ; m'  ⟶  m >>= λ where p → m' ; pᵢ → mᵢ
do () ← m                ⟶  m >>= λ ()
do m ; m'                ⟶  m >> m'
do let ds ; m'           ⟶  let ds in m'
```

```agda
(| if a then b else c |)       -- idiom brackets: pure if_then_else_ <*> a <*> b <*> c
⦇ f x y ⦈                       -- Unicode spelling
(| e₁ a | e₂ b |)              -- alternatives combined with _<|>_
(|)    ⦇⦈                       -- empty: expands to `empty`
M.(| f x y z |)                -- qualified idiom brackets (2.9)
```

`do` and idiom brackets desugar before scope checking to whatever `_>>=_`, `_>>_`, `pure`, `_<*>_`, `_<|>_`, `empty` are in scope, so they work for any monad-shaped API.

### Comprehensions, ternaries

None. List comprehension is `do` over the list monad (as in `filter` above); a ternary is `if_then_else_`.

---

## 9. Operators

### Built-in precedence

Only two operators are fixed by the parser: application and `→`. **(real, manual "Mixfix operators")**

| Form | Precedence | Associativity |
| --- | --- | --- |
| application `f x` | +∞ (tightest) | left |
| user-defined operators | any number, may be negative or fractional; default 20 | `infixl`, `infixr` or `infix` (non-associative) |
| `→` (function type) | −∞ (loosest) | right |
| `λ`, `∀`, `let … in`, `do`, `λ where` | binders: extend as far right as possible | — |

### Fixity declarations

```agda
-- (real, manual)
infix  4 _≡_
infixl 6 _+_ _-_                       -- several names, one declaration
infixr 5 _∷_
infix 30 _and_
infixr 20 _⇒_
infix 6 -_                             -- prefix operator: use infixr or infix
infixl 8 _!                            -- postfix operator: use infixl or infix
open M renaming (_∙_ to infixl 10 _*_) -- change fixity while renaming (since 2.6.1)
module _ {A : Set} (_+_ : A → A → A) (let infixl 5 _+_; _+_ = _+_) where   -- fixity for a telescope operator
```

Fixity declarations may appear anywhere in the same scope as the name. Inner holes ignore precedence (`[_]`, `⟨_∣_⟩`, `begin_end` are closed operators and take no fixity; declaring one warns `FixityDeclarationForNonOperator`). Undeclared operators used ambiguously are a parse error: `Could not parse the application true ⇒ true ⇒ true`. Since 2.10-dev, `infixl` on a prefix operator warns `WrongAssociativity`.

### User-defined (mixfix) operators

```agda
-- (real, manual)
if_then_else_ : {A : Set} → Bool → A → A → A
_ = if_then_else_ x y z                -- full name, prefix
_ = if x then y else z                 -- operator form
_ = (if_then y else z) x               -- sections
_ = if x then_else_ y z

data _≡_ {A : Set} : (a b : A) → Set where   -- an infix type former
  refl : {a : A} → a ≡ a
```

```agda
-- (real, manual "Syntax declarations") binding notation for a non-operator name
syntax Σ A (λ x → B) = [ x ∈ A ] × B         -- x is bound in B but not in A
infix 5 Σ                                     -- fixity applies to the syntax
syntax id {A} x = x ∈ A                        -- may mention implicit arguments
-- rejected: syntax _==_ x y = x === y   (operator name)
-- rejected: syntax wrong x = x + x      (not linear)
```

### Conventional fixities (library)

Values from `Agda.Builtin.*` and `agda-stdlib` sources; they are declarations, not language rules. **(real)**

| Operators | Fixity | Source |
| --- | --- | --- |
| `_$_` | infixr −1 | Function.Base |
| `_\|>_`, `case_of_`, `if_then_else_` | infixl 0, infix 0, infix 0 | Function.Base, Data.Bool |
| `_⊎_`, `begin_` | infixr 1, infix 1 | Data.Sum, reasoning modules |
| `_×_`, `Σ[_∈_]_`, `_≡⟨_⟩_` | infixr 2, infix 2, infixr 2 | Data.Product, reasoning |
| `¬_`, `_∎` | infix 3 | Relation.Nullary, reasoning |
| `_≡_`, `_≢_`, `_≤_`, `_<_`, `_==_` | infix 4 | Builtin.Equality, Data.Nat |
| `_,_` | infixr 4 | Builtin.Sigma |
| `_∷_`, `_++_`, `_∨_` | infixr 5 | Builtin.List, Data.List, Data.Bool |
| `_+_`, `_-_`, `_⊔_` (levels and ℕ) | infixl 6 | Builtin.Nat, Primitive, Data.Nat |
| `_∧_` | infixr 6 | Data.Bool |
| `_*_`, `_/_`, `_%_` | infixl 7 | Builtin.Nat, Data.Nat |
| `_^_` | infixr 8 | Data.Nat |
| `_∘_` | infixr 9 | Function.Base |

There are no compound-assignment, bitwise or comparison operators in the language; all are library functions (`Data.Nat.Bitwise` etc.).

---

## 10. Errors

The language has no exceptions, `throw`, `try`, `finally` or `defer`. Failure is a value, impossibility is a type, and assertions are proofs.

```agda
-- (sketch)
safeDiv : Nat → Nat → Maybe Nat          -- failure as a value (Data.Maybe)
parse   : String → String ⊎ Expr          -- error message on the left (Data.Sum)
decide  : (n : Nat) → Dec (Even n)        -- yes p | no ¬p: a decision with its proof
                                           -- (stdlib patterns `yes`/`no`, Relation.Nullary)

⊥-elim : ∀ {w} {Whatever : Set w} → ⊥ → Whatever   -- ex falso (Data.Empty)
⊥-elim ()

head : ∀ {A n} → Vec A (suc n) → A        -- a precondition in the type instead of a runtime check
head (x ∷ _) = x

_ : 2 + 2 ≡ 4                              -- an assertion checked at compile time
_ = refl
```

`do` with a refutable pattern bind handles the failing cases in a `where` (§8). Host exceptions raised by FFI functions propagate through compiled code and can be caught only by importing a catching host function (see [effects](effects.md)).

---

## 11. Effects, async and concurrency

No effect declarations, handlers, `async`/`await`, generators, threads, channels or cancellation syntax exist. Effects are types:

```agda
-- (real, manual "Compilers") IO is a postulated type bound with BUILTIN IO
postulate putStrLn : String → IO ⊤
{-# COMPILE GHC putStrLn = Text.putStrLn #-}
main : IO ⊤
main = putStrLn "Hello, World!"

-- (real, agda-stdlib README/IO.agda) the standard library's coinductive IO
helloWorld : Main
helloWorld = run (putStrLn "Hello World!")

doHelloName : Main
doHelloName = run do
  putStrLn "What is your name?"
  name ← getLine
  sayHello name
```

Monads (`State`, `Reader`, `Writer`, error, continuation) are instance-argument records in `Effect.Monad.*`; `do` works with any of them. Concurrency (`forkIO`, `MVar`) is host code imported by `postulate` + `COMPILE GHC`. Divergence is marked per definition with `{-# NON_TERMINATING #-}` or `{-# TERMINATING #-}` (§14), not in types. Coinductive processes use `coinductive` records with copatterns or the musical `∞`/`♯_`/`♭` (§17).

---

## 12. Ownership and memory syntax

No ownership, borrowing, lifetimes, pointers, allocation or `unsafe` blocks: memory is the host's garbage collector. What exists is **modality annotations** on binders, definitions, fields, constructors and modules, written `@attr` (or the dot forms for relevance). The complete table from `Attribute.hs`:

```text
relevance:   .x  @irr  @irrelevant          irrelevant (never compared or evaluated)
             ..x  @shirr  @shape-irrelevant shape-irrelevant
             @relevant                      the default
quantity:    @0  @erased                    erased at run time (--erasure)
             @ω  @plenty                    unrestricted (the default)
             (@1 / @linear exist internally but are commented out of the parser: no linearity)
cohesion:    @♭  @flat                      crisp/flat modality (--cohesion)
             @♯  @sharp                     sharp modality (new in 2.9)
polarity:    @++ @+ @- @mixed @unused       variance (--polarity, since 2.8)
lock:        @tick  @lock                   guarded type theory ticks (--guarded)
rewrite:     @rewrite                       local rewrite rule on a module parameter (--local-rewriting, 2.9)
tactic:      @(tactic t)                    fill an omitted argument by running t (reflection)
```

```agda
-- (real, manual "Run-time irrelevance", "Irrelevance", "Polarity", "Flat")
data Vec (A : Set a) : @0 Nat → Set a where         -- erased index
  []  : Vec A 0
  _∷_ : ∀ {@0 n} → A → Vec A n → Vec A (suc n)

@0 spec : Nat → Nat                                 -- an erased definition
module @0 _ where …                                 -- an erased (here anonymous) module
module @0 N (@0 A : Set) = M A                      -- an erased module application

data SList (bound : Nat) : Set where
  scons : (head : Nat) → .(head ≤ bound) → (tail : SList head) → SList bound

record PNat : Set where
  field
    n    : Nat
    .p   : Parity n                                 -- irrelevant field
    @0 q : Parity (suc n)                           -- erased field

data Mu (F : @++ Set → Set) : Set where             -- strictly positive parameter
  fix : F (Mu F) → Mu F

counit : {@♭ l : Level} {@♭ A : Set l} → ♭ A → A    -- flat modality
```

Strictness control for compiled code is a primitive and flags, not syntax: `primForce x f` (`f $! x` in the standard library), `--ghc-strict`, `--ghc-strict-data`.

---

## 13. Modules and visibility

```agda
-- (real, manual "Module system")
module Main where                    -- a file's top module; name must match the path

  module B where                     -- a nested module (indentation)
    f : Nat → Nat
    f n = suc n

  ff x = B.f (B.f x)                 -- qualified access
  open B                             -- bring B's names into scope (never removes old names)
  ff₁ x = f (f x) where open B       -- open locally in a where block

import M                             -- load another file; names stay qualified (M.x)
import M as M′                       -- import under another name
open import M                        -- = import M; open M
open import Data.Nat using (ℕ; zero; suc) renaming (_+_ to _plus_)
open import Data.List hiding (map)
open A using (xs) renaming (ys to zs)
open A using (module M)              -- refer to a submodule
open M public                        -- re-export
open M renaming (_&_ to infixl 8 _+_; _^_ to infixl 10 _^_)   -- with new fixities

module Sort (A : Set)(_≤_ : A → A → Bool) where   -- a parameterised module (telescope)
  sort : List A → List A
  …
module SortNat = Sort Nat leqNat                  -- module application (instantiation)
open module SortNat′ = Sort Nat leqNat public     -- apply and open in one step
module _ (A : Set) where                          -- anonymous module: opened automatically
  f : A → A
module M1 (X : Set) (open M X) where              -- open inside a module telescope
module N ((x , y) : Nat × Bool) where             -- record pattern in a module telescope
```

### Visibility and abstraction blocks

```agda
-- (sketch, forms from the manual)
private
  helper : Nat → Nat                 -- not visible outside the module
  helper = suc

abstract
  ℤ′ : Set                           -- body hidden outside the block (like a postulate)
  ℤ′ = Nat × Nat

opaque                               -- body hidden except where unfolded (2.6.4+)
  ℤ : Set
  ℤ = Nat × Nat

opaque
  unfolding ℤ                        -- this block may see through ℤ
  distlℤ : …

instance …    postulate …    primitive …    macro …    variable …   mutual …
```

There is no `export` list: everything not `private` is public; there are no packages in the language (libraries are `.agda-lib` files, see [tooling](tooling.md#2-libraries-and-package-management)). Datatype and record declarations define same-named modules (`Nat.suc`, `Pair.fst`, `R.constructor`).

---

## 14. Metaprogramming syntax

### Pragmas

```agda
-- (real, manual "Pragmas" and pages linked from it)
{-# OPTIONS --without-K --safe #-}                  -- file-level options
{-# BUILTIN NATURAL Nat #-}                          -- bind a built-in (§5)
{-# BUILTIN REWRITE _≡_ #-}
{-# REWRITE +zero +suc #-}                           -- user rewrite rules (--rewriting)
{-# TERMINATING #-}  {-# NON_TERMINATING #-}  {-# NO_TERMINATION_CHECK #-}
{-# NON_COVERING #-}  {-# CATCHALL #-}
{-# NO_POSITIVITY_CHECK #-}  {-# NO_UNIVERSE_CHECK #-}  {-# POLARITY ∥_∥ ++ #-}   -- polarities: _ ++ + - *
{-# INLINE f #-}  {-# NOINLINE _∘_ #-}  {-# STATIC f #-}
{-# INJECTIVE Fin #-}  {-# INJECTIVE_FOR_INFERENCE reverse #-}
{-# NOT_PROJECTION_LIKE get-bool-from-p #-}
{-# ETA_EQUALITY #-}                                 -- before a record declaration (2.9)
{-# OVERLAPPABLE x #-} {-# OVERLAPPING x #-} {-# OVERLAPS x #-} {-# INCOHERENT x #-}
{-# DISPLAY natPlus a b = a + b #-}                  -- how terms are printed in goals/errors
{-# WARNING_ON_USAGE λx→x "DEPRECATED: Use `id` instead of `λx→x`" #-}
{-# WARNING_ON_IMPORT "DEPRECATED: Use module `Function.Identity` rather than `Identity`" #-}
{-# COMPILE GHC … #-}  {-# FOREIGN GHC … #-}         -- FFI (§16)
```

### Built-ins and primitives

```agda
-- (real, manual "Built-ins")
data Nat : Set where
  zero : Nat
  suc  : Nat → Nat
{-# BUILTIN NATURAL Nat #-}
{-# BUILTIN NATPLUS _+_ #-}

postulate String : Set
{-# BUILTIN STRING String #-}

primitive
  primStringAppend : String → String → String
```

`BUILTIN` names in the manual: `BOOL TRUE FALSE NATURAL NATPLUS NATMINUS NATTIMES NATDIVSUCAUX NATMODSUCAUX NATEQUALS NATLESS INTEGER INTEGERPOS INTEGERNEGSUC WORD FLOAT CHAR STRING UNIT SIGMA LIST MAYBE EQUALITY REWRITE IO LEVEL LEVELZERO LEVELSUC LEVELMAX LEVELUNIV TYPE PROP SETOMEGA PROPOMEGA STRICTSET STRICTSETOMEGA SIZE SIZEUNIV SIZELT SIZESUC SIZEINF SIZEMAX INFINITY SHARP FLAT FROMNAT FROMNEG FROMSTRING`, plus the reflection and Cubical built-ins bound in `Agda.Builtin.Reflection` and `Agda.Builtin.Cubical.*`.

### Reflection: quoting, macros, tactics, declarations

```agda
-- (real, manual "Reflection")
nameOfNat : Name
nameOfNat = quote Nat                      -- a checked name literal
isNat : Name → Bool
isNat (quote Nat) = true                   -- name literals in patterns
isNat _           = false

unquote (f (quoteTerm u) (quote v) w)      -- what a macro call desugars to

macro
  plus-to-times : Term → Term → TC ⊤       -- last argument: the hole being filled
  plus-to-times (def (quote _+_) (a ∷ b ∷ [])) hole =
    unify hole (def (quote _*_) (a ∷ b ∷ []))
  plus-to-times v hole = unify hole v

thm : (a b : Nat) → plus-to-times (a + b) ≡ a * b
thm a b = refl

mkId : (id-name : Name) → TC ⊤
mkId id-name = do
  ty ← quoteTC ({A : Set} (x : A) → A)
  declareDef (arg′ visible id-name) ty
  defId id-name

unquoteDecl id′ = mkId id′                 -- declare and define new names
unquoteDef  id  = defId id                 -- define already-declared names (allowed in mutual blocks)
unquoteDecl data D constructor c₁ c₂ = m   -- generate a datatype

defaultTo : {A : Set} (x : A) → Term → TC ⊤
defaultTo x hole = bindTC (quoteTC x) (unify hole)

g : (x : Nat) {@(tactic defaultTo x) y : Nat} → Nat   -- tactic argument
g x {y} = x + y

record Bools : Set where
  field fst : Bool
        @(tactic defaultTo fst) {snd} : Bool          -- tactic on a record field
```

Reflected syntax (`Term`, `Pattern`, `Clause`, `Definition`, `Sort`, `Literal`, `Arg`, `Abs`, `ArgInfo`) and the `TC` primitives are ordinary names from `Agda.Builtin.Reflection`, not syntax; they are listed on [metaprogramming](metaprogramming.md#3-reflection). Since 2.9, `--quote-metas` lets `quoteTerm` quote terms that still contain holes.

### Syntax extension

Mixfix names, `syntax` declarations (§9), pattern synonyms (§7), `do`/idiom brackets (§8), literal overloading (§2) and `DISPLAY` pragmas are the whole toolkit. There is no user-defined grammar, no quasi-quotation of surface syntax and no compile-time code blocks beyond `macro`, `unquote*` and `@(tactic …)`.

---

## 15. Specification and proof syntax

There are no `requires`/`ensures`, invariants, ghost code or separate theorem/lemma keywords: a specification is a type, a theorem is a definition whose type is a proposition, and ghost code is `@0` code.

```agda
-- (real, PLFA "Induction") a theorem and its proof
+-assoc′ : ∀ (m n p : ℕ) → (m + n) + p ≡ m + (n + p)
+-assoc′ zero    n p                          =  refl
+-assoc′ (suc m) n p  rewrite +-assoc′ m n p  =  refl

-- (real, PLFA "Equality") equational reasoning: a library DSL from mixfix + syntax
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

-- use site
  begin
    suc m + (n + p)
  ≡⟨ cong suc (+-assoc m n p) ⟩       -- step justified by a proof
    …
  ≡⟨⟩                                  -- step justified by computation (step-≡-∣)
    …
  ∎

-- (real, agda-stdlib RingSolver README) proof by reflection
lemma₅ : ∀ x y → (x + y) ^ 2 ≡ x ^ 2 + 2 * x * y + y ^ 2
lemma₅ = solve-∀

-- (real, manual "Postulates", "Rewriting") axioms and definitional equations
postulate funExt : ∀ {A B : Set} {f g : A → B} → (∀ x → f x ≡ g x) → f ≡ g
{-# OPTIONS --rewriting #-}
+zero : m + zero ≡ m
{-# REWRITE +zero #-}

-- (sketch) refinement-style specification with Σ, Dec and irrelevant proofs
Port = Σ[ n ∈ ℕ ] n ≤ 65535
```

### Holes and goals (the interactive syntax)

```agda
-- (real, manual "Lexical structure"; Emacs commands from tools/emacs-mode)
proof : (xs : List A) → reverse (reverse xs) ≡ xs
proof xs = ?              -- becomes {! !}, numbered ?0, after C-c C-l
proof xs = {! xs !}       -- contents are an expression to give, refine with, or split on
```

```text
C-c C-l   load (type-check the file, number the holes)
C-c C-,   show the goal type and context      C-c C-.   … plus the type of the hole's contents
C-c C-c   case split on the named variable (or on the result: copatterns)
C-c C-r   refine (constructor, or function applied to new holes)
C-c C-SPC give the hole's contents            C-c C-a   auto (Mimer proof search)
C-c C-h   generate a helper function's type   C-c C-n   normalise an expression
C-c C-m   elaborate and give                  C-c C-z   search about
C-c C-x C-c compile
```

A file with holes type-checks with "unsolved metas" and cannot be `--safe`. `_` in an expression is also a metavariable, but one the checker must solve on its own.

### Tests as syntax

A test is an anonymous definition whose type is an equation and whose proof is `refl`, checked by evaluation at compile time:

```agda
-- (real, manual "Syntactic sugar")
check-pure-do : pure-do 5 ≡ 625
check-pure-do = refl
```

---

## 16. Foreign interface

```agda
-- (real, manual "Foreign Function Interface") GHC backend
{-# FOREIGN GHC import qualified System.IO #-}                 -- raw Haskell inserted in the module
{-# COMPILE GHC <Name> = <HaskellCode> #-}
{-# COMPILE GHC <Name> = type <HaskellType> #-}
{-# COMPILE GHC <Name> = data <HaskellData> (<HsCon1> | .. | <HsConN>) #-}
{-# COMPILE GHC <Name> as <HaskellName> #-}                    -- export an Agda definition to Haskell

postulate FileHandle : Set
{-# COMPILE GHC FileHandle = type System.IO.Handle #-}

data Maybe (A : Set) : Set where
  nothing : Maybe A
  just    : A → Maybe A
{-# COMPILE GHC Maybe = data Maybe (Nothing | Just) #-}

postulate ioReturn : {A : Set} → A → IO A
{-# COMPILE GHC ioReturn = \ _ x -> return x #-}               -- type arguments are passed and dropped

{-# COMPILE GHC idAgda as idAgdaFromHs #-}
```

```agda
-- (real, Agda.Builtin.List) JavaScript backend: a datatype's code is a matcher over a branch table
{-# COMPILE JS  List = function(x,v) {
  if (x.length < 1) { return v["[]"](); } else { return v["_∷_"](x[0], x.slice(1)); }
} #-}
{-# COMPILE JS [] = Array() #-}
{-# COMPILE JS _∷_ = function (x) { return function(y) { return [x].concat(y); }; } #-}
```

```agda
-- (real, agda2hs docs) the agda2hs backend's pragmas
{-# COMPILE AGDA2HS Tree #-}
{-# COMPILE AGDA2HS Pair newtype deriving ( Show, Eq ) #-}
```

`COMPILE` pragmas are refused by `--safe`; there is no C ABI. Haskell type classes are reached by reifying a dictionary as a GADT (manual, "Handling typeclass constraints").

---

## 17. Language-specific forms

### Copatterns and coinduction

```agda
-- (real, manual "Copatterns", "Coinduction")
record Stream (A : Set) : Set where
  coinductive
  field
    hd : A
    tl : Stream A
open Stream

repeat : {A : Set} (a : A) -> Stream A
hd (repeat a) = a                       -- defined by what each projection returns
tl (repeat a) = repeat a

natsFrom : Nat → Stream Nat             -- postfix copatterns
natsFrom n .hd = n
natsFrom n .tl = natsFrom (suc n)

-- musical notation (older): ∞ A delays, ♯_ delays a term, ♭ forces
open import Agda.Builtin.Coinduction
data Coℕ : Set where
  zero : Coℕ
  suc  : ∞ Coℕ → Coℕ
inf : Coℕ
inf = suc (♯ inf)
```

`--guardedness` must be on for corecursion through coinductive records (off by default since 2.6.2).

### Sized types and guarded types

```agda
-- (real, manual "Sized types") Size, Size<_, ↑_, ∞, _⊔ˢ_ from Agda.Builtin.Size; not --safe
record Lang (i : Size) (A : Set) : Set where
  coinductive
  field
    ν : Bool
    δ : ∀{j : Size< i} → A → Lang j A

data List (i : Size) (A : Set) : Set where
  []  : List i A
  _∷_ : {j : Size< i} → A → List j A → List i A
```

```text
(guarded, manual "Guarded"): with --guarded, a type A in primLockUniv gives (@tick x : A) → B,
"B available later"; @lock is a synonym of @tick. The manual page is a stub.
```

### Cubical Agda (`--cubical`)

```agda
-- (real, manual "Cubical")
{-# OPTIONS --cubical #-}               -- also --cubical=erased | no-glue (2.9) | compatible
open import Agda.Primitive.Cubical
  using (I; i0; i1; Partial)
  renaming (primIMin to infixr 20 _∧_ ; primIMax to infixr 20 _∨_ ; primINeg to infix 30 ~_)

-- I : IUniv, the interval; i0, i1 its endpoints; ∧ ∨ ~ form a De Morgan algebra
-- PathP : ∀ {ℓ} (A : I → Set ℓ) → A i0 → A i1 → Set ℓ ;  Path A x y ; x ≡ y
refl : ∀ {ℓ} {A : Set ℓ} {x : A} → Path A x x
refl {x = x} = λ i → x                  -- a path is a lambda over I
sym p = λ i → p (~ i)                   -- path application: p i
funExt p i x = p x i

transp : ∀ {ℓ} (A : I → Set ℓ) (r : I) (a : A i0) → A i1     -- generalised transport (primitive)

partialBool : ∀ i → Partial (i ∨ ~ i) Bool                    -- partial elements by face patterns
partialBool i (i = i0) = true
partialBool i (i = i1) = false
partialBool' i = λ where
  (i = i0) → true
  (i = i1) → false
empty : {A : Set} → Partial i0 A
empty = λ()

_[_↦_] : ∀ {ℓ} (A : Set ℓ) (φ : I) (u : Partial φ A) → SSet ℓ   -- cubical subtypes; inS, outS
A [ φ ↦ u ] = Sub A φ u

compPath : ∀ {ℓ} {A : Set ℓ} {x y z : A} → x ≡ y → y ≡ z → x ≡ z
compPath {x = x} p q i = hcomp (λ{ j (i = i0) → x       -- homogeneous composition
                                 ; j (i = i1) → q j })
                               (p i)

ua : ∀ {ℓ} {A B : Set ℓ} → A ≃ B → A ≡ B                 -- Glue types give univalence
ua {_} {A} {B} e i = Glue B λ{ (i = i0) → (A , e)
                             ; (i = i1) → (B , idEquiv B) }

data Torus : Set where                                    -- higher inductive types
  point  : Torus
  line1  : point ≡ point
  line2  : point ≡ point
  square : PathP (λ i → line1 i ≡ line1 i) line2 line2

t2c : Torus → S¹ × S¹
t2c point        = (base   , base)
t2c (line1 i)    = (loop i , base)                        -- match path constructors at i
t2c (line2 j)    = (base   , loop j)
t2c (square i j) = (loop i , loop j)

data ∥_∥ {ℓ} (A : Set ℓ) : Set ℓ where
  ∣_∣ : A → ∥ A ∥
  @0 squash : ∀ (x y : ∥ A ∥) → x ≡ y                    -- an erased path constructor
```

Lambdas are not inferred under `--cubical`: they need a known type.

### Other per-file type theories

```agda
-- (real, manual "Prop", "Two-level type theory", "Rewriting", "Local rewriting")
{-# OPTIONS --prop #-}
_≤_ : Nat → Nat → Prop                  -- a definitionally proof-irrelevant proposition
zero  ≤ y     = ⊤
suc x ≤ zero  = ⊥
suc x ≤ suc y = x ≤ y

{-# OPTIONS --two-level #-}
data _≡ˢ_ {a} {A : SSet a} (x : A) : A → SSet a where   -- strict equality in SSet
  reflˢ : x ≡ˢ x

{-# OPTIONS --local-rewriting #-}       -- 2.9, experimental
module M (@rewrite ind-zero : ∀ {P z s} → ind P z s zero ≡ z) where …
```

### Literate programs

```markdown
<!-- (real, manual "Literate programming") Foo.lagda.md -->
Text outside code blocks is ignored by the checker.

```agda
module Foo where
five : Nat
five = 2 + 3
```
```

---

## 18. A complete file

A small program that touches most of the surface: options, imports with directives, `variable`, an erased-index family, a pattern synonym, a record with an irrelevant proof field, a class-like record with a copattern instance, a parameterised module applied with `open`, `rewrite`, `with … in`, a coinductive record, a test by `refl` and a compiled `main`. **(sketch, stdlib names checked against its source; not compiled)**

```agda
{-# OPTIONS --guardedness --erasure #-}
module Inventory where

open import Data.Bool           using (Bool; true; false; T)
open import Data.Nat            using (ℕ; zero; suc; _+_; _≤ᵇ_)
open import Data.Nat.Properties using (+-assoc)
open import Data.Nat.Show       using (show)
open import Data.List           using (List; []; _∷_; foldr) renaming (_++_ to _++ˡ_)
open import Data.String         using (String; _++_)
open import Data.Unit           using (tt)
open import Relation.Binary.PropositionalEquality using (_≡_; refl; sym; subst)
open import IO                  using (Main; run; putStrLn)

variable
  A : Set

-- An erased-length vector and a pattern synonym for singletons.
data Vec (A : Set) : @0 ℕ → Set where
  []  : Vec A zero
  _∷_ : ∀ {@0 n} → A → Vec A n → Vec A (suc n)
infixr 5 _∷_

pattern [_] x = x ∷ []

toList : ∀ {@0 n} → Vec A n → List A
toList []       = []
toList (x ∷ xs) = x ∷ toList xs

-- A record whose irrelevant field bounds another field.
record Item : Set where
  constructor item
  field
    name  : String
    count : ℕ
    .cap  : T (count ≤ᵇ 1000)     -- for a closed count this reduces to ⊤ (or ⊥)
open Item

-- A "class" and an instance defined by a copattern.
record Describe (A : Set) : Set where
  field describe : A → String
open Describe ⦃ ... ⦄

instance
  DescribeItem : Describe Item
  DescribeItem .describe i = name i ++ " × " ++ show (count i)

-- A parameterised module, with a lemma proved by rewrite.
module Totals {A : Set} (weight : A → ℕ) where
  total : List A → ℕ
  total = foldr (λ x acc → weight x + acc) 0

  total-++ : ∀ xs ys → total (xs ++ˡ ys) ≡ total xs + total ys
  total-++ []       ys = refl
  total-++ (x ∷ xs) ys rewrite total-++ xs ys =
    sym (+-assoc (weight x) (total xs) (total ys))

open Totals count renaming (total to stock)

-- with … in: keep the evidence of the decision to rebuild the proof field.
restock : ℕ → Item → Item
restock k i with count i + k ≤ᵇ 1000 in eq
... | true  = record i { count = count i + k ; cap = subst T (sym eq) tt }
... | false = i

-- A coinductive stream of reports, defined by copatterns.
record Stream (A : Set) : Set where
  coinductive
  field hd : A ; tl : Stream A
open Stream

reports : Item → Stream String
reports i .hd = describe i
reports i .tl = reports (restock 1 i)

shelf : List Item
shelf = item "bolts" 10 _ ∷ item "nuts" 990 _ ∷ []   -- `_ : ⊤`, solved by η

_ : stock shelf ≡ 1000                                -- a test, checked by evaluation
_ = refl

_ : toList [ "only" ] ≡ "only" ∷ []
_ = refl

main : Main
main = run do
  putStrLn (describe (restock 5 (item "bolts" 10 _)))
  putStrLn ("in stock: " ++ show (stock shelf))
```

---

## 19. Syntax that changed recently or is unstable

| Change | Version |
| --- | --- |
| Mismatched ASCII/Unicode delimiters (`⦃ … }}`, `(| … ⦈`) are parse errors | 2.9.0 (breaking) |
| Qualified `M.do` and `M.(| … |)` | 2.9.0 |
| Modality annotations on `let` and `where` bindings (`let @0 (x , y) = q`) | 2.9.0 |
| Postfix projections may no longer be parenthesised (`r (.proj)`, `r .(proj)` rejected) | 2.9.0 (breaking) |
| Named `where` modules forbidden under `with`/`rewrite`/`with p ← e` | 2.9.0 (breaking, soundness) |
| `R.constructor` resolved as a name in the record *module* | 2.9.0 (breaking) |
| Inferred lambdas under `--erasure` need `@0`/`@ω` on every binder | 2.9.0 (breaking) |
| `ETA` pragma removed; `ETA_EQUALITY` added; η no longer inferred off for unguarded records (`UnguardedEtaRecord`) | 2.9.0 (breaking) |
| `@rewrite` module parameters (`--local-rewriting`), experimental | 2.9.0 |
| `@♯`/`@sharp` modality | 2.9.0 |
| `--erased-matches=none\|empty\|non-dependent\|restricted\|unrestricted` | 2.9.0 (breaking, experimental argument) |
| `--cubical=no-glue` | 2.9.0 |
| `@(tactic …)` allowed in module telescopes | 2.9.0 |
| `NO_POSITIVITY_CHECK` accepted on records and in `where` blocks | 2.9.0 |
| Fixity changed for `Agda.Builtin.Int.pos`/`negsuc` | 2.9.0 (breaking) |
| `R.constructor` for records without a named constructor | 2.8.0 |
| `let`-bound functions accept any lambda-style patterns | 2.8.0 |
| Polarity annotations `@++ @+ @- @mixed @unused` (`--polarity`) | 2.8.0 |
| Literate Forester (`.lagda.tree`) | 2.8.0 |
| `using p ← e` left-hand-side bindings | 2.7.0 |
| Pattern synonyms may expose instance arguments (`pattern p {{d}} = c {{d}}`) | 2.7.0 |
| `opaque` / `unfolding` blocks | 2.6.4 |
| `codata` keyword removed from the grammar (still lexed) | 2.6.1 |
| `WrongAssociativity` warning; `ShadowingInTelescope` on by default | 2.10.0-dev |
| Cubical boundary checking by the internal checker rejects some `with` abstractions accepted before | 2.10.0-dev |

Unstable or flag-gated surfaces: sized types (`--sized-types`, known unsound), `--guarded` ticks (stub documentation), `--cohesion`, `--two-level`, `--local-rewriting`, `--erased-*` postulate modules, `--cumulativity`, `--experimental-irrelevance` (which enables `..` shape irrelevance in more positions; exact scope unverified).

---

## Sources

All accessed 2026-12-20.

- Agda user manual at `agda/agda` master `153f16c` (2026-12-16), `doc/user-manual/language/`: lexical-structure, mixfix-operators, syntax-declarations, syntactic-sugar, pattern-synonyms, literal-overloading, let-and-where, lambda-abstraction, function-types, function-definitions, telescopes, record-types, data-types, mutual-recursion, module-system, instance-arguments, implicit-arguments, generalization-of-declared-variables, with-abstraction, coverage-checking, termination-checking, pragmas, built-ins, postulates, abstract-definitions, opaque-definitions, modalities, irrelevance, runtime-irrelevance, polarity, flat, guarded, prop, two-level, rewriting, local-rewriting, sized-types, coinduction, copatterns, cubical, reflection, foreign-function-interface; `tools/literate-programming.rst`, `tools/emacs-mode.rst`. Published: https://agda.readthedocs.io/en/latest/
- Grammar sources: `src/full/Agda/Syntax/Parser/Lexer.x` (keywords, pragma names, symbols), `src/full/Agda/Syntax/Parser/Parser.y` (token list, `..` shape irrelevance), `src/full/Agda/Syntax/Concrete/Attribute.hs` (attribute table): https://github.com/agda/agda/tree/master/src/full/Agda/Syntax
- Built-in library: `src/data/lib/prim/Agda/Primitive.agda`, `Agda/Builtin/{Size,List,Nat,Sigma,Equality}.agda` (fixities, sorts, sizes).
- Release notes: `doc/release-notes/2.7.0.md`, `2.8.0.md`, `2.9.0.md` (Syntax and Language sections), `CHANGELOG.md` (2.10.0).
- `agda/agda-stdlib` master: `src/Function/Base.agda`, `Data/Nat/Base.agda`, `Data/Product/Base.agda`, `Data/Sum/Base.agda`, `Data/List/Base.agda`, `Data/Bool/Base.agda`, `Relation/Nullary/Decidable/Core.agda`, `Data/Nat/Show.agda`, `IO/Base.agda`, `doc/README/IO.agda`, `doc/README/Tactic/RingSolver.agda`: https://github.com/agda/agda-stdlib
- PLFA, `Induction` and `Equality` chapters: https://plfa.github.io/
- Norell, *Dependently Typed Programming in Agda* (AFP 2008), §3.2: https://www.cse.chalmers.se/~ulfn/papers/afp08/tutorial.pdf
- agda2hs `docs/source/features.md`: https://github.com/agda/agda2hs
