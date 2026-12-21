# Lean 4: syntax

Describes Lean **4.37.1** (released 2026-12-17), with notes on 4.38.0-rc2 where the manual already documents it. Checked against [The Lean Language Reference](https://lean-lang.org/doc/reference/latest/) (built for 4.38.0-rc2), the grammar in the compiler's own parser sources at tag `v4.37.1` ([`Lean/Parser/Term.lean`](https://github.com/leanprover/lean4/blob/v4.37.1/src/Lean/Parser/Term.lean), [`Command.lean`](https://github.com/leanprover/lean4/blob/v4.37.1/src/Lean/Parser/Command.lean), [`Do.lean`](https://github.com/leanprover/lean4/blob/v4.37.1/src/Lean/Parser/Do.lean), [`Init/Notation.lean`](https://github.com/leanprover/lean4/blob/v4.37.1/src/Init/Notation.lean), [`Init/Tactics.lean`](https://github.com/leanprover/lean4/blob/v4.37.1/src/Init/Tactics.lean)) and the release notes for 4.22–4.37.

Lean's grammar is extensible: libraries add syntax, so the manual says it "is not possible to completely describe the syntax once and for all". This page covers the syntax that ships with core Lean (`Init`, `Std`, `Lean`). Forms that exist only in Mathlib are marked **(Mathlib)**. Blocks are **(real)** when copied or lightly abridged from the manual or the folder's pages, **(sketch)** when composed here from documented forms; anything not checked against a source is marked *(unverified)*. The tour is on [overview](overview.md).

---

## 1. Lexical structure

### Comments

```lean
-- line comment, to end of line
/- block comment /- nests -/ still a comment -/
/-- doc comment: attaches to the next declaration (Markdown, or Verso if `doc.verso` is set) -/
def documented := 1
/-! module doc comment: documents the file or section -/
```

Doc comments are not whitespace: "it is a syntax error to put a documentation comment in a position where it is not processed as documentation." (manual, *Modifiers*)

### Identifiers

```lean
def x' := 1            -- continuation chars: letters, digits, _, !, ?, ', subscripts
def isEmpty? := true
def get! := 0
def α₁ := 2            -- Greek, Coptic, letter-like symbols (ℕ, ℤ), Latin-1/Extended-A letters
def «my weird name» := 3   -- guillemets quote any text except »; «x» and x are the same identifier
def Nat.double (n : Nat) := 2 * n   -- hierarchical: components separated by '.'
#check «Nat.add»       -- ONE component containing a dot (not Nat.add)
#check «def»           -- a keyword used as an identifier
```

`_` alone is not an identifier (it is a hole or wildcard). Names ending in `?` conventionally return `Option`, names ending in `!` panic on failure. A **hierarchical identifier** `A.B.c` may denote a namespace path, a field projection or generalized field notation (§4); resolution prefers the longest prefix that names something.

### Whitespace and layout

```lean
-- Whitespace is spaces, newlines (\n or \r\n) and comments. Tabs are NOT valid whitespace.

def f (n : Nat) : Nat :=
  let a := n + 1     -- `let` bodies continue on the next line (or after `;`)
  a * 2

def g : IO Unit := do
  IO.println "one"   -- do elements: one per line at equal indentation, or separated by `;`
  IO.println "two"

example : 1 + 1 = 2 := by
  skip               -- tactic sequence: equal indentation, or `;`, or `<;>` to fan out
  rfl
```

Lean is not uniformly indentation-sensitive. Specific parsers check columns: `do` sequences, tactic blocks, `where` blocks, `calc` steps, match alternatives inside `do`, and `else` in `do` use `colGe`/`colGt` checks, and syntax extensions can use `withPosition`, `colGt`, `colGe`, `colEq`. Semicolons separate elements of `do` blocks, tactic sequences, structure instances and `let` chains on one line. Commands need no terminator.

### Keywords

The set of reserved words "depends on the set of active syntax extensions … it is impossible to enumerate for Lean as a whole" (manual, *Concrete Syntax*). The tokens below are those the core term, command and `do` parsers introduce at 4.37.1; any can still be used as an identifier written `«…»`.

```text
-- declarations and commands
abbrev axiom class coinductive def deriving example inductive instance mutual noncomputable
opaque partial nonrec private protected public meta structure theorem unsafe universe variable
namespace section end open export import include omit module prelude attribute set_option
initialize builtin_initialize where extends with

-- recursion and termination
termination_by termination_by? decreasing_by partial_fixpoint coinductive_fixpoint inductive_fixpoint

-- terms
fun λ let have show from suffices by do match with if then else bif matches nomatch nofun
sorry Type Sort Prop forall ∀ ∃ Σ Σ' at in

-- do elements
let mut ← return break continue for in while repeat until unless try catch finally
assert! dbg_trace idbg erased invariant decreasing

-- interactive / meta commands
#check #check_failure #eval #eval! #reduce #print #synth #where #version #exit #guard_msgs
#guard_panic #time run_cmd run_elab run_meta
syntax macro macro_rules notation infix infixl infixr prefix postfix elab elab_rules
declare_syntax_cat

-- contract clauses (experimental, 4.34+; non-reserved)
given requires ensures throws assert
```

Contextual (non-reserved) words are parsed as keywords only in position: `structural` (after `termination_by`), `generalizing`, `motive`, `using`, `at`, `only`, `scoped`, `local`, `hiding`, `renaming`, `expose`, `invariant`, `decreasing`, `assert`, `given`, `requires`, `ensures`, `throws`, `erased`.

---

## 2. Literals

### Numbers **(real, manual *Numeric Literals*)**

```lean
#eval 1_000_000          -- decimal; internal underscores allowed
#eval 0b1010             -- binary   (0B also)
#eval 0o17               -- octal    (0O also)
#eval 0xff               -- hex      (0X also); 0x_c0de_cafe is allowed
#eval 1.5                -- scientific: OfScientific.ofScientific 15 true 1
#eval 6.02e23            -- exponent with e, optional + or -
#eval (5 : Int)          -- literals are overloaded: OfNat α 5
#eval (-5 : Int)         -- no negative literal: prefix `-` (Neg.neg) applied to 5
#eval (255 : UInt8)      -- fixed-width types use the same literal
#eval (3 : Fin 5)        -- found by OfNat (Fin 5) 3
#eval (2.5 : Float)
#check nat_lit 37        -- a raw Nat literal, bypassing OfNat
```

There are no numeric suffixes; types come from the expected type or ascription, and a literal with no other information defaults to `Nat` (`@[default_instance]`). User types get literals by defining `instance : OfNat T n`.

### Bitvectors **(real, manual *Bitvectors*)**

```lean
#eval 5#8                -- BitVec.ofNat 8 5   (value#width)
open BitVec in
#eval 5#'(by decide : 5 < 2^8)   -- bounded form value#'proof: no truncation
```

### Characters and strings **(real, manual *Characters*, *Strings*)**

```lean
#eval 'a'                -- Char (a Unicode scalar value)
#eval '\n'               -- escapes: \r \n \t \\ \" \' \xNN \uNNNN
#eval "tab\there"        -- String: UTF-8
#eval "a string with \
       a gap"            -- escaped newline: the gap (and leading spaces) are dropped
#eval s!"1 + 1 = {1 + 1}\n"          -- interpolation: {e} calls toString
#eval r"\t is two characters"        -- raw string: no escapes, no gaps
#eval r#"This is "literally" quoted"#  -- add #s to allow embedded quotes
-- m!"…" builds MessageData (compiler messages); f!"…" builds a Std.Format (unverified for f!)
```

### Booleans, unit, empty

```lean
#eval true && !false     -- Bool
#check True ∧ ¬False     -- Prop (propositions are not Bool)
#check ()                -- Unit.unit
#check (none : Option Nat)
#check (some 3)
-- there is no null
```

### Collections **(real, manual *Numeric Literals* §Lists and Arrays, *Tuples*)**

```lean
#check [1, 2, 3]         -- List Nat  = 1 :: 2 :: 3 :: []
#check #[1, 2, 3]        -- Array Nat
#check #v[1, 2, 3]       -- Vector Nat 3 (length in the type)
#check (1, "a", true)    -- Nat × String × Bool, nests right: (1, ("a", true))
#check ((1, 2) : Nat × Nat)
#check ({} : Std.HashMap String Nat)     -- {} is EmptyCollection.emptyCollection
#check (∅ : List Nat)
#check ({1, 2, 3} : Std.HashSet Nat)     -- {a, b, c} uses Singleton/Insert instances
#check Std.HashMap.ofList [("a", 1)]     -- maps have no literal; build from lists
```

### Structures and anonymous constructors

```lean
structure Point where
  x : Nat
  y : Nat
deriving Repr

#eval ({ x := 1, y := 2 } : Point)
#eval { x := 1, y := 2 : Point }     -- type inside the braces
#eval (⟨1, 2⟩ : Point)                -- anonymous constructor ⟨…⟩ (ASCII: none)
#eval Point.mk 1 2
```

### Ranges **(real, manual *Ranges*, since 4.22)**

```lean
#eval (3...7).toList     -- [3, 4, 5, 6]   left-closed, right-open (Std.Rco)
#eval (3...<7).toList    -- same, explicit <
#eval (3...=6).toList    -- right-closed   (Std.Rcc)
#eval (2<...=6).toList   -- left-open      (Std.Roc)
-- also a...*  a<...b  a<...*  *...b  *...=b  *...*   (unbounded ends)
#eval #[10, 20, 30, 40][1...3].toArray   -- slices use the same syntax: xs[a...b], xs[*...e]
```

The old `[a:b]` / `[:b]` syntax for `Std.Range` was moved to `Std.Legacy.Range` in 4.28.

### Names, syntax, JSON and HTML literals

```lean
#check `foo              -- Lean.Name, unchecked
#check ``Nat.succ        -- Lean.Name, resolved at compile time (typo is an error)
#check `(1 + 2)          -- syntax quotation, in a MonadQuotation (see §14)
#check json% { "a": 1, b: [2, 3], c: null }      -- Lean.Json (import Lean.Data.Json)
#eval html%{Hello, <b>world</b>!}                 -- Lean.Data.Html (4.36)
```

No literal forms exist for regular expressions, byte strings, durations, sets as a type, or symbols/atoms beyond `Name`.

---

## 3. Bindings and declarations

```lean
-- top-level constant (immutable; there are no global variables)
def answer : Nat := 42
def answer' := 42                  -- type inferred
abbrev Answer := Nat               -- reducible definition: unfolds during elaboration
opaque secret : Nat                -- exists, but never unfolds (needs Inhabited)
noncomputable def chosen : Nat := Classical.choice ⟨0⟩
axiom Nat.otherZero : Nat          -- postulate (adds to #print axioms)

-- local bindings
def calc1 (n : Nat) : Nat :=
  let a := n + 1                   -- immutable local
  let b : Nat := a * 2             -- with type
  let (q, r) := (b / 3, b % 3)     -- destructuring with a pattern
  let := q + r                     -- anaphoric let: binds `this`
  this
example := let x := 1; let y := x + 1; x + y     -- one line, `;` separated

-- `have`: a non-dependent local (its value is forgotten; used for proofs)
def safe (xs : Array Nat) (h : xs.size > 2) : Nat :=
  have h' : 0 < xs.size := by omega
  xs[0]                            -- h' is in scope for the bounds check

-- local recursive functions
def sumTo (n : Nat) : Nat :=
  let rec go : Nat → Nat → Nat
    | 0,     acc => acc
    | k + 1, acc => go k (acc + k + 1)
  go n 0

-- `where`: helpers after the body, visible to it
def sumTo' (n : Nat) : Nat := go n 0
where
  go : Nat → Nat → Nat
    | 0,     acc => acc
    | k + 1, acc => go k (acc + k + 1)
```

**(sketch)** Shadowing is allowed everywhere; the innermost binding wins ("Local Names Take Precedence", manual *Identifiers*). Mutable locals exist only inside `do` (`let mut`, §8). Section variables (`variable`) are parameters shared by later declarations (§13).

---

## 4. Functions

### Definition forms **(sketch)**

```lean
def add (x y : Nat) : Nat := x + y                 -- parameters, return type, body

def add' : Nat → Nat → Nat := fun x y => x + y     -- type then lambda

def isZero : Nat → Bool                            -- pattern-matching definition
  | 0     => true
  | _ + 1 => false

def fib : Nat → Nat                                -- several patterns per arm
  | 0 | 1 => 1
  | n + 2 => fib n + fib (n + 1)

def origin : Point where                           -- structure-valued: fields after `where`
  x := 0
  y := 0

instance : Add Point where add a b := ⟨a.x + b.x, a.y + b.y⟩
```

### Parameters **(real/sketch, manual *Headers and Signatures*, *Function Types*)**

```lean
def id1 {α : Type} (x : α) : α := x               -- {…}  implicit: solved by unification
def id2 ⦃α : Type⦄ (x : α) : α := x               -- ⦃…⦄ or {{…}} strict implicit: only once a later explicit arg is given
def show1 [ToString α] (x : α) : String := toString x      -- […] instance implicit: type class search
def show2 [inst : ToString α] (x : α) := inst.toString x   -- named instance
def greet (name : String := "world") := s!"hi {name}"      -- optional parameter (optParam)
def first (xs : Array Nat) (h : 0 < xs.size := by decide) := xs[0]   -- automatic parameter (autoParam): a tactic fills it
def ign (_ : Nat) := 0                             -- anonymous parameter
def map (f : α → β) : List α → List β              -- α β unbound: auto-bound implicits {α β}
  | [] => []
  | x :: xs => f x :: map f xs
```

`set_option autoImplicit false` turns off auto-bound implicits. There are no variadic parameters; pass a `List`/`Array`.

### Application **(real, manual *Function Application*)**

```lean
#check sum3 1 3 8                       -- juxtaposition, curried
#check sum3 (y := 3) (z := 8) (x := 1)  -- named arguments, any order
#check sum3 (z := 8)                    -- missing explicit args: becomes fun x y => sum3 x y 8
#check @id Nat 5                        -- @f: all implicit args become explicit
#check f ..                             -- `..`: remaining explicit args become holes (mostly in patterns)
#check xs.map (· + 1)                   -- generalized field notation: List.map (· + 1) xs
#check (1 : Nat).succ                   -- looks up Nat.succ
#check (show List Unit from .replicate 3 ())   -- leading dot: resolved in the expected type's namespace
```

### Lambdas, sections, composition, pipelines **(real, manual *Functions*, *Function Application*)**

```lean
fun x => x + 1                 -- `↦` may replace `=>`
fun (x : Nat) => x + 1
fun x y => x * y
fun {α} (x : α) => x           -- implicit binder in a lambda
λ x => x                       -- λ is accepted for fun
fun                            -- pattern-matching lambda
  | 0 => "zero"
  | _ => "more"
fun (a, b) => a + b            -- pattern in binder position
fun ⟨a, b⟩ => a + b
(· + 1)                        -- cdot section: fun x => x + 1
(· + ·)                        -- fun x y => x + y
(f · a b)                      -- fun x => f x a b
(g ∘ f)                        -- Function.comp
x |> f |> g                    -- g (f x)
g <| f <| x                    -- g (f x)
g $ f x                        -- `$` is the Haskell-style synonym of <|
#[1, 2, 3] |>.push 4 |>.reverse   -- pipeline field notation: (e).f
```

There is no `(+)` operator section; write `(· + ·)` or the class method (`HAdd.hAdd`). Partial application is ordinary under-application.

### Recursion forms **(real, manual *Recursive Definitions*)**

```lean
def half : Nat → Nat                 -- structural (inferred or explicit)
  | 0 | 1 => 0
  | n + 2 => half n + 1
termination_by structural n => n

def div (n k : Nat) : Nat :=         -- well-founded: measure + optional proof tactic
  if k = 0 then 0 else if k > n then 0 else 1 + div (n - k) k
termination_by n
decreasing_by omega                  -- (sketch for the tactic; default is decreasing_tactic)

def find? (p : Nat → Bool) (i : Nat) : Option Nat :=   -- partial fixpoint: may diverge, still reasoned about
  if p i then some i else find? p (i + 1)
partial_fixpoint

partial def loop (n : Nat) : IO Unit := do   -- opaque to the logic; return type must be inhabited
  IO.println n
  loop (n + 1)

mutual                               -- mutual recursion
  def even : Nat → Bool
    | 0 => true
    | n + 1 => odd n
  def odd : Nat → Bool
    | 0 => false
    | n + 1 => even n
end

structure Wrapper where val : Nat
nonrec def Wrapper.toString (w : Wrapper) : String := toString w.val
  -- `nonrec`: the body's `toString` is the global one, not this definition (sketch)
```

`termination_by?` prints the measure Lean inferred. Only self tail calls compile to loops.

---

## 5. Types

### Annotations and primitive types **(sketch)**

```lean
def a : Nat := 3                  -- annotation in a declaration
#check (3 : Int)                  -- postfix ascription (parentheses required)
#check (e :)                      -- empty ascription: elaborate without expected type
#check show Int from 3            -- prefix ascription; the result's inferred type is the shown type

-- built-in / core types
Nat Int Float Float32 Bool Char String Unit Empty
UInt8 UInt16 UInt32 UInt64 USize Int8 Int16 Int32 Int64 ISize
Fin n         -- naturals < n
BitVec n      -- n-bit vectors
Prop          -- propositions (Sort 0)
Type          -- Type 0 = Sort 1
```

### Products, sums, options, functions, collections

```lean
α × β               -- Prod; nests right
α ×' β              -- PProd (components may be Props)
α ⊕ β               -- Sum (Sum.inl / Sum.inr)
α ⊕' β              -- PSum
Option α            -- some / none
Except ε α          -- .ok / .error
α → β               -- function (ASCII ->), right associative, prec 25
(x : α) → β x       -- dependent function (Π type)
{x : α} → β x       -- implicit function type
[Monad m] → m α     -- instance-implicit function type
(x : Nat := 0) → T  -- optional parameter in a type
List α  Array α  Vector α n  ByteArray  FloatArray  Std.HashMap κ ν  Std.HashSet α  Std.TreeMap κ ν
Thunk α  Task α  IO α  StateM σ α  ReaderT ρ m α  ExceptT ε m α
```

### Dependent pairs, subtypes, quantifiers **(real, manual *Tuples*, *Subtypes*, *Quantifiers*)**

```lean
(n : Nat) × Fin n         -- Sigma: dependent pair
Σ n : Nat, Fin n          -- same, binder notation;  Σ' for PSigma (any Sort)
{ n : Nat // n > 0 }      -- Subtype: value + proof (erased at run time)
{ n // n > 0 }            -- binder type inferred
∀ x : Nat, x + 0 = x      -- universal (also `forall`); same as (x : Nat) → x + 0 = x
∀ x y, x + y = y + x
∃ x : Nat, x > 3          -- existential (a Prop; no witness extraction into data)
∃ x y, x < y
```

### Aliases, newtypes, generics, kinds

```lean
abbrev Name := String                    -- transparent alias (reducible)
def Username := String                   -- semireducible alias: instances do NOT see through it
structure UserId where val : Nat         -- newtype: a one-field structure (represented as the field)
deriving BEq, Hashable

def pairUp {α β : Type} (a : α) (b : β) : α × β := (a, b)  -- generics are implicit type parameters
def sumAll [Add α] [OfNat α 0] (xs : List α) : α := xs.foldl (· + ·) 0  -- bounds are instance args
def Functorish (f : Type → Type) := ∀ α β, (α → β) → f α → f β     -- higher kinds are just function types
def Arity : Nat → Type                   -- type-level function: types computed by ordinary code
  | 0 => Nat
  | n + 1 => Nat → Arity n
```

No union or intersection types, no literal/singleton types (use subtypes or enums), no row polymorphism. `outParam` and `semiOutParam` mark class parameters computed by instance search:

```lean
class HMul (α : Type u) (β : Type v) (γ : outParam (Type w)) where   -- (real, Prelude)
  hMul : α → β → γ
```

### Universes **(real, manual *Universes*)**

```lean
universe u v                              -- declare universe variables for the section
def map.{u', v'} {α : Type u'} {β : Type v'} (f : α → β) : List.{u'} α → List.{v'} β := List.map f
#check Sort 0                             -- = Prop
#check Type u                             -- = Sort (u+1)
#check Sort (max u v)                     -- level expressions: n, u, u+n, max u v, imax u v
#check (ULift.{1} Nat : Type 1)           -- lift into a higher universe (no cumulativity)
#check PLift (1 = 1)                      -- lift a Prop into Type
example : Prop := ∀ (P : Prop) (p1 p2 : P), p1 = p2   -- impredicative: still a Prop
-- Type* and Sort* (fresh universe variable) are (Mathlib)
```

---

## 6. Data type declarations

### Inductive types **(real, manual *Inductive Types*)**

```lean
inductive Weekday where                       -- enumeration
  | monday | tuesday | wednesday | thursday | friday | saturday | sunday
deriving Repr, DecidableEq

inductive Tree (α : Type u) where             -- parameter before the colon
  | leaf
  | branch (left : Tree α) (val : α) (right : Tree α)   -- named constructor args

inductive Vect (α : Type u) : Nat → Type u where   -- index after the colon: an indexed family (GADT-like)
  | nil  : Vect α 0
  | cons : α → Vect α n → Vect α (n + 1)

inductive Even : Nat → Prop where             -- inductive predicate
  | zero : Even 0
  | step : Even n → Even (n + 2)

inductive Vacant : Type where                 -- no constructors (like Empty)

mutual                                        -- mutual inductives
  inductive Exp where
    | var : String → Exp
    | app : App → Exp
  inductive App where
    | fn  : String → App
    | app : App → Exp → App
end

inductive Rose where                          -- nested: Rose inside List
  | node : Nat → List Rose → Rose

coinductive InfSeq (r : α → α → Prop) : α → Prop where   -- coinductive predicate (Prop only), 4.25
  | step : r a b → InfSeq r b → InfSeq r a
```

Constructors live in the type's namespace (`Weekday.monday`, or `.monday` where the type is expected). The kernel checks strict positivity: `| ctor : (MyType → Int) → MyType` is rejected.

### Structures **(real, manual *Structure Declarations*)**

```lean
structure Point (α : Type u) where
  x : α
  y : α
deriving Repr

structure Graph where
  adjacency : Array (List Nat) := #[]         -- default value
def Graph.empty : Graph := {}

structure Palindrome where
  ofString ::                                 -- custom constructor name (default: mk)
  text : String
  is_palindrome : text.toList.reverse = text.toList   -- a proof field

structure NatStringBimap where
  private mk ::                               -- private constructor: smart-constructor pattern
  natToString : Std.HashMap Nat String
  stringToNat : Std.HashMap String Nat

structure RedGreenPoint (α : Type u) extends Point α, RGBValue where   -- multiple inheritance (composition)
  no_blue : blue = 0

def p : Point Nat := { x := 1, y := 2 }
#eval p.x                                     -- projection
#eval p.1                                     -- by index (1-based)
#eval { p with x := 5 }                       -- functional update
#eval { p with x := 5, y := p.y + 1 }
def mk (x : Nat) : Point Nat := { x, y := 0 } -- field abbreviation: x means x := x
```

Structures cannot be indexed families. There is no subtyping: a child is converted to a parent by the projection `toParent`.

### Type classes and instances **(real, manual *Class Declarations*, *Instance Declarations*)**

```lean
class Inhabited (α : Sort u) where
  default : α

class Monoid (α : Type u) extends Semigroup α where   -- class inheritance
  ident : α
  ident_left : ∀ x, op ident x = x

instance : Inhabited Nat where default := 0                 -- anonymous instance (name generated)
instance instBEqPoint : BEq (Point Nat) := ⟨fun a b => a.x == b.x && a.y == b.y⟩   -- named, term form
instance [Inhabited α] [Inhabited β] : Inhabited (α × β) where   -- instance with requirements
  default := (default, default)
instance (priority := low) [SizeOf α] : WellFoundedRelation α := sizeOfWFRel
@[default_instance] instance [Mul α] : HMul α α α where hMul := Mul.mul
scoped instance : BEq MyType where beq _ _ := true          -- active only where the namespace is open
local instance : Ord Nat := ⟨fun a b => compare b a⟩        -- active in this section only

class inductive Decidable (p : Prop) where                  -- a sum type as a class
  | isFalse (h : ¬p) : Decidable p
  | isTrue  (h : p)  : Decidable p

instance : DecidableEq ThreeChoices                         -- instance by cases
  | .yes, .yes => .isTrue rfl
  | _, _ => .isFalse sorry                                  -- (abridged)

attribute [instance] myInstance                             -- register an existing def as an instance
#synth Inhabited (Nat × Bool)                               -- run instance search
```

### Deriving **(real, manual *Deriving Instances*)**

```lean
structure Foo where
  x : Nat
deriving Repr, BEq, Hashable, Ord, DecidableEq, Inhabited

deriving instance BEq, Repr for A, B            -- stand-alone
deriving noncomputable instance Foo for Bar     -- 4.29/4.30, for delta-derived noncomputable instances
```

Core handlers: `BEq`, `DecidableEq`, `Hashable`, `Inhabited`, `LawfulBEq`, `Nonempty`, `Ord`, `ReflBEq`, `Repr`, `SizeOf`, `TypeName`; the `Lean` package adds `ToJson`, `FromJson`. New handlers are registered with `registerDerivingHandler` in an `initialize` block.

### Quotients, objects, modules as types

```lean
def Z := Quot (fun (a b : Nat × Nat) => a.1 + b.2 = b.1 + a.2)   -- (sketch) kernel quotient
#check Quot.mk _ (3, 1)
#check Quot.lift
```

There are no classes in the object-oriented sense, no `this`, no first-class modules. Namespaces group functions with a type (`Point.norm` is called as `p.norm`).

---

## 7. Patterns

```lean
match e with
| 0            => …          -- numeric literal (via OfNat, reduced to a constructor)
| 'a'          => …          -- char literal
| "GET"        => …          -- string literal (raw strings allowed, interpolated not)
| x            => …          -- variable (an unbound identifier)
| _            => …          -- wildcard
| .some x      => …          -- constructor, leading-dot form
| Option.none  => …          -- constructor, qualified
| n + 1        => …          -- `+` has @[match_pattern]: matches Nat.succ n
| x :: xs      => …          -- infix constructor
| [a, b]       => …          -- list literal
| #[a, b]      => …          -- array literal (unverified)
| (a, b)       => …          -- tuple
| ⟨a, b⟩       => …          -- anonymous constructor
| { x := 0, y } => …         -- structure instance; `y` binds the field
| .branch l _ r => …         -- nested
| .red | .green => …         -- or-pattern (alternatives share one right-hand side)
| p@(_ :: _)   => …          -- named (as-) pattern
| p@h:(_ :: _) => …          -- named pattern plus h : p = _ :: _
| .(h + h)     => …          -- inaccessible pattern: forced by typing, not matched
| `(1 + $x)    => …          -- syntax quotation pattern (all alternatives must be quotations)
| `foo         => …          -- quoted Name
```

**(sketch)**, every form from the manual's *Pattern Matching* page except where marked.

```lean
match x, y with                              -- several discriminants
| 0, _ => …
| _, 0 => …
| a + 1, b + 1 => …

match h : xs with                            -- name the equation: h : xs = []  in each arm
| [] => …
| _ :: _ => …

match (motive := (n : Nat) → n = 5 → String) 5, rfl with   -- explicit motive
| 5, rfl => "ok"

match (generalizing := false) h : b with … -- don't generalize the discriminant in hypotheses

if let some x := opt then x else 0           -- pattern-matching conditional
opt matches some _                           -- Bool: does it match?
nomatch h                                    -- empty match: no constructor can apply
example : x = "Hello" → x = "world" → False := nofun   -- caseless function
```

**No guards, no type tests, no view patterns.** A `match` arm has no `if` guard; nest an `if` or match on a `Decidable` value. Custom pattern synonyms come from `@[match_pattern]` definitions. Arms are checked for exhaustiveness and redundancy (`redundantMatchAlt`).

---

## 8. Expressions and control flow

### Conditionals **(real, manual *Conditionals*)**

```lean
if c then t else e                 -- needs Decidable c (Bool coerces to Prop)
if h : i < xs.size then xs[i] else 0   -- dependent if: h : i < xs.size (or ¬…) in each branch
if let some v := m.get? k then v else 0
bif b then 1 else 2                -- Bool-only conditional (cond)
```

There is no ternary operator and no `else if` keyword: `else if` is an `if` in the `else` branch.

### `match`, `let … ;`, blocks

```lean
match xs with
| [] => 0
| x :: _ => x

let x := 1
let y := 2       -- newline or `;` sequences lets in term mode
x + y

(do IO.println "a"; IO.println "b" : IO Unit)   -- terms have no statement sequencing outside do
```

### `do`-notation **(real/sketch, manual *Syntax* §do-Notation; parser `Lean/Parser/Do.lean`)**

```lean
def main : IO Unit := do
  IO.println "start"                    -- action, result discarded (must be Unit or use `discard`)
  let line ← (← IO.getStdin).getLine    -- bind; `(← e)` runs a nested action first
  let n := line.length                  -- pure let
  let some k := line.trimAscii.copy.toNat?
    | IO.println "not a number"         -- fallback branch when the pattern fails
      return
  let mut acc := 0                      -- local mutable variable
  acc := acc + k                        -- reassignment
  acc ← pure (acc * 2)                  -- reassign from an action
  if acc > 10 then                      -- `else` optional in do
    IO.println "big"
  unless acc > 10 do
    IO.println "small"
  match acc with                        -- arms are do-sequences
  | 0 => IO.println "zero"
  | _ => pure ()
  for x in [1, 2, 3] do                 -- ForIn: lists, arrays, ranges, maps, iterators…
    if x == 2 then continue
    acc := acc + x
  for h : i in 0...xs.size do           -- membership proof h, used for xs[i]
    acc := acc + xs[i]
  for x in xs, y in ys do               -- parallel iteration, stops at the shorter
    IO.println s!"{x} {y}"
  while acc > 0 do                      -- also `while h : c do`, `while let p := e do` (4.31)
    acc := acc - 1
  repeat                                -- infinite loop, exit with break
    if acc == 0 then break
  repeat                                -- post-tested
    acc := acc + 1
  until acc ≥ 3
  return ()                             -- early return from the enclosing do block
```

Desugaring: `do e; es` ⇒ `e >>= fun () => do es`; `let x ← e; es` ⇒ `e >>= fun x => do es`; `for` ⇒ `ForIn.forIn` with `ForInStep.yield`/`.done`; `return`, `break`, `continue` and `let mut` are whole-block transformations. `Id.run do …` gives local mutation inside pure code.

Newer `do` forms:

```lean
-- do← (4.32): forward return/break/continue/mut updates out of a wrapper's body  (real, 4.32 notes)
def withLogging [Monad m] [MonadLiftT IO m] (act : m α) : m α := do
  IO.print "log!"
  act
-- inside a do block:  withLogging (do← if x > 3 then return x)  … `return` exits the OUTER block (sketch)

idbg e                     -- 4.30, experimental: live inspection of a running compiled program
```

Comprehensions are not built in; the manual builds `[x | x ← xs, p x]` as a 10-line macro.

---

## 9. Operators

Higher binds tighter. Function application binds tightest (precedence `max` = 1024). Precedence levels `min` = 10, `lead`, `arg` = 1023, `max` = 1024. **(real, `Init/Notation.lean`, `Init/Core.lean`, `Lean/Parser/Term.lean` at v4.37.1)**

| Prec | Operator(s) | Assoc | Meaning (class or function) |
| --- | --- | --- | --- |
| max | `f x`, `x.f`, `x.1`, `xs[i]`, `xs[i]?`, `xs[i]!`, `xs[i]'h`, `↑x`, `x⁻¹` | left / postfix | application, projection, `GetElem`, coercion, `Inv` |
| max | `¬ p` (arg at 40), `! b` (arg at 40) | prefix | `Not`, `not` |
| 100 | `~~~` | prefix | `Complement` |
| 100 | `<$>` | right | `Functor.map` |
| 90 | `∘` | right | `Function.comp` |
| 80 | `^` | right | `HPow` |
| 75 | `-x` | prefix | `Neg` |
| 75 | `<<<`, `>>>` | left | shifts |
| 75 | `h ▸ e` | — | rewrite `e` along equation `h` |
| 73 | `•` | right | `HSMul` |
| 70 | `*`, `/`, `%`, `∩`, `\` | left (`\` non-assoc) | `HMul`, `HDiv`, `HMod`, `Inter`, `SDiff` |
| 67 | `::` | right | `List.cons` |
| 65 | `+`, `-`, `++`, `∪` | left | `HAdd`, `HSub`, `HAppend`, `Union` |
| 60 | `&&&` | left | `HAnd` (bitwise) |
| 60 | `>>`, `<*>`, `<*`, `*>` | — | `HAndThen`, `Seq`, `SeqLeft`, `SeqRight` |
| 58 | `^^^` | left | `HXor` |
| 55 | `\|\|\|` | left | `HOr` (bitwise) |
| 55 | `>>=` | left | `Bind.bind` |
| 50 | `=`, `≠`, `==`, `!=`, `<`, `>`, `≤`/`<=`, `≥`/`>=`, `≍`, `≈`, `∈`, `∉`, `∣`, `⊆`, `⊂`, `⊇`, `⊃` | none | `Eq`, `Ne`, `BEq`, `bne`, `LT`, `GT`, `LE`, `GE`, `HEq`, `HasEquiv`, `Membership`, `Dvd`, subset relations |
| 35 | `∧` (`/\`), `×`, `×'` | right | `And`, `Prod`, `PProd` |
| 35 | `&&` | left | `and` (Bool) |
| 30 | `∨` (`\/`), `⊕`, `⊕'` | right | `Or`, `Sum`, `PSum` |
| 30 | `\|\|` | left | `or` (Bool) |
| 25 | `→` (`->`) | right | function type, implication |
| 20 | `↔` (`<->`) | none | `Iff` |
| 20 | `<\|>` | right | `HOrElse` (alternative) |
| min | `\|>`, `<\|`, `$`, `\|>.f` | left / right | pipelines |
| lead | `fun`, `let`, `have`, `show`, `∀`, `∃`, `Σ`, `if`, `match`, `do`, `by` | — | binders and blocks extend as far right as possible |

Also documented without a checked precedence: `<&>` (`Functor.mapRev`), `=<<`, `>=>`, `<=<` (Kleisli). Range notation `a...b` was re-prioritised in 4.35 so that `1 + 2...3` means `(1 + 2)...3`. Non-associative operators cannot be chained: `1 + 2 = 3 = 2 + 1` is a parse error.

### User-defined operators **(real, manual *Custom Operators*, *Notations*)**

```lean
infixl:65 " +++ " => myAppend                   -- left assoc, precedence 65 (precedence is mandatory)
infixr:67 " ::: " => myCons
infix:50  " ≋ "  => myEquiv                     -- non-associative
prefix:max "√"   => Nat.sqrt
postfix:90 "‽"   => perhapsFactorial
@[inherit_doc] infix:90 (name := getDOp) (priority := high) " ⤴ " => Option.getD
notation:65 a " ⊞ " b:66 => myAdd a b           -- mixfix, per-argument precedence
notation "‖" x "‖" => norm x                     -- starts and ends with atoms: precedence max
scoped notation "{!{" e "}!}" => (e, e)          -- only where the namespace is open
local infix:50 " ≺ " => myLt                     -- only in this section
```

Operators expand to the given function; if it is a type class method, the operator is overloaded by instances. A named-function expansion also produces an unexpander, so the operator appears in goals and errors.

---

## 10. Errors

```lean
-- Except: errors as values
def parse (s : String) : Except String Nat :=
  match s.toNat? with
  | some n => .ok n
  | none   => .error s!"not a number: {s}"

def twice (s : String) : Except String Nat := do
  let n ← parse s          -- `←` propagates .error, like `?` elsewhere
  if n > 100 then throw "too big"
  return 2 * n

-- try / catch / finally in any MonadExcept / MonadFinally
def main : IO Unit := do
  try
    let n ← IO.ofExcept (twice "21")
    IO.println n
  catch e : IO.Error =>                 -- typed catch (`: T` optional)
    IO.eprintln s!"failed: {e}"
  finally
    IO.println "done"

-- catch with patterns
-- try … catch | .userError "Incorrect password" => continue | other => throw other   (real, folder effects)

-- Option and its operators
#eval (none <|> some 3)                -- some 3: Alternative
#eval (some 2).getD 0
#eval #[1, 2, 3][5]?                   -- none: Option from indexing
#eval #[1, 2, 3][5]!                   -- panics (prints, returns default) if out of bounds
#eval ([] : List Nat).head!

-- panics and assertions
def f (n : Nat) : Nat :=
  if n = 0 then panic! "zero" else n   -- needs Inhabited; continues with `default` unless LEAN_ABORT_ON_PANIC
#eval (assert! 1 < 2; 5)              -- runtime assertion in a term
def g : IO Unit := do assert! true     -- also a do element
def h (n : Nat) : Nat :=
  if n > 0 then n else unreachable!    -- panic marker
def k (n : Nat) : Nat :=
  dbg_trace "here"; n + 1              -- debug print, then the term
```

**(sketch)** `throw` is a class method (`MonadExcept.throw`), not a keyword. There is no `defer`; resources close when their last reference is dropped. `sorry` fills any hole and makes the declaration depend on the axiom `sorryAx`; `#eval` refuses it.

---

## 11. Effects, async and concurrency

```lean
-- effect polymorphism = monad polymorphism
def tick [Monad m] [MonadStateOf Nat m] : m Unit := modify (· + 1)

def counter : StateT Nat (ExceptT String IO) Unit := do   -- a transformer stack
  tick
  let n ← get
  if n > 3 then throw "overflow"
  IO.println s!"n = {n}"                 -- IO lifts automatically into the stack (MonadLiftT)

#eval (counter.run 0).run              -- run each layer

def pureLoop : Nat := Id.run do        -- Id: a do block with no effects
  let mut s := 0
  for i in 0...10 do s := s + i
  return s

def withST : Nat := runST fun _ => do  -- ST: local mutable references, deterministic
  let r ← ST.mkRef 0
  r.modify (· + 1)
  r.get

-- mutable references and threads
def refs : IO Unit := do
  let r ← IO.mkRef 0
  r.modify (· + 1)
  let t ← IO.asTask (pure 42)          -- run an IO action on another thread
  let v ← IO.wait t
  IO.println (v, ← r.get)

def pureTask : Nat := (Task.spawn fun _ => 6 * 7).get   -- pure task (dropped = cancelled)

-- Async (Std.Async, over libuv): tasks plus promises, no CPS transform  (real, folder effects)
def fetchBoth : Async (String × String) := do
  let color ← async fetchColor
  let flavor ← async fetchFlavor
  return (← await color, ← await flavor)

-- cancellation is cooperative for IO tasks
def worker : IO Unit := do
  while !(← IO.checkCanceled) do IO.sleep 10
```

**(sketch)** There are no algebraic effect handlers, generators, actors or channels in the syntax; `Std.Mutex`, `Std.Channel`, `IO.Promise` and `IO.CancelToken` are library types. Resource scope is a callback: `IO.FS.withFile path .read fun h => …` (the handle closes when its last reference drops).

---

## 12. Ownership and memory syntax

Almost none. Memory is reference counted and freed by the compiler; the type system has no ownership, lifetimes, linearity or modes.

```lean
@[extern "lean_sha256"] opaque sha256 (data : @& ByteArray) : ByteArray   -- `@&`: borrowed parameter
def size (xs : @& Array Nat) : Nat := xs.size     -- since 4.30 honoured on ordinary definitions too

unsafe def same (a b : α) : Bool := ptrEq a b      -- pointer identity: unsafe only
def ys := (Array.range 10).markLinear              -- 4.35: runtime check; LEAN_ABORT_ON_NONLINEAR makes copies abort
def zs := dbgTraceIfShared "zs" #[1, 2]            -- prints "shared RC zs" if shared
@[implemented_by fastImpl] def slowSpec := …       -- swap in unchecked compiled code
```

**(real/sketch, folder [memory](memory.md#12-escape-hatches))** No pointers, no `unsafe` blocks (only `unsafe` declarations), no allocation syntax, no `move`/`copy`/`borrow` markers beyond `@&`.

---

## 13. Modules and visibility

### Files and imports **(real, manual *Source Files and Modules*)**

```lean
-- File Greet/Create.lean is the module Greet.Create (path from a source root)
import Std.Data.HashMap        -- imports must come first, before any command
import Greet.Create
```

The **module system** (opt-in with a `module` header, experimental from 4.22, used by Mathlib) adds public/private scopes and phases:

```lean
module                         -- first token of the file
public import Greet.Create     -- re-export: importers see it too
meta import Phases.Pal         -- available to macros/elaborators (compile time)
public meta import Eval.Even
import all Tree.Basic          -- also import its private scope (same package by default)

public def greeting (name : String) : String := s!"Hello, {name}"   -- names are private by default
@[expose] public def isEven (n : Nat) : Bool := n % 2 == 0          -- body visible to importers' proofs
public section                 -- everything in the section is public
@[expose] public section       -- …and exposed
meta def helper := 1           -- meta-phase definition
```

### Namespaces, sections, opening **(real, manual *Namespaces and Sections*)**

```lean
namespace Geometry             -- prefixes every name declared inside
def area (w h : Nat) := w * h  -- Geometry.area
namespace Shapes               -- nested: Geometry.Shapes
end Shapes
end Geometry                   -- `end` must name the namespace

section Helpers                -- scopes `variable`, `open`, `set_option`, `local`, `universe`
variable {α : Type} [BEq α] (xs : List α)   -- section variables become parameters where used
include xs                     -- force-include a variable in theorems
omit xs in theorem t : True := trivial
end Helpers

open Geometry                          -- all non-protected names
open Geometry (area)                   -- only these (works on protected names too)
open Geometry hiding area              -- all but these
open Geometry renaming area → size     -- ASCII -> also accepted
open scoped Geometry                   -- only scoped instances/notations/attributes
open Geometry in #eval area 2 3        -- for one command (also `open … in e` in terms)
export Geometry (area)                 -- alias into the current namespace
set_option pp.all true in #check 1     -- option for one command
```

### Visibility modifiers

```lean
private def internal := 1      -- not visible outside this file/module
protected def Point.map := 1   -- `open Point` does not bring `map` into scope
public def api := 1            -- module system: visible to importers
```

Packages are Lake projects (`lakefile.toml` or `lakefile.lean`):

```toml
name = "greeting"
defaultTargets = ["greeting"]

[[lean_lib]]
name = "Greeting"

[[lean_exe]]
name = "greeting"
root = "Main"

[[require]]
name = "mathlib"
scope = "leanprover-community"
```

---

## 14. Metaprogramming syntax

### The tower: notation → macro → syntax + macro_rules → elab **(real, folder [metaprogramming](metaprogramming.md#3-macros-elaborators-syntax-and-the-meta-phase))**

```lean
infixl:65 " + " => HAdd.hAdd                        -- operator (§9)
notation:65 lhs:65 " + " rhs:66 => HAdd.hAdd lhs rhs -- notation

macro "const" e:term : term => `(fun x => $e)        -- macro: syntax + rewrite in one command
macro (name := twice) "twice! " e:term:max : term => `(($e, $e))

syntax "mylet " ident (" : " term)? " := " term " in " term : term   -- grammar rule
macro_rules
  | `(mylet $x $[: $ty]? := $val in $body) => `(let $x $[: $ty]? := $val; $body)

declare_syntax_cat arith                             -- a new syntax category (nonterminal)
syntax num : arith
syntax:50 arith:50 " + " arith:51 : arith
syntax "(" arith ")" : arith
syntax " ⟪ " arith " ⟫ " : term                      -- embed it in terms

elab "anything!" : term => do …                      -- elaborator: Syntax → Expr with full type info
syntax "#count_constants " ident : command
elab_rules : command
  | `(#count_constants%$tok $x) => do …
elab_rules : term <= expected                         -- receive the expected type
  | `(anything!) => do …
```

Syntax combinators in `syntax` rules: `x*`, `x+`, `x?`, `x,*`, `x,+`, `x,*,?` (trailing comma), `sepBy(p, "sep")`, `p <|> q`, `atomic(p)`, `!p`, `&"word"` (non-reserved keyword), `ident`, `num`, `str`, `term:prec`, `ppSpace`/`ppLine` (printing hints), `withPosition(p)`, `colGt`, `colGe`, `colEq`, `lineEq`.

### Quotation and antiquotation

```lean
`(1 + $x)                 -- term quotation (default category)
`(tactic| simp [$h])      -- category-tagged quotation
`(command| def $n := 1)
$x                        -- splice one node
$x:ident  $n:num          -- splice with a category annotation (also usable in patterns)
$xs,*                     -- splice a comma-separated array
$[: $ty]?                 -- optional group
$[$xs]*                   -- repeated group
#%$tok                    -- `%$tok`: bind the token itself (for positions)
mkIdent `foo              -- deliberately unhygienic identifier
```

Quotations are **hygienic**: identifiers a macro introduces get macro scopes and cannot capture user names; globals are pre-resolved at the quotation site.

### Attributes **(real, manual *Attributes*)**

```lean
@[simp] theorem add_zero' (n : Nat) : n + 0 = n := rfl      -- attribute as a modifier
@[simp, inline] def f := 1                                  -- several
@[local simp] theorem t1 : … := …                           -- local: this section only
@[scoped simp] theorem t2 : … := …                          -- scoped: when the namespace is open
attribute [simp] Nat.add_comm                               -- add to an existing declaration
attribute [-simp] Nat.add_comm                              -- erase
attribute [local instance] myInst
```

Common core attributes: `simp`, `grind` (with modifiers `=`, `→`, `←`, `cases`, …), `ext`, `induction_eliminator`, `match_pattern`, `reducible`, `irreducible`, `semireducible`, `instance`, `default_instance`, `inline`, `noinline`, `macro_inline`, `specialize`, `csimp`, `implemented_by`, `extern`, `export`, `never_extract`, `expose`, `deprecated` (`@[deprecated newName (since := "2026-01-01")]`), `inherit_doc`, `coe`, `app_unexpander`, `macro`, `term_elab`, `command_elab`, `tactic`, `spec` (Hoare triples), `widget_module` (ProofWidgets).

### Compile-time code

```lean
#eval show MetaM Unit from do logInfo "at compile time"   -- #eval runs CoreM/MetaM/TermElabM/CommandElabM
run_cmd logInfo "hi"                                       -- run a CommandElabM block
run_meta Lean.Meta.inferType (mkConst ``Nat.zero)
initialize counter : IO.Ref Nat ← IO.mkRef 0               -- runs when the module is imported
builtin_initialize …                                       -- compiler-internal variant
register_option my.opt : Bool := { defValue := false, descr := "…" }
set_option maxHeartbeats 400000 in theorem big : … := …
#print Nat.add   #print axioms foo   #print equations f    -- inspection
include_str "data.txt"                                    -- file contents as a String literal at compile time
```

Reflection forms: `` `name `` and ``` ``name ```, `decl_name%`, `type_of% e`, `ToExpr`/`Quote` classes, `TypeName`/`Dynamic` at run time (monomorphic only).

---

## 15. Specification and proof syntax

### Propositions and declarations

```lean
theorem add_comm' (a b : Nat) : a + b = b + a := Nat.add_comm a b   -- statement required
example : 2 + 2 = 4 := rfl                                           -- anonymous, checked, discarded
example (p q : Prop) (hp : p) (hq : q) : p ∧ q := ⟨hp, hq⟩         -- anonymous constructor for And
example (h : p ∧ q) : q ∧ p := ⟨h.2, h.1⟩
example : ∃ n : Nat, n > 3 := ⟨4, by decide⟩
example (h : a = b) (hb : P b) : P a := h ▸ hb                      -- rewrite with ▸
example : (fun (x : Nat) => x) = id := funext fun _ => rfl
theorem by_pattern : ∀ b : Bool, (b || b) = b                       -- proof by pattern matching
  | true => rfl
  | false => rfl
-- `lemma` is (Mathlib); core uses `theorem`
```

Logic notation: `True`, `False`, `¬p`, `p ∧ q`, `p ∨ q`, `p → q`, `p ↔ q`, `∀ x, p x`, `∃ x, p x`, `∃! x, p x` (Mathlib), `a = b`, `a ≠ b`, `HEq a b`/`a ≍ b`, `Decidable p`, `decide p`.

### Term-mode proof helpers **(real, manual *Proofs*, `Init/NotationExtra.lean`)**

```lean
example (h1 : a < b) (h2 : b ≤ c) (h3 : c = d) : a < d :=
  calc a < b := h1
    _ ≤ c := h2
    _ = d := h3
show p from h                 -- state the goal
have h : x > 0 := by omega    -- intermediate fact
suffices h : q by exact f h   -- reduce the goal
‹x > 0›                       -- the hypothesis of this type, found by assumption
?_                            -- synthetic hole: becomes a new goal under `refine`
sorry                         -- admit (adds sorryAx)
```

### Tactic syntax **(real, manual *Tactic Reference*, *The Tactic Language*)**

```lean
theorem ex (p q : Prop) (hp : p) (hq : q) : p ∧ q := by   -- `by` switches to tactics anywhere a term is expected
  constructor
  · exact hp                  -- `·` (or `.`) focuses the first goal
  · exact hq
```

Each tactic below, with the forms it takes:

```lean
-- introducing and closing
intro x y h                   -- intro patterns: intro ⟨a, b⟩, intro (x : Nat)
intros
rintro ⟨a, b⟩ | c             -- intro with rcases patterns
exact e
apply f                        -- leaves goals for f's remaining arguments
refine ⟨?_, ?_⟩                -- only ?_ holes become goals
constructor                    -- first matching constructor (4.35: warns if several; constructor! old behaviour)
left; right                    -- Or.inl / Or.inr
exists 4                       -- ∃ witness (Mathlib also has `use`)
rfl                            -- reflexivity (Eq, Iff, HEq, any @[refl] relation)
trivial  assumption  contradiction  exfalso
exact?  apply?  rw?            -- library search; prints a replacement call

-- case analysis and induction
cases h                        -- or: cases h with | inl a => … | inr b => …
rcases h with ⟨a, b⟩ | ⟨c, rfl⟩   -- nested patterns, `rfl` substitutes
obtain ⟨x, hx⟩ := h            -- destructure a hypothesis
induction n with
  | zero => simp
  | succ k ih => omega
induction xs generalizing ys   -- generalize before inducting
fun_induction f x              -- induction following f's recursion (also fun_cases)
by_cases h : x = 0             -- two goals, with h : x = 0 and h : ¬x = 0
split                          -- split an if/match in the goal
if h : c then tac1 else tac2   -- tactic-level if (= by_cases)
match h with | .inl a => tac | .inr b => tac
nofun  nomatch h
injection h with h1 h2
subst h                        -- substitute a variable using h : x = e

-- rewriting and simplification
rw [h, ← h', Nat.add_comm a b] at h2 ⊢   -- rewrite left-to-right (← reverses); `at` locations, ⊢ = goal
rwa [h]                        -- rw then assumption
simp                           -- default simp set
simp only [foo, bar] at h *    -- only these lemmas; `at *` everywhere
simp [*] at *                  -- use all hypotheses
simp?                          -- print the `simp only` call it used
simp +arith -zeta              -- config: +opt / -opt / (opt := v)   (4.25 syntax)
simp (config := { maxSteps := 1000 })
simp_all  simpa using h  dsimp  unfold f g  delta f
norm_cast  push_cast  exact_mod_cast e
conv => lhs; rw [Nat.add_comm]       -- rewrite a chosen subterm
conv at h => …  conv in (a + b) => …
cbv                            -- call-by-value evaluation (4.30, experimental); cbv at h
change T                       -- replace goal by a defeq goal
calc a = b := h1               -- calc as a tactic
  _ = c := h2

-- decision procedures and automation
omega                          -- linear Nat/Int arithmetic
decide                         -- evaluate a Decidable instance; decide +kernel
native_decide                  -- compiled evaluation; adds an axiom (needs trustEvalAsAxioms)
grind                          -- E-graph + arithmetic/ring solvers; grind [f, g], grind only [...]
grind?                         -- prints a minimal grind only call
grind => instantiate; cases #3f5e; lia   -- interactive mode (4.25)
bv_decide                      -- bit-blast to SAT, LRAT-checked
bv_omega  ac_rfl  ac_nf  epr   -- epr: decidable first-order fragment via bv_decide (4.37)
funext x  ext x  congr 1

-- managing hypotheses and goals
have h : P := by tac           -- also `have := e`, `have ⟨a, b⟩ := e`
suffices h : P by tac
show P                         -- also selects a goal that matches
specialize h 3                 -- also specialize h (y := v)  (4.31)
generalize hx : f x = y
clear h  rename_i a b  revert h  replace h : P := e
case inl h => tac              -- by case tag; case _ => …
next a b => tac                -- next goal, naming inaccessible hyps
all_goals tac  any_goals tac  focus tac
on_goal 2 => tac  pick_goal 2  swap  rotate_left    -- (Mathlib for on_goal/pick_goal/swap)

-- combinators
tac1 <;> tac2                  -- run tac2 on every goal tac1 produces
first | tac1 | tac2            -- first that succeeds
try tac                        -- never fails
repeat tac                     -- until failure; repeat' / repeat1' / iterate n tac
fail "msg"  fail_if_success tac
(tac1; tac2)                   -- grouping
with_reducible tac  with_unfolding_all tac
done  skip  sorry  admit  trace_state  dbg_trace "x"  show_term tac
```

### Termination clauses

```lean
termination_by x y => (x, y)      -- measure (well-founded)
termination_by structural xs      -- force structural recursion on xs
termination_by?                   -- print the inferred measure
decreasing_by simp_wf; omega      -- prove the decrease goals yourself
partial_fixpoint  coinductive_fixpoint  inductive_fixpoint   -- fixpoint definitions
```

### Grind annotations **(real, folder [verification](verification.md#grind-an-smt-style-tactic-that-emits-kernel-proofs))**

```lean
@[grind =] theorem gf (x : Nat) : g (f x) = x := by simp [f, g]
@[grind →] axiom Rtrans {x y z : Int} : R x y → R y z → R x z
grind_pattern fMono => f x, f y where
  guard x ≤ y
  x =/= y
attribute [grind cases] Not30
```

### Hoare triples, `vcgen` and function contracts (experimental)

```lean
-- Hoare triple over any monad with a WP instance; @[spec] registers it (real, folder verification)
@[spec] theorem better_double_spec {Q : Unit → Nat → Prop} :
    ⦃ fun s => Q () (2 * s) ⦄ double ⦃ Q ⦄

example : … := by vcgen [bump] … with finish     -- vcgen 4.35 (experimental), replaces mvcgen

-- Function contracts (4.34–4.36, experimental: set_option experimental.intrinsic true)
-- (real, 4.34 and 4.36 release notes)
def sumIntoState (xs : List Nat) : StateM Nat Unit
  requires s => s = 0
  ensures _ s => s = xs.sum
  := do
  for x in xs invariant pref _ s => s = pref.sum do   -- loop invariant: consumed prefix, rest, state
    modify (· + x)

def safeDiv (a b : Nat) : Except String Nat
  ensures r => r = a / b
  throws e => e = "division by zero" ∧ b = 0          -- 4.36
  := do
  if b = 0 then throw "division by zero"
  return a / b
#check safeDiv.spec   -- ⦃⊤⦄ safeDiv a b ⦃fun r => r = a / b; fun e => e = "division by zero" ∧ b = 0⦄

def push (x : Nat) : ExceptT String (StateM (List Nat)) Unit
  given (xs : List Nat)                                -- logical variables (4.35)
  requires s => s = xs
  ensures _ s => s = x :: xs
  throws e s => e = "full" ∧ s = xs
  := do
  let s ← get
  if s.length ≥ 3 then throw "full"
  set (x :: s)

-- inside do: `assert P` (4.34), `while c invariant exit s => … decreasing … do`, and
-- verification-only state: `erased x := e`, `erased mut x := e`, `erased x ← act` (4.35)
```

### Tests as syntax

```lean
example : fib 10 = 89 := by decide          -- checked on every build
/-- info: 2 -/                              -- the doc comment holds the expected messages
#guard_msgs in
#eval 1 + 1
/-- error: Unknown identifier `x` -/
#guard_msgs in
example : α := x
#check_failure (1 + "a")                    -- succeeds only if elaboration fails
#guard_panic in #eval ([] : List Nat).head!  -- expects a panic (unverified exact output)
```

---

## 16. Foreign interface

```lean
@[extern "lean_sha256"]                                   -- call a C function (C ABI only)
opaque sha256 (data : @& ByteArray) : ByteArray          -- @& = borrowed (b_lean_obj_arg in C)

@[extern "my_add"] def myAdd (a b : UInt32) : UInt32 := a + b   -- extern with a Lean reference body

@[export my_lean_fn] def myLeanFn (n : UInt64) : UInt64 := n + 1   -- expose to C under a fixed symbol

opaque MyHandle : Type                                    -- opaque type for a C pointer (often via
                                                          -- NonemptyType + lean_external_object)
```

```c
lean_obj_res lean_sha256(b_lean_obj_arg data);   // lean.h ownership typedefs: lean_obj_arg, b_lean_obj_arg, lean_obj_res
```

**(sketch, folder [runtime](runtime.md#borrowing-extern-export))** The FFI is documented as unstable. There are no struct-by-value arguments, no JavaScript or Wasm target, and no per-target declaration forms besides the C/LLVM backends. Lake builds C sources with `extern_lib`/`moreLinkArgs` in the package config.

---

## 17. Language-specific forms

### Conversion tactic mode (`conv`) **(real, manual *Targeted Rewriting with conv*)**

```lean
example (a b c : Nat) : a * (b + c) = a * (c + b) := by
  conv =>
    lhs              -- focus the left-hand side
    arg 2            -- its second argument
    rw [Nat.add_comm]
```

Navigation commands: `lhs`, `rhs`, `arg i`, `enter [1, 2]`, `fun`, `ext x`, `pattern p`, `skip`, `rfl`, then any rewriting tactic.

### Coercions

```lean
instance : Coe Even Nat where coe := Even.number              -- ↑e inserted automatically
instance : CoeFun Writer (fun w => w.Writes → String → String) where coe w := w.write
instance : CoeSort Group Type where coe g := g.carrier
instance : CoeDep (List α) (x :: xs) (NonEmptyList α) where coe := ⟨x :: xs, by simp⟩
#check ((3 : Nat) : Int)        -- coercion by ascription
#check (↑(3 : Nat) : Int)       -- explicit ↑
```

### Decidability bridges Prop and Bool

```lean
#eval decide (2 < 3)                 -- Prop → Bool via Decidable
example : 2 < 3 := by decide
if h : x ∈ xs then … else …          -- needs Decidable (x ∈ xs)
instance : DecidablePred Even := fun n => decidable_of_iff _ (even_iff n)   -- (sketch)
```

### Universe-polymorphic and auto-bound declarations

```lean
def Pair.swap {α : Type u} {β : Type v} (p : α × β) : β × α := (p.2, p.1)   -- u v auto-bound
#check @Pair.swap.{0, 1}
```

### Proof-carrying indexing (`GetElem`)

```lean
xs[i]          -- needs a proof of i < xs.size from context (get_elem_tactic)
xs[i]'h        -- explicit proof h
xs[i]?         -- Option
xs[i]!         -- panics if out of range
m[k]?          -- also maps (Std.HashMap) via GetElem?
```

### Interactive commands

```lean
#check e          #check_failure e      #reduce e        #reduce (proofs := true) e
#eval e           #eval! e              #print c         #print axioms c
#print equations f                      #synth C α       #where           #version
#time cmd         #exit                 #guard_msgs in cmd
```

### Lake configuration (Lean DSL) *(unverified beyond the TOML form in §13)*

```lean
import Lake
open Lake DSL

package greeting
@[default_target] lean_exe greeting where root := `Main
lean_lib Greeting
require mathlib from git "https://github.com/leanprover-community/mathlib4"
```

---

## 18. A complete file

**(sketch)** A small bank-account module: a structure with an invariant, an inductive command type, a pure state machine, `do` code in `IO`, notation, a type class, a theorem with tactics, and tests.

```lean
import Std.Data.HashMap
open Std (HashMap)

namespace Bank

/-- Account balances in cents; the invariant forbids overdrafts. -/
structure Account where
  owner   : String
  balance : Nat
deriving Repr, BEq

inductive Cmd where
  | deposit (who : String) (amt : Nat)
  | withdraw (who : String) (amt : Nat)
  | transfer (src dst : String) (amt : Nat)
deriving Repr

inductive BankError where
  | unknown (who : String)
  | insufficient (who : String) (need avail : Nat)
deriving Repr, BEq

abbrev Ledger := HashMap String Account
abbrev BankM := StateT Ledger (Except BankError)

/-- `who ⟶ f` updates one account or fails. -/
def update (who : String) (f : Nat → Except BankError Nat) : BankM Unit := do
  let some acct := (← get)[who]? | throw (.unknown who)
  let bal ← f acct.balance
  modify (·.insert who { acct with balance := bal })

def debit (who : String) (amt : Nat) (bal : Nat) : Except BankError Nat :=
  if amt ≤ bal then .ok (bal - amt) else .error (.insufficient who amt bal)

def step : Cmd → BankM Unit
  | .deposit who amt  => update who (fun b => pure (b + amt))
  | .withdraw who amt => update who (debit who amt)
  | .transfer s d amt => do
    update s (debit s amt)
    update d (fun b => pure (b + amt))

def runAll (cmds : List Cmd) (l : Ledger) : Except BankError Ledger :=
  (cmds.forM step).run l |>.map (·.2)

/-- Withdrawing what you have never fails. -/
theorem debit_ok (who : String) (b : Nat) : debit who b b = .ok 0 := by
  simp [debit]

theorem debit_le (who : String) (amt b r : Nat) (h : debit who amt b = .ok r) : r ≤ b := by
  unfold debit at h
  split at h <;> simp_all <;> omega

def demo : Ledger :=
  HashMap.ofList [("ann", ⟨"ann", 100⟩), ("bob", ⟨"bob", 5⟩)]

/-- info: Except.error (Bank.BankError.insufficient "bob" 50 5) -/
#guard_msgs in
#eval (runAll [.withdraw "bob" 50] demo).map (·.toList)

end Bank

def main : IO Unit := do
  match Bank.runAll [.transfer "ann" "bob" 30, .withdraw "bob" 10] Bank.demo with
  | .ok l =>
    for (name, acct) in l.toList do
      IO.println s!"{name}: {acct.balance}"
  | .error e => IO.eprintln s!"error: {repr e}"
```

---

## 19. Syntax that changed recently or is unstable

| Version | Change |
| --- | --- |
| 4.22 (2025-08) | `grind` tactic; polymorphic ranges `a...b`, `a...=b`, `a...*`, `*...b` and slices `xs[a...b]`; `let_fun` syntax deprecated in favour of `have`; `let`/`have` syntax unified; the module system (`module`, `public`, `meta import`, `@[expose]`) appears as experimental; new compiler (LCNF) by default |
| 4.25 | `coinductive` command with constructor syntax; `grind => …` interactive mode; tactic config parsing requires `(opt := v)` |
| 4.26 | `doElem_elab` attribute and option `backward.do.legacy` added (inactive) |
| 4.28 | `Std.Range` and `[a:b]` notation moved to `Std.Legacy.Range`; use `a...b` |
| 4.29 | New extensible `do` elaborator, opt-in (`set_option backward.do.legacy false`); `let pat := e \| otherwise` now scopes over the following sequence |
| 4.29–4.30 | `deriving noncomputable instance … for …` |
| 4.30 | `cbv` tactic (experimental) with `at` locations; `idbg e` (experimental); user `@&` honoured on ordinary definitions; `@&` on `@[export]` is an error |
| 4.31 | `while let p := e do`, `while let p ← e do`; `deprecated_syntax` command; `specialize h (y := v)` |
| 4.32 | New `do` elaborator **default** (needs `Pure`; `do match` non-dependent unless `(dependent := true)`; unreachable code is a warning); `do←` effect forwarding |
| 4.34 | Function contracts `requires`/`ensures`, loop `invariant`, `assert` in `do` (experimental, `set_option experimental.intrinsic true`) |
| 4.35 | `vcgen` replaces `mvcgen` (deprecated); `given` clause; `erased` do state; match-alternatives form of `ensures` removed; `constructor` warns on ambiguity, `constructor!` keeps old behaviour; range notation precedence changed; `markLinear` |
| 4.36 | `throws` clauses in contracts; core `html%{…}` HTML literals |
| 4.37 | `epr` tactic; `vcgen +jp` option; `grind` case-split bound by total branches |

Still marked experimental at 4.37.1: `vcgen`, function contracts and loop clauses, `cbv`, `idbg`. Long-deprecated Lean 3 forms (`begin … end`, `λ x, e`, `assume`, `from` as a tactic) do not parse in Lean 4.

---

## Sources

- *The Lean Language Reference* (4.38.0-rc2 build, read from a local copy 2026-12-20): https://lean-lang.org/doc/reference/latest/ — `Source-Files-and-Modules`, `Namespaces-and-Sections`, `Definitions/*` (`Modifiers`, `Headers-and-Signatures`, `Definitions`, `Theorems`, `Example-Declarations`, `Recursive-Definitions`), `Terms/*` (`Identifiers`, `Function-Types`, `Functions`, `Function-Application`, `Numeric-Literals`, `Conditionals`, `Pattern-Matching`, `Holes`, `Type-Ascription`), `The-Type-System/Inductive-Types`, `The-Type-System/Universes`, `Type-Classes/*`, `Coercions/*`, `Functors___-Monads-and--do--Notation/Syntax`, `Basic-Types/*` (`Strings`, `Characters`, `Ranges`, `Bitvectors`, `Tuples`, `Subtypes`), `Tactic-Proofs/*` (`The-Tactic-Language`, `Tactic-Reference`, `Targeted-Rewriting-with--conv`), `Notations-and-Macros/*` (`Custom-Operators`, `Precedence`, `Notations`, `Macros`, `Defining-New-Syntax`, `Elaborators`), `Attributes`, `Interacting-with-Lean`, `Run-Time-Code/Foreign-Function-Interface`, `Build-Tools-and-Distribution/Lake`.
- Lean 4 parser and notation sources at tag `v4.37.1`: https://github.com/leanprover/lean4/tree/v4.37.1/src — `Lean/Parser/Term.lean`, `Lean/Parser/Command.lean`, `Lean/Parser/Do.lean`, `Init/Notation.lean`, `Init/NotationExtra.lean`, `Init/Core.lean`, `Init/Prelude.lean`, `Init/Tactics.lean`, `Init/Conv.lean`.
- Lean release notes v4.22.0–v4.37.0: https://lean-lang.org/doc/reference/latest/releases/
- *Theorem Proving in Lean 4*: https://lean-lang.org/theorem_proving_in_lean4/ and *Functional Programming in Lean*: https://lean-lang.org/functional_programming_in_lean/
- This folder's pages: [type-system](type-system.md), [metaprogramming](metaprogramming.md), [verification](verification.md), [effects](effects.md), [runtime](runtime.md), [memory](memory.md), [tooling](tooling.md).
