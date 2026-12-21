# Idris 2

> A purely functional, strict language with full dependent types, built on Quantitative Type Theory (QTT): every variable binder carries a quantity, `0` (erased at run time), `1` (used exactly once) or unrestricted. One rule gives you types that are ordinary values, erasure you can see in the signature, and linear resources, all in one checker.

Made by Edwin Brady (University of St Andrews) and a volunteer community · Idris 1 2011, Idris 2 v0.2.0 2020; current release **v0.8.0 (31 Oct 2025)**, main branch active (commit `0f3cee3`, 2026-12-19) · compiles to Chez Scheme (default), Racket, Gambit, Node/browser JavaScript and C (RefC, experimental) · status: a 0.x research language; the FAQ calls it "primarily a research project".

Snippets are **(real)** when copied or lightly abridged from the cited source and **(sketch)** when written for this page from documented forms and not compiled. The full syntax is on [syntax](syntax.md); the research assessment (what to take, what to leave, sources) is on [assessment](assessment.md).

## The pitch in one program

A door is a resource whose state is part of its type. The handle is linear, so it cannot be copied, dropped or used after it changed state, and whether `knock` opened the door is a run-time answer that decides the *type* of the handle you get back. **(sketch)**, built from the `Door` example in the docs' "Multiplicities" chapter and the prelude's `Res` type.

```idris
data DoorState = Open | Closed

data Door : DoorState -> Type where
     MkDoor : (doorId : Int) -> Door st        -- st is an implicit at quantity 0: never stored

-- the only way to get a door: it is handed to a continuation that must use it once
newDoor    : (1 k : (1 d : Door Closed) -> IO ()) -> IO ()
closeDoor  : (1 d : Door Open) -> Door Closed
deleteDoor : (1 d : Door Closed) -> IO ()

-- Res pairs a value with a linear resource whose TYPE depends on that value
knock : (1 d : Door Closed) ->
        Res Bool (\answered => Door (if answered then Open else Closed))

visit : IO ()
visit = newDoor $ \d =>
          let answered # d = knock d in        -- the old d is consumed; a new d is bound
          case answered of
            True  => deleteDoor (closeDoor d)  -- here d : Door Open, so it must be closed first
            False => deleteDoor d              -- here d : Door Closed

-- Rejected variants (the first two messages are the docs' real wording for the same mistakes;
-- the third is a sketch of a unification error):
--   drop the deleteDoor        ==> There are 0 uses of linear name d
--   knock d twice              ==> There are 2 uses of linear name d
--   deleteDoor d in True case  ==> Mismatch between: Open and Closed
```

The state machine is checked by the ordinary type checker: `Door` is an indexed type (a type family whose index, the state, varies), the index is erased so the run-time handle is just an `Int`, and `case` on `answered` refines the handle's type in each branch. Linearity (quantity `1`) makes "forgot to clean up" and "used a stale handle" compile errors, and none of it needs a separate typestate or ownership feature: it is the same quantity rule that also decides what is erased.

## What makes it different

### Types are values, and type-level code is just code

A function can return `Type`, and its result can be used wherever a type is expected; the checker runs it (only if it is total).

```idris
isSingleton : Bool -> Type                    -- (real, tutorial "Types and Functions")
isSingleton True  = Nat
isSingleton False = List Nat

mkSingle : (x : Bool) -> isSingleton x        -- the return type depends on the argument's value
mkSingle True  = 0
mkSingle False = []
```

