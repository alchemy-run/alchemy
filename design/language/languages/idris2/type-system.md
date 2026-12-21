# Idris 2: type system

Idris 2 has full dependent types (types are ordinary values, computed by ordinary functions), indexed families, propositional equality with `rewrite` and `with`, a totality checker that is off by default for termination, and one feature no other production language has: a **quantity** (`0`, `1` or unrestricted) on every binder, taken from Quantitative Type Theory (QTT). Quantity `0` is how the compiler knows what to erase; quantity `1` is linearity. Interfaces are records found by the same proof search as `auto` implicits. The logic is not consistent today: `Type : Type`, and twelve open issues carry the label "safety: proof of false". Back to [overview](overview.md). Type-level functions, mapped/literal types and elaborator reflection are on [metaprogramming](metaprogramming.md); proofs and trust on [verification](verification.md); what quantities do to memory on [memory](memory.md).

Version read: the reference documentation and libraries at commit `0f3cee3` (2026-12-19, after v0.8.0). Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not compiled. Error messages are real compiler output quoted from the documentation or the compiler's test suite.

---

## 1. Values and data

### Primitive types

The primitives are `Int`, `Integer` (arbitrary precision), `Int8`…`Int64`, `Bits8`…`Bits64`, `Double`, `Char`, `String` and `Ptr`. Everything else, including `Bool`, `Nat` and `List`, is declared in the Prelude. Numeric and string literals are overloaded through `fromInteger`/`fromString` (see [§4](#4-literals-and-overloading)).

```idris
x : Int                 -- (real, tutorial "Types and Functions")
x = 94

foo : String
foo = "Sausage machine"
```

`Int`'s width is a property of the backend, not of the language: on the JavaScript backends `Int` is now a 32-bit `Number`, on Chez it is a 64-bit fixnum. The JS documentation advises the explicitly sized types "unless you have good reasons to do otherwise", because they "are supposed to behave the same across all backends" ([runtime](runtime.md#javascript)).

### Algebraic data types and indexed families

A `data` declaration gives the type constructor's type and each constructor's type, GADT-style; the Haskell-style form is sugar. **Parameters** are arguments that are the same in every constructor; **indices** vary per constructor, and matching on a constructor refines them.

```idris
data Nat = Z | S Nat                          -- (real, tutorial)
data List a = Nil | (::) a (List a)

data Vect : Nat -> Type -> Type where         -- indexed by Nat, parameterised by Type
   Nil  : Vect Z a
   (::) : a -> Vect k a -> Vect (S k) a

data Fin : Nat -> Type where                  -- 0 .. n-1
   FZ : Fin (S k)
   FS : Fin k -> Fin (S k)

index : Fin n -> Vect n a -> a                -- no Nil case: Fin Z is empty
index FZ     (x :: xs) = x
index (FS k) (x :: xs) = index k xs
```

A wrong body is a unification error at the index:

```
(real, tutorial: (++) with `x :: xs ++ xs`)
Vect.idr:7:26--8:1:While processing right hand side of Main.++ at Vect.idr:7:1--8:1:
When unifying plus k k and plus k m
Mismatch between:
        k
and
        m
```

`Nat` is unary in the logic but is compiled to `Integer`: any type with a nullary constructor and a strict one-argument successor is detected automatically, and `%builtin Natural` forces it ([runtime](runtime.md#nat-and-transform)). Lean does the same for its own `Nat` only.

### Records, dependent records, dependent pairs

Records generate a constructor, projections (`p.field` and prefix `field p`) and first-class update syntax. Fields can depend on earlier fields; a dependent update must change all related fields at once, because update is compiled to a dependent `case`.

```idris
record WrapVect a where                       -- (real, "Changes since Idris 1")
  constructor MkVect
  purpose : String
  length : Nat
  content : Vect length a

addEntry : String -> WrapVect String -> WrapVect String
addEntry val = { length $= S, content $= (val ::) }

vec : (n : Nat ** Vect n Int)                 -- Σ-type sugar: DPair Nat (\n => Vect n Int)
vec = (_ ** [3, 4])
```

There is no structural record typing and no row polymorphism: records are nominal, single-constructor data types. Structural records are a library pattern over a computed type ([metaprogramming](metaprogramming.md#mapped-types-as-functions-on-schemas)).

### Codata and laziness

Evaluation is strict. `Lazy a` and `Inf a` are compiler-known primitives; the elaborator inserts `Delay`/`Force` where the types disagree (turn off with `%auto_lazy off`). `Inf` marks a constructor argument as possibly infinite, which the totality checker uses for productivity.

```idris
data Stream : Type -> Type where              -- (real, tutorial)
  (::) : (e : a) -> Inf (Stream a) -> Stream a

ones : Stream Nat
ones = 1 :: ones

ifThenElse : Bool -> Lazy a -> Lazy a -> a
```

The FAQ's reason for strictness is the stated long-term goal: "to be able to write efficient and verified low level code such as device drivers and network infrastructure", with the representation of every value visible in its type (`Int` is a value, `Lazy Int` is a computation).

---

## 2. Quantities: 0, 1 and unrestricted on every binder

### The rule

Every bound variable (function argument, pattern variable, `let`, constructor field) has a **quantity**, also called a **multiplicity**: `0` (erased: may appear in types and proofs, never at run time), `1` (linear: used exactly once at run time) or unrestricted (ω, the default for explicit binders). Implicitly bound variables default to `0`. Hole types print the quantity of everything in scope.

```idris
append : Vect n a -> Vect m a -> Vect (n + m) a          -- (real, "Multiplicities")
append xs ys = ?append_rhs
```

```
Main> :t append_rhs
 0 m : Nat
 0 a : Type
 0 n : Nat
   ys : Vect m a
   xs : Vect n a
-------------------------------------
append_rhs : Vect (plus n m) a
```

Written out, the signature is `{0 n : Nat} -> {0 m : Nat} -> {0 a : Type} -> Vect n a -> Vect m a -> Vect (n + m) a` ([Brady 2021](#sources), §3.1). The two defaults, "explicitly written → ω, omitted → 0", were chosen because in Idris 1 practice implicit type-level variables were almost always compile-time only.

### What counts as a use

The paper's summary: a variable is "used" when it appears "in the body of a definition (that is, not a type declaration), in an argument position with multiplicity 1 or ω". For a data value, a use is a pattern match; for a function, an application. Types are checked at quantity 0, so mentioning a variable in a type is never a use. This single rule is what lets one system have both dependency and linearity, and is QTT's contribution (McBride 2016 fixed by Atkey 2018).

```idris
insert : a -> (1 xs : List a) -> (0 _ : Ordered xs) -> List a     -- (real, Brady 2021 §3.3.1)
-- xs is linear, yet appears in the type of the erased proof: that occurrence is free
```

### Quantity 0: erasure

An argument at `0` is guaranteed absent at run time. The compiler checks it: an erased variable used where a relevant value is needed is rejected.

```idris
vlen : {n : Nat} -> Vect n a -> Nat           -- (real, "Multiplicities")
vlen xs = n                                   -- n asked for at ω, so it is passed at run time

sumLengths : Vect m a -> Vect n a -> Nat
sumLengths xs ys = vlen xs + vlen ys
```

```
(real)
vlen.idr:7:20--7:28:While processing right hand side of Main.sumLengths at vlen.idr:7:1--10:1:
m is not accessible in this context
```

You cannot match on an erased argument unless its value is forced by another argument:

```idris
badNot : (0 x : Bool) -> Bool                 -- (real)
badNot False = True
badNot True = False
-- badnot.idr:2:1--3:1:Attempt to match on erased argument False in Main.badNot

data SBool : Bool -> Type where
     SFalse : SBool False
     STrue  : SBool True

sNot : (0 x : Bool) -> SBool x -> Bool        -- fine: SBool x determines x
sNot False SFalse = True
sNot True  STrue  = False
```

Whole definitions can be erased. `0 f : …` declares a function usable only in erased positions (types, proofs, other erased definitions); `Control.App`'s `Has` is one.

```idris
0 test : Fin k -> Nat                         -- (real, tests/idris2/linear/linear006)
test i = k

0 baz : Nat
baz = test foo -- fine!

bar : Nat
bar = test foo -- bad!
```

```
(real)
Error: While processing right hand side of bar. Main.test is not accessible in this context.
```

The paper's run-length-encoding example shows why erasure in the type matters for programs, not just proofs: the uncompressed list is an erased index (`0 xs : List ty`), so a correct `uncompress` must rebuild it, and its type, `RunLength xs -> Singleton xs`, proves the rebuilt list equals the index.

```idris
data RunLength : List ty -> Type where        -- (real, Brady 2021 §3.2.2)
  Empty : RunLength []
  Run : (n : Nat) -> (x : ty) -> (rle : RunLength more) ->
        RunLength (rep (S n) x ++ more)

uncompress : RunLength xs -> Singleton xs
uncompress Empty = Val []
uncompress (Run n x y) = let Val ys = uncompress y in
                         Val (x :: (rep n x ++ ys))
```

How to see what was erased: `:t` on a hole shows quantities; `:di name` prints "Erasable Arguments" among its debug fields; `--dumpcases`/`--dumpanf` show the compiled code with erased arguments gone. Erased constructor fields are removed entirely; erased function arguments are replaced by a placeholder (`'erased` in Scheme, `undefined` in JS). Details in [memory §14](memory.md#14-proofs-and-erasure).

### Relevant types and parametricity

Erasure is about quantity, not about being a type. A type argument at ω is a run-time value you can match on; a function is only parametric in `a` when `a` has quantity 0.

```idris
id    : a -> a                                -- (real, "Multiplicities")
notId : {a : Type} -> a -> a                  -- a is relevant: notId may inspect it

notId {a = Integer} x = x + 1
notId x = x
-- Main> notId 93   ==> 94
-- Main> notId "???" ==> "???"
```

The docs: "it is merely a coincidence that, in non-dependently typed languages, types are *irrelevant* and get erased, and values are *relevant*… Types can be relevant, values (such as the `n` index to vectors) can be irrelevant." This is Idris 2's form of runtime type inspection ([metaprogramming](metaprogramming.md#4-runtime-reflection)).

### Quantity 1: linearity

A function `f : (1 x : a) -> b` promises: if `f x` is used exactly once, `x` is used exactly once. Holes show a linear variable's quantity dropping to `0` once it has been consumed.

```idris
duplicate : (1 x : a) -> (a, a)               -- (real, "Multiplicities")
duplicate x = (x, ?help)
```

```
Main> :t help
 0 a : Type
 0 x : a
-------------------------------------
help : a
```

```
(real)   duplicate x = (x, x)
pmtype.idr:2:15--8:1:While processing right hand side of Main.duplicate at pmtype.idr:2:1--8:1:
There are 2 uses of linear name x
```

Forgetting a linear value is the dual error; the current compiler prints it with a source excerpt and a suggestion:

```
(real, tests/idris2/linear/linear007)
Error: While processing right hand side of foo. There are 0 uses of linear name y.

LCase:11:11--13:41
 11 |     = let 1 test = the MyNat $ case z of
 12 |                         MyZ => MyZ
 13 |                         (MyS k) => MyS z

Suggestion: linearly bounded variables must be used exactly once.
```

Quantities sit on binders, so they also sit on constructor fields. The paper's intuition for data is the same as for functions: "if `MkLin x` is used once, then `x` is used once".

```idris
data Lin : Type -> Type where                 -- (real, "Multiplicities")
     MkLin : (1 _ : a) -> Lin a

data Unr : Type -> Type where
     MkUnr : a -> Unr a

getLin : (1 _ : Lin a) -> a                   -- x is linear in the body
getLin (MkLin x) = ?howmanyLin                --  1 x : a

getUnr : (1 _ : Unr a) -> a                   -- x is unrestricted in the body
getUnr (MkUnr x) = ?howmanyUnr                --    x : a
```

### Linear is not unique

The paper is explicit: "A function which takes an argument with multiplicity 1 promises that it will not share the argument in the future; there is no requirement that it has not been shared in the past." An unrestricted value can be passed to a linear parameter. So `(1 x : a)` alone never licenses mutating `x` in place. Libraries get uniqueness by making the only constructor of a resource hand it to a linear continuation ([memory §6](memory.md#6-linearity-affinity-uniqueness-in-the-types)).

```idris
newDoor    : (1 p : (1 d : Door Closed) -> IO ()) -> IO ()      -- (real, "Multiplicities")
openDoor   : (1 d : Door Closed) -> Door Open
closeDoor  : (1 d : Door Open) -> Door Closed
deleteDoor : (1 d : Door Closed) -> IO ()

doorProg : IO ()
doorProg = newDoor $ \d =>
             let d' = openDoor d
                 d'' = closeDoor d' in
                 putStrLn "What could possibly go wrong?"
-- Door.idr:15:19--15:38:While processing right hand side of Main.doorProg at Door.idr:13:1--17:1:
-- There are 0 uses of linear name d''
```

### What quantities cannot do yet

There is no quantity polymorphism. The FAQ explains why the Prelude has almost no linear types: with `id : (1 _ : a) -> a`, `map id xs` no longer typechecks because `map` expects an unrestricted function. "Until then, we consider linearity an experimental new feature… if you don't want to use linearity, its presence mustn't impact the way you write programs." Library code works around the missing polymorphism by computing the continuation type from a `Usage` value:

```idris
ContType io None u_k a b = (0 _ : a) -> L io {use=u_k} b     -- (real, libs/linear/Control/Linear/LIO.idr)
ContType io Linear u_k a b = (1 _ : a) -> L io {use=u_k} b
ContType io Unrestricted u_k a b = a -> L io {use=u_k} b
-- "Perhaps multiplicity polymorphism would make it neater, but we don't have that (yet?)"
```

There is also no **multiplicity subtyping** (using a linear function where an unrestricted one is expected). It existed briefly and was removed in v0.3.0: "Removed multiplicity subtyping, as this is unsound and unfortunately causes more problems than it solves. This means you sometimes now need to write linear versions of functions as special cases."

Other limits: no quantities above 1 (Granule-style grades), local definitions see a linear outer variable at quantity 0 ("since we don't know how many times a local definition will be applied"), and `Functor`/`Monad` cannot express "runs the continuation exactly once". The library's linear notation:

```idris
(-@) : Type -> Type -> Type                   -- (real, libs/linear/Data/Linear/Notation.idr)
a -@ b = (1 _ : a) -> b

data (!*) : Type -> Type where                -- "the linear unrestricted modality"
  MkBang : a -> !* a
```

#### Trade-offs

| Choice | Gain | Cost |
| --- | --- | --- |
| Quantity on binders, types checked at 0 | Dependency and linearity in one rule; erasure stated in the signature | Every binder carries a decision; no inference of extra erasure (Idris 1 inferred it by whole-program analysis) |
| Implicits default to 0 | Common case is free | Porting code that read an implicit at run time needs `{n : _}` edits everywhere |
| Linear, not unique | Linear and non-linear code compose (paper: "much easier to combine" than Idris 1's uniqueness types) | No in-place update guarantee from the type alone |
| No quantity polymorphism | Simple core | Three `pure`s, computed continuation types, a Prelude without linear signatures |

---

## 3. Dependent types in use

### Types computed by functions

Types are first-class values. A function returning `Type` can be used wherever a type is expected; the type checker evaluates it (only if it is total).

```idris
isSingleton : Bool -> Type                    -- (real, tutorial)
isSingleton True = Nat
isSingleton False = List Nat

mkSingle : (x : Bool) -> isSingleton x
mkSingle True = 0
mkSingle False = []
```

`printf`, schema-typed records, typed state machines and protocol types are all this one mechanism; they are on [metaprogramming](metaprogramming.md#1-type-level-computation-is-ordinary-functions).

### Equality, `rewrite`, `replace`

`x = y` is `Equal x y` with one constructor `Refl`; `===` forces homogeneous equality and `~=~` heterogeneous. Definitional equality is "both sides normalise to the same value"; anything else needs a proof.

```idris
plusReducesL : (n:Nat) -> plus Z n = n        -- (real, proofs/definitional)
plusReducesL n = Refl

plusReducesR : (n:Nat) -> plus n Z = n
plusReducesR n = Refl
-- Can't solve constraint between:
--         plus n Z
-- and
--         n

plusReducesZ : (n:Nat) -> n = plus n Z        -- (real, tutorial "Theorem Proving")
plusReducesZ Z = Refl
plusReducesZ (S k) = cong S (plusReducesZ k)
```

`rewrite prf in e` rewrites the expected type of `e` left-to-right with `prf`; `replace` is the underlying eliminator, and its rule argument is erased:

```idris
replace : forall x, y, prop . (0 rule : x = y) -> prop x -> prop y   -- (real, Prelude)
replace Refl prf = prf

sym   : (0 rule : x ~=~ y) -> y ~=~ x
trans : forall a, b, c . (0 l : a = b) -> (0 r : b = c) -> a = c
```

Equality proofs are almost always at quantity 0, which is how they cost nothing at run time. This is the role Lean gives to proof-irrelevant `Prop` ([Lean type-system](../lean4/type-system.md#proof-irrelevance-and-erasure)); Idris 2 has no `Prop` sort and no definitional proof irrelevance, so two proofs of the same equality are not automatically equal.

### `with` and views

`with` matches on an intermediate result and refines the patterns to its left; a **view** is a data type whose constructors describe the forms another value can take, plus a covering function.

```idris
data Parity : Nat -> Type where               -- (real, tutorial "Views")
   Even : {n : _} -> Parity (n + n)
   Odd  : {n : _} -> Parity (S (n + n))

natToBin : Nat -> List Bool
natToBin Z = Nil
natToBin k with (parity k)
   natToBin (j + j)     | Even = False :: natToBin j
   natToBin (S (j + j)) | Odd  = True  :: natToBin j
```

Writing `parity` itself needs a `rewrite` with `plusSuccRightSucc`, because `S j + S j` does not normalise to `S (S (j + j))`. The tutorial calls this "Theorems in Practice": index arithmetic forces small proofs into ordinary programs, the same pain Lean's FPIL describes for `Vector` ([Lean type-system](../lean4/type-system.md#indexed-families-vect-and-fin)). `%syntactic` after `with` abstracts syntactically "at a cost of being less general" when `with` is slow.

### `Dec`, `So` and proofs as programs

`Dec p` is a decision with evidence: `Yes prf` or `No contra`, where `contra : p -> Void`. `DecEq` gives decidable equality; `So b` turns a `Bool` into a proposition.

```idris
data Dec : Type -> Type where                 -- (real, Prelude.Types)
  Yes : (prf : prop) -> Dec prop
  No  : (contra : Not prop) -> Dec prop

data So : Bool -> Type where                  -- (real, Data.So)
  Oh : So True

disjoint : (n : Nat) -> Z = S n -> Void       -- (real, tutorial)
disjoint n prf = replace {p = disjointTy} prf ()
  where
    disjointTy : Nat -> Type
    disjointTy Z = ()
    disjointTy (S k) = Void
```

`Dec` plays the role of Lean's `Decidable` ([Lean type-system](../lean4/type-system.md#decidable)), but `if` takes a `Bool`; there is no automatic `if h : p` that puts a proof in scope.

### Totality: covering by default, total on request

Functions must be **covering** (all patterns handled) by default since Idris 2; termination is checked only for `total` definitions or under `%default total` (or `--total`). Only total functions reduce during type checking; partial ones "can still be used in types, but will not be evaluated further".

```
(real, tutorial)
frommaybe.idr:1:1--2:1:fromMaybe is not covering. Missing cases:
        fromMaybe Nothing

Void> :total empty2
Void.empty2 is possibly not terminating due to recursive path Void.empty2
```

The termination check is size-change: along every recursive path some argument must get syntactically smaller; higher-order calls are not followed. Since v0.8.0 it looks under constructors (`Just xs` < `Just (x :: xs)`, depth set by `%totality_depth`, default 5). Hints are `assert_smaller x y` and `assert_total e`. The docs still warn: "the current implementation has had limited effort put into it so far, so there may still be cases where it believes a function is total which is not. Do not rely on it for your proofs yet!" Compared with Lean's ladder ([Lean type-system](../lean4/type-system.md#3-termination)): Idris has no well-founded recursion with measures in the language (there is a library `Control.WellFounded`), no `partial_fixpoint`, and `partial` is not opaque in the same way: a partial function is a normal definition that simply never unfolds in types.

---

## 4. Literals and overloading

Literals elaborate to calls named by pragmas: `%integerLit fromInteger`, `%stringLit fromString`, `%charLit fromChar`, `%doubleLit fromDouble`. Any function with the right name works, including one that demands a proof by `auto` search. That is how `Fin n` literals are checked at compile time.

```idris
fromInteger : (x : Integer) -> {n : Nat} ->            -- (real, reference "Overloaded literals")
              {auto prf : (IsJust (integerToFin x n))} ->
              Fin n
fromInteger {n} x {prf} with (integerToFin x n)
  fromInteger {n} x {prf = ItIsJust} | Just y = y
```

```
(real)
Main> the (Fin 3) 2
FS (FS FZ)
Main> the (Fin 3) 5
(interactive):1:13--1:14:Can't find an implementation for IsJust (integerToFin 5 3) at:
1	the (Fin 3) 5
```

The same trick makes literal-typed APIs ([metaprogramming](metaprogramming.md#literal-types)). Strings support interpolation (`"\{x}"` via an `Interpolation` interface), raw strings (`#"…"#`) and multi-line `"""` blocks.

---

## 5. Interfaces, `auto` implicits and named implementations

### One search for both

Interfaces are records; implementations are values of those records registered as **hints** (`%hint`); a constraint `C a =>` is an `auto` implicit argument filled by **proof search** (depth-bounded search over local variables, constructors and hints). Idris 1 had two mechanisms; Idris 2 has one.

```idris
interface Show a where                        -- (real, tutorial "Interfaces")
    show : a -> String

Show a => Show (Vect n a) where
    show xs = "[" ++ show' xs ++ "]" where
        show' : forall n . Vect n a -> String
        show' Nil        = ""
        show' (x :: Nil) = show x
        show' (x :: xs)  = show x ++ ", " ++ show' xs

fromMaybe : (x : Maybe a) -> IsJust x => a    -- (real, "Changes since Idris 1"): proof found by the same search
```

Interface parameters default to quantity 0 (`show : {0 a : Type} -> Show a => a -> String`); a parameter needed at run time is annotated (`interface Storable (0 a : Type) (size : Nat) | a`). `| m` marks a **determining parameter**, the parameter used to find the implementation (like a functional dependency). Search waits until determining arguments contain no holes. Knobs: `%auto_implicit_depth` (50), `%search_timeout` (1000 ms), `[search x]` and `[noHints]` options on data types, `%defaulthint`, `%globalhint`.

### Named implementations and explicit passing

Implementations may overlap only if named; `@{name}` passes one explicitly, and `using` picks a named parent.

```idris
[myord] Ord Nat where                         -- (real, tutorial)
   compare Z (S n)     = GT
   compare (S n) Z     = LT
   compare Z Z         = EQ
   compare (S x) (S y) = compare @{myord} x y

-- Main> show (sort @{myord} testList)   ==> "[4, 3, 1]"

[PlusNatMonoid] Monoid Nat using PlusNatSemi where
  neutral = 0
```

Interfaces can also take a user constructor, so an implementation can be built inline at the call site: `getAB { t = MkB (S Z) }`. Compared with Lean ([Lean type-system](../lean4/type-system.md#4-type-classes-and-coercions)): no `outParam`/default-instance machinery and no coercion insertion; Idris has no implicit coercions at all, except `Lazy`/`Force` and literals.

### Implicit generalisation

Any lower-case name in a type that is not applied to arguments is bound as an implicit at quantity 0, even if a global of that name exists. The FAQ's example: with `ty : Type; ty = String` in scope, `append : Vect n ty -> …` still binds a fresh `ty`. `%unbound_implicits off` turns this off. Lean has the same feature (auto-bound implicits) and the same typo risk.

---

## 6. Universes: `Type : Type`

The FAQ is direct: "Idris 2 currently implements `Type : Type`. Don't worry, this will not be the case forever!" Idris 1 had a cumulative hierarchy with inferred levels; the tutorial's Cumulativity section is marked "NOT YET IN IDRIS 2". `Type : Type` makes the logic inconsistent in principle (Girard's paradox: a term of `Void` exists). A Haskell community thread reports that a Hurkens-paradox encoding makes the Idris 2 checker loop rather than finish (secondary source, not verified here). Lean instead has non-cumulative universes with `imax` and an impredicative `Prop` ([Lean type-system](../lean4/type-system.md#prop-type-and-universes)).

What this means for a designer: Idris 2 is a programming language that happens to check proofs, not a logic you can trust for theorems. The proof-of-false issues are listed on [verification](verification.md#known-holes).

---

## 7. Soundness and known holes

| Hole | Where | Status (2026-12-20) |
| --- | --- | --- |
| `Type : Type` | Core | Documented, no universe checking |
| `believe_me : a -> b` | Prelude, `%unsafe` | "can result in segfaults or worse!" |
| `assert_total`, `assert_smaller` | Prelude | Unchecked totality claims |
| `assert_linear : (1 f : a -> b) -> (1 val : a) -> b` | Prelude, `%unsafe`, implemented with `believe_me` | Used inside `System.Concurrency.Linear` |
| Matching on erased values accepted | [#3010](https://github.com/idris-lang/Idris2/issues/3010) | Open, "safety: proof of false"; a 2026 comment derives `boom : Void` |
| Holes solved at unerased quantity compile to bad code | [#3367](https://github.com/idris-lang/Idris2/issues/3367) | Open; program crashes with `erased is not a number` |
| Positivity, coverage, typecase, floats | 12 open issues labelled "safety: proof of false" | Open |
| `writeIORef1` let a linear value become unrestricted | `base` | Removed after v0.8.0 (CHANGELOG_NEXT) |

#3367 is the quantity system's own hole: a hole solved later by unification (`?fun_rhs := \x => x + 2`) had been compiled assuming its arguments were unused, so `fun` passes `'erased` at run time. The erasure-in-type-theory paper by Theocharis and Brady (FSCD 2026) cites it as evidence that "Idris 2 sometimes solves metas in a weaker quantity than required, which can lead to undefined behaviour at runtime", and proposes a structural core where unification handles erasure directly.

```scheme
;; (real, issue #3367: generated Chez code)
(define Main-fun_rhs (lambda (ext-0) (+ ext-0 2)))
(define Main-fun (lambda (arg-0) (Main-fun_rhs 'erased)))
```

---

## Scorecard

| Feature | Idris 2 | Lean 4, for contrast |
| --- | --- | --- |
| Dependent types | Full, first-class types, types computed by any total function | Same |
| Indexed families | Yes; `with`, views, dependent `case` | Yes; preferred style is subtypes |
| Refinements | `(x : a ** P x)` or a value plus a `0`-quantity proof (`Subset`) | `{ x // p x }`, proof irrelevant |
| Erasure | By quantity `0` on binders, checked | By universe (`Prop`), automatic |
| Linearity | Quantity `1` on binders | None in the types |
| Universes | `Type : Type` (inconsistent) | Non-cumulative hierarchy, impredicative `Prop` |
| Totality | Covering by default; size-change termination for `total` | Structural / well-founded / `partial_fixpoint` / `partial` |
| Type classes | Interfaces = records + proof search; named implementations | Classes + tabled resolution, `outParam` |
| Records | Nominal, dependent fields, nested update syntax | Nominal, `extends` |
| Unions / literal types | ADTs; literal types via restricted `fromInteger`/`fromString` | Same pattern via `OfNat` |
| Runtime type inspection | Match on types at quantity ω | Only `TypeName`/`Dynamic` |
| Known unsoundness | Yes, several open | Kernel re-check; three axioms |

## Options to take

- **Quantities on binders, types checked at 0.** The only shipped design where erasure, linearity and full dependency share one rule; erasure in the signature is, in the paper's words, "the most valuable user-visible new feature".
- **Erasure is not "is a type".** Relevant type arguments give runtime type inspection for free; a design could use this for deploy-time or runtime reflection.
- **Hole contexts that print quantities.** The `0 x : a` after a consumption is the best linearity error message we have seen: it is shown before you make the mistake.
- **Literal checking via `fromInteger` with an `auto` proof.** Literal types without a separate literal-type feature.

## Options to leave, or to do differently

- **`Type : Type`.** Cheap to implement, fatal for a verification story.
- **No quantity polymorphism.** It made the Prelude avoid linearity entirely.
- **A separate linearity check after elaboration** that does not see unification solutions made later (#3367).
- **Implicit generalisation of lower-case names.**

## Questions it raises

- Should linearity be a quantity on binders (Idris, Linear Haskell) or a mode on types (Clean, Rust)? Idris shows the binder form composes with ordinary code; it also shows it does not give uniqueness.
- Should erased-by-default apply to implicit arguments, given the Idris 1 → 2 porting experience?
- What is the minimum universe discipline that keeps proofs trustworthy without exposing levels to everyday users ([open question 3](../../design.md#open-question-3-non-termination) is the termination half of the same question)?

## Sources

- Idris 2 documentation, `docs/source/` at commit `0f3cee3` (same text as https://idris2.readthedocs.io/en/latest/): `tutorial/typesfuns`, `tutorial/multiplicities`, `tutorial/interfaces`, `tutorial/views`, `tutorial/theorems`, `tutorial/miscellany`, `proofs/*`, `reference/overloadedlit`, `reference/records`, `reference/strings`, `reference/builtins`, `updates/updates` ("Changes since Idris 1"), `faq/faq`, `implementation/overview`. Used for every language rule and the real error messages above.
- E. Brady, *Idris 2: Quantitative Type Theory in Practice*, ECOOP 2021, https://arxiv.org/abs/2104.00480 (read in full): quantity defaults, "what counts as a use", linear-not-unique quote, RLE example, `insert` example.
- R. Atkey, *Syntax and Semantics of Quantitative Type Theory*, LICS 2018, https://bentnib.org/quantitative-type-theory.pdf: QTT as fixed by Atkey (substitution bug in the original), 0-fragment for types, semiring requirements.
- C. McBride, *I Got Plenty o' Nuttin'*, 2016, https://personal.cis.strath.ac.uk/conor.mcbride/PlentyO-CR.pdf: the "contemplation rather than consumption" idea.
- C. Theocharis, E. Brady, *Type Theory With Erasure*, FSCD 2026, https://arxiv.org/abs/2605.00655: #3367 analysis, structural alternative to QTT erasure.
- Idris 2 libraries at `0f3cee3`: `libs/prelude/Builtin.idr` (`believe_me`, `assert_linear`), `libs/prelude/Prelude/Types.idr` (`Dec`), `libs/base/Data/So.idr`, `libs/linear/Data/Linear/Notation.idr`, `libs/linear/Control/Linear/LIO.idr`.
- Compiler tests: `tests/idris2/linear/linear006`, `linear007` (current error format).
- GitHub issues: #3010, #3367 (read), the "safety: proof of false" label listing (12 open, read 2026-12-20).
- Haskell Discourse, *Comparing Dependent Haskell and Idris2*, https://discourse.haskell.org/t/comparing-dependent-haskell-and-idris2/11754 (found by search; secondary, only used for the Hurkens remark, unverified).
- `CHANGELOG.md` (v0.8.0) and `CHANGELOG_NEXT.md`: totality under constructors, `writeIORef1` removal.