The same mechanism gives a type-safe `printf` (`printf : (fmt : Format) -> PrintfType fmt`), schemas and protocol types, with no second type-level language ([metaprogramming](metaprogramming.md#1-type-level-computation-is-ordinary-functions)).

### Indexed types catch the bug in the body, not in a test

`Vect n a` is a list whose length `n` is in its type, so the signature of append is a specification.

```idris
data Vect : Nat -> Type -> Type where         -- (real, tutorial)
   Nil  : Vect Z a
   (::) : a -> Vect k a -> Vect (S k) a

(++) : Vect n a -> Vect m a -> Vect (n + m) a
(++) Nil       ys = ys
(++) (x :: xs) ys = x :: xs ++ xs             -- BROKEN: appends xs, not ys
```

```
(real) Vect.idr:7:26--8:1:While processing right hand side of Main.++ at Vect.idr:7:1--8:1:
When unifying plus k k and plus k m
Mismatch between:
        k
and
        m
```

### Erasure is written in the signature and checked

Every binder has a quantity. Implicit arguments default to `0`: they may appear in types and proofs but are guaranteed absent at run time. Ask for one at run time and the compiler refuses.

```idris
vlen : {n : Nat} -> Vect n a -> Nat           -- (real, "Multiplicities"): {n : Nat} is unrestricted
vlen xs = n                                   -- so n is passed at run time

sumLengths : Vect m a -> Vect n a -> Nat      -- here m and n are implicit, so quantity 0
sumLengths xs ys = vlen xs + vlen ys
```

```
(real) vlen.idr:7:20--7:28:While processing right hand side of Main.sumLengths at vlen.idr:7:1--10:1:
m is not accessible in this context
```

Relevance, not "being a type", decides what exists at run time: a type passed at quantity ω (unrestricted) can be pattern-matched, and an index like `n` can vanish ([type-system](type-system.md#relevant-types-and-parametricity)).

### Linearity is a `1` on any binder

`(1 x : a) -> b` promises `x` is used exactly once. Hole types show a consumed variable's quantity dropping to `0` before you make the mistake.

```idris
duplicate : (1 x : a) -> (a, a)               -- (real, "Multiplicities")
duplicate x = (x, ?help)
-- Main> :t help
--  0 a : Type
--  0 x : a        <- x has already been used
-- help : a
```

```
(real, with the body (x, x)) There are 2 uses of linear name x
```

Linear means "will not be shared from now on", not "was never shared", so it is a protocol tool, not a memory tool ([memory](memory.md#6-linearity-affinity-uniqueness-in-the-types)).

### You write programs by talking to the type checker

`?name` is a hole: a typed placeholder. The REPL, editors and the LSP server can case-split a variable, add missing clauses, search for a term, lift a hole into a lemma, or generate a whole definition.

```idris
vzipWith : (a -> b -> c) -> Vect n a -> Vect n b -> Vect n c   -- (real, "Interactive Editing")
vzipWith f [] [] = ?vzipWith_rhs_1
vzipWith f (x :: xs) (y :: ys) = ?vzipWith_rhs_2
-- :ps 96 vzipWith_rhs_1   ==>  []
-- :ps 97 vzipWith_rhs_2   ==>  f x y :: vzipWith f xs ys
```

The precise type leaves one sensible answer, and search finds it. The ECOOP paper reports that its run-length decoder was generated this way ([verification](verification.md#3-interactive-hole-driven-development)).

### Proofs are total programs

`x = y` is a type whose only value is `Refl`; a proof is a recursive function. Mark it `total` or it is not a proof, because the default check is only `covering` (all patterns handled, termination not checked).

```idris
total                                         -- (real, docs "Pattern Matching Proofs")
plus_commutes_S : (k : Nat) -> (m : Nat) -> S (plus m k) = plus m (S k)
plus_commutes_S k Z = Refl
plus_commutes_S k (S j) = rewrite plus_commutes_S k j in Refl
```

Proof arguments are normally at quantity `0`, so `replace`, `sym` and refinement proofs cost nothing at run time. There are no tactics and no SMT; there is also no small kernel re-checking the result ([verification](verification.md#4-trust-no-small-kernel)).

### Interfaces and proofs are found by the same search

A constraint `Show a =>` is an `auto` implicit argument filled by proof search; so is any `{auto p : …}`. Literals are calls to `fromInteger`/`fromString`, so a literal can demand a proof.

```idris
fromInteger : (x : Integer) -> {n : Nat} ->            -- (real, reference "Overloaded literals")
              {auto prf : (IsJust (integerToFin x n))} -> Fin n
```

```
(real) Main> the (Fin 3) 5
(interactive):1:13--1:14:Can't find an implementation for IsJust (integerToFin 5 3)
```

`Fin 3` is "a natural below 3", and an out-of-range literal is a compile error with no separate literal-type feature ([type-system](type-system.md#4-literals-and-overloading)).

### Effects are libraries over a linear `IO`

`IO` is a function over a world token used exactly once, so it cannot throw. `Control.App` puts the exceptions in the type and separates "may this path throw?" from "what may it throw?", so linear resources are only used where nothing can abort.

```idris
data App : {default MayThrow l : Path} ->     -- (real, docs "Introducing App")
           (es : List Error) -> Type -> Type

throw  : HasErr err es => err -> App es a
handle : App (err :: e) a -> (onok : a -> App e b) -> (onerr : err -> App e b) -> App e b
bindL  : App {l=NoThrow} e a -> (1 k : a -> App {l} e b) -> App {l} e b
```

`handle` removes one error type from the list, so the type records what is still unhandled ([effects](effects.md#3-controlapp-exceptions-and-linearity-in-the-type)).

### One declaration, several backends

After erasure the compiler hands an untyped lambda calculus to a backend. Foreign functions list one implementation per backend; each backend picks the first it understands.

```idris
%foreign "scheme,chez:foreign-alloc"          -- (real, docs "FFI Overview")
         "scheme,racket:malloc"
         "C:malloc,libc"
allocMem : (bytes : Int) -> PrimIO AnyPtr
```

Nothing checks the foreign types, and behaviour differs by backend (`Int` is 64-bit on Chez, 32-bit on JavaScript) ([runtime](runtime.md#ffi)).

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| Specifications in signatures (`Vect (n + m) a`, `RunLength xs -> Singleton xs`) | Full dependent types; types are ordinary values | Index arithmetic forces small proofs into ordinary code (`rewrite`, `plusSuccRightSucc`) |
| Proofs and indices that cost nothing at run time | Quantity `0`, checked | A quantity decision on every binder; implicits default to `0` |
| Protocols and resources checked by the compiler | Quantity `1` plus indexed handles and `Res` | No exceptions on linear paths; no quantity polymorphism, so the Prelude avoids linear types |
| Type-level programming without a second language | Total functions run during type checking | Only `public export`, total definitions unfold; errors read as unification failures |
| Programming as a dialogue with the checker | Holes, case split, proof search, `:gd`, over an IDE protocol and LSP | Search is shallow (depth and time limits) |
| One source on Scheme, JS and C | Untyped post-erasure IR | Backend-dependent `Int` width, threads only on Chez; RefC experimental |
| Proofs about programs | Propositions as types, `total` | `Type : Type`, no kernel, 12 open "proof of false" bugs: it checks proofs but is not a trusted logic |

## Where it falls short

- `Type : Type` and twelve open "safety: proof of false" issues; there is no small kernel and no axiom tracking → [verification](verification.md#known-holes).
- Termination is checked only for `total` definitions; the default `covering` lets a non-terminating "proof" type-check → [verification](verification.md#2-totality-checking).
- Linearity has no quantity polymorphism, so linear and ordinary higher-order code do not mix (`map id` fails for a linear `id`) → [type-system](type-system.md#what-quantities-cannot-do-yet).
- Quantities are dropped before code generation: linearity does not manage memory or enable in-place update → [memory](memory.md#1-the-model-in-one-example).
- No async, fibers, structured concurrency or cancellation; threads exist on Chez only → [effects](effects.md#7-concurrency).
- A solved hole can compile to code that reads an erased value at run time (issue #3367) → [type-system](type-system.md#7-soundness-and-known-holes).
- Small ecosystem, yearly-ish 0.x releases, LSP and package manager maintained outside the compiler repository → [tooling](tooling.md#8-stability-release-cadence-and-project-health-2026-12-20).
- Lower-case names in a type are silently bound as implicits, even when a global of that name exists → [type-system](type-system.md#implicit-generalisation).

## Try reading this

A small configuration loader: a record, an error type with an interface implementation, `Either`-based parsing in `do` notation, file I/O with a pattern-matching bind, string interpolation, dot projections, and a `failing` block as a compile-time negative test. **(sketch)**, written against the documented `base` APIs (`Data.String.parsePositive`, `System.File.readFile`), not compiled.

```idris
module Config

import Data.String
import Data.List
import System.File

%default total

public export
record Config where
  constructor MkConfig
  host    : String
  port    : Bits16
  workers : Nat

public export
data ConfigError = MissingKey String | BadNumber String String | Unreadable FileError

export
Show ConfigError where
  show (MissingKey k)  = "missing key: \{k}"
  show (BadNumber k v) = "\{k} is not a number: \{show v}"
  show (Unreadable e)  = "cannot read file: \{show e}"

pairs : String -> List (String, String)
pairs = mapMaybe entry . lines
  where
    entry : String -> Maybe (String, String)
    entry l = case break (== '=') l of
                (k, "") => Nothing
                (k, v)  => Just (trim k, trim (strTail v))

field : List (String, String) -> String -> Either ConfigError String
field kvs k = maybe (Left (MissingKey k)) Right (lookup k kvs)

number : Num a => String -> String -> Either ConfigError a
number k v = maybe (Left (BadNumber k v)) Right (parsePositive v)

export
parse : String -> Either ConfigError Config
parse src = do
  let kvs = pairs src
  host    <- field kvs "host"
  port    <- field kvs "port" >>= number "port"
  workers <- field kvs "workers" >>= number "workers"
  pure (MkConfig host port workers)

export covering
load : HasIO io => String -> io (Either ConfigError Config)
load path = do
  Right src <- readFile path
    | Left err => pure (Left (Unreadable err))
  pure (parse src)

covering
main : IO ()
main = do
  Right cfg <- load "app.conf"
    | Left err => putStrLn "error: \{show err}"
  putStrLn "serving \{cfg.host}:\{show cfg.port} with \{show cfg.workers} workers"

failing                                       -- compiles only if the body is rejected
  badPort : Config
  badPort = MkConfig "localhost" "8080" 4
```

## Where to go next

| Page | What it answers |
| --- | --- |
| [syntax](syntax.md) | Every construct of the surface syntax, with code: lexical rules, literals, binders and quantities, data, records, interfaces, patterns, `with`, `do`, operators, pragmas, reflection, FFI |
| [assessment](assessment.md) | Status, history, the comparison with Lean 4, what to take and what to leave, open questions, sources |
| [type-system](type-system.md) | Indexed families, records, quantities in detail with real errors, equality and `rewrite`, views, `Dec`, totality, literals, interfaces and `auto`, universes, soundness holes |
| [metaprogramming](metaprogramming.md) | Type-level computation, TypeScript's mapped/literal/template types encoded in Idris, elaborator reflection, deriving, runtime type matching, DSL support |
| [effects](effects.md) | Linear `IO`, `HasIO`, transformers, `Control.App`, linear protocols and session types, the fate of Idris 1's effects, concurrency, resources |
| [runtime](runtime.md) | The compiler pipeline and IRs, the six backends, evaluation, FFI, the JavaScript backends, serialization, performance evidence |
| [memory](memory.md) | GC vs RefC reference counting with reuse, what quantities do and do not do for memory, linear arrays, six small memory tasks |
| [verification](verification.md) | Proofs as total programs, totality checking, hole-driven development, trust without a kernel, escape hatches, known holes |
| [tooling](tooling.md) | `.ipkg`, pack, the REPL, the IDE protocol and LSP, documentation, release cadence and project health |
