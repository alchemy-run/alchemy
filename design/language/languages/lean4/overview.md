# Lean 4

> A dependently typed functional programming language that is also a proof assistant: the same file holds a program, the theorems about it, and the proofs, and a small kernel checks every one of them. Everything else (the parser, the macros, the tactics that write proofs) is ordinary Lean code that the kernel does not have to trust.

Created by Leonardo de Moura (Microsoft Research, 2013), now developed by the Lean FRO · Lean 4 first milestone 2021, v4.0.0 2023-09-08, current release **4.37.1 (2026-12-17)**, 4.38.0-rc2 in testing · compiles to C (and LLVM bitcode) with reference counting; runs on Linux, macOS, Windows · production-grade prover (Mathlib) and a usable general-purpose language; the newest verification features (`vcgen`, function contracts) are marked experimental.

A **dependent type** is a type that mentions a value (`Vector Nat 3`, `Fin n`, `xs.size > 0`). A **proof** is a value whose type is a proposition. A **tactic** is a program that builds a proof for you. Snippets below are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not compiled.

## The pitch in one program

**(sketch)**, assembled from real fragments: `sum_append` from the folder's [verification](verification.md#tactics) page, `getThird` from the reference manual's *Conditionals* page.

```lean
-- An ordinary functional program: structural recursion, so it provably terminates
def sum : List Nat → Nat
  | []      => 0
  | x :: xs => x + sum xs

#eval sum [1, 2, 3, 4]                      -- 10, compiled and run inside the editor

-- A theorem about that program, in the same file, checked by the kernel
theorem sum_append (xs ys : List Nat) :
    sum (xs ++ ys) = sum xs + sum ys := by
  induction xs with                         -- tactics: untrusted programs that build a proof term
  | nil          => simp [sum]
  | cons x xs ih => simp [sum, ih, Nat.add_assoc]

-- Types carry facts: `xs[2]` compiles only where `2 < xs.size` is provable
def getThird (xs : Array α) : Option α :=
  if h : xs.size ≤ 2 then none
  else xs[2]                                -- `h : ¬ xs.size ≤ 2` is in scope, so no runtime check

-- A refinement type: a value plus a proof; the proof is erased at run time
abbrev Pos := { n : Nat // n > 0 }
def three : Pos := ⟨3, by decide⟩            -- `⟨0, by decide⟩` is a compile error

-- Decision procedures close goals and still emit ordinary proof terms
example (x y : Nat) (h : x < y) : 2 * x + 1 < 2 * y + 1 := by omega

#print axioms sum_append                    -- lists every axiom the proof relies on
```

What happened: one language served as the programming language (`sum`, `getThird`), the specification language (the statement of `sum_append`), and the proof language (the `by` blocks). The array index in `getThird` is checked at compile time from a hypothesis the `if` put in scope, and the subtype `Pos` costs nothing at run time because proofs are erased. None of the automation (`simp`, `omega`, `decide`) is trusted: each produces a term that the kernel re-checks, and `#print axioms` reports exactly what the result rests on.

## What makes it different

### Programs, specs and proofs are one language, checked by a small kernel

A theorem is a definition whose type is a proposition. Tactic proofs, macros and the elaborator can all be wrong without making a false theorem pass, because the kernel re-checks every declaration. **(real, folder [verification](verification.md#term-mode-proofs-and-calc))**

```lean
theorem or_self : ∀ (b : Bool), or b b = b
  | true  => rfl
  | false => rfl                             -- a proof by pattern matching: case analysis is induction

example (h1 : a < b) (h2 : b ≤ c) (h3 : c = d) : a < d :=
  calc a < b := h1
    _ ≤ c := h2
    _ = d := h3                              -- an equational chain written like a textbook proof
```

The kernel accepts a proof term; `#print axioms` lists the axioms it uses (`propext`, `Classical.choice`, `Quot.sound`, or `sorryAx` if a hole was left).

### Types can depend on values

Indexed families put a value in a type, and matching on a constructor refines it, so impossible cases need no code. **(real, folder [type-system](type-system.md#indexed-families-vect-and-fin), from FPIL)**

```lean
inductive Vect (α : Type u) : Nat → Type u where
  | nil  : Vect α 0
  | cons : α → Vect α n → Vect α (n + 1)

def Vect.zip : Vect α n → Vect β n → Vect (α × β) n
  | .nil, .nil => .nil
  | .cons x xs, .cons y ys => .cons (x, y) (zip xs ys)   -- no arm for nil/cons: the lengths rule it out
```

The manual's `EvenOddList` shows the rejection: a three-element list where an even one is required fails with `Type mismatch … has type EvenOddList String !!!true but is expected to have type EvenOddList String true`.

### Refinements are subtypes, and proofs cost nothing at run time

`{ x : α // p x }` pairs a value with a proof. Proofs live in `Prop`, which is *proof-irrelevant* (any two proofs of the same statement are equal), so the compiler erases them: a subtype is represented exactly like its value. **(real, folder [type-system](type-system.md#subtypes-are-refinement-types))**

```lean
def NonEmptyString := { x : String // x ≠ "" }
def nine : { n : Nat // n % 3 = 0 } := ⟨9, by rfl⟩
def FastPos := { x : Nat // x > 0 }        -- keeps Nat's unboxed representation
```

The price is that every producer supplies the proof, by hand or by tactic.

### Automation that writes proofs, not verdicts

`simp` rewrites, `omega` decides linear arithmetic, `decide` evaluates, and `grind` (since 4.22) combines congruence closure, E-matching and arithmetic solvers in the style of an SMT solver. All of them emit kernel-checked terms. **(real, folder [verification](verification.md#grind-an-smt-style-tactic-that-emits-kernel-proofs), from the manual)**

```lean
example (x y : Int) :
    27 ≤ 11 * x + 13 * y → 11 * x + 13 * y ≤ 45 →
    -10 ≤ 7 * x - 9 * y → 7 * x - 9 * y ≤ 4 → False := by grind
example [CommRing α] [IsCharP α 256] (x : α) : (x + 16)*(x - 16) = x^2 := by grind
example : (List.range 10).sum = 45 := by decide
```

Where trust is needed, it is named: `native_decide` and `bv_decide` add one axiom per call, refused unless `trustEvalAsAxioms` is set, and visible to `#print axioms`.

### Every function terminates, or says why not

Recursion must be structural, or justified by a measure (`termination_by`), or explicitly weakened. **(real, folder [type-system](type-system.md#3-termination), from the manual)**

```lean
def ack : Nat → Nat → Nat
  | 0,   y   => y+1
  | x+1, 0   => ack x 1
  | x+1, y+1 => ack x (ack (x+1) y)
termination_by x y => (x, y)                 -- lexicographic measure; Lean proves it decreases

def ack' : (n m : Nat) → Option Nat          -- may diverge, but still has a reasoning principle
  | 0,   y   => some (y+1)
  | x+1, 0   => ack' x 1
  | x+1, y+1 => do ack' x (← ack' (x+1) y)
partial_fixpoint
```

`partial def` is the last rung: it compiles and runs, but the logic treats it as an opaque constant. Newcomers also meet total-by-convention arithmetic: `5 - 8 = 0` on `Nat` and `x / 0 = 0`.

### `do`-notation makes pure code look imperative

`let mut`, `for`, `while`, early `return`, `break`, `try`/`catch` all desugar to monad operations, and `Id.run` gives local mutation inside a pure function. **(real, folder [effects](effects.md#do-with-let-mut-for-early-return))**

```lean
def three : Nat := Id.run do
  let mut x := 0
  for _ in [1, 2, 3] do
    x := x + 1
  return x

def fetchBoth : Async (String × String) := do      -- tasks and promises, no CPS transform
  let color ← async fetchColor
  let flavor ← async fetchFlavor
  return (← await color, ← await flavor)            -- `(← e)` runs a nested action in place
```

Effects are monads and transformer stacks (`StateT`, `ExceptT`, `ReaderT`, `IO`), not effect rows. A user-extensible `do` elaborator arrived as an opt-in in 4.29 and became the default in 4.32.

### Pure code updates in place

Values are reference counted with exact counts; when a count is 1, `Array.set`, `push` and constructor rebuilds reuse the same memory ("functional but in-place"). **(sketch, folder [memory](memory.md#1-the-model-in-one-example))**

```lean
def bumpAll (xs : Array Nat) : Array Nat :=
  xs.map (· + 1)                 -- count 1: rewritten in the same buffer; count > 1: copied

def main : IO Unit := do
  let xs := Array.range 1000000
  let ys := bumpAll xs           -- xs is dead afterwards, so the array is unique: no allocation
  IO.println ys.size
```

No tracing garbage collector, no annotations. The flip side: a stray second reference silently turns O(1) updates into O(n) copies.

### The syntax is a library

`notation`, `macro`, `syntax` + `macro_rules` and `elab` extend the parser and elaborator from user code, hygienically (macro-introduced names never capture user names). Lean's own `do`, tactic language and `html%` literals are built this way. **(real, folder [metaprogramming](metaprogramming.md#hygiene) and [metaprogramming](metaprogramming.md#custom-tactics-by-macro))**

```lean
macro "const" e:term : term => `(fun x => $e)
def x : Nat := 42
#eval (const x) 10           -- 42: the user's x, not the macro's binder

syntax "triv" : tactic       -- a new tactic, with backtracking over alternatives
macro_rules | `(tactic| triv) => `(tactic| assumption)
macro_rules | `(tactic| triv) => `(tactic| rfl)
macro_rules | `(tactic| triv) => `(tactic| apply And.intro <;> triv)
```

A macro bug yields an error, never an unsound theorem: its output still goes through the elaborator and kernel.

### Type classes, coercions and deriving do the plumbing

Instance arguments `[Monad m]` are filled by instance search; operators, numeric literals, `xs[i]` and `for … in` are all classes. Instances for common classes are derived. **(real, folder [metaprogramming](metaprogramming.md#built-in-deriving-handlers))**

```lean
structure Foo where
  x : Bool := true
  y : String := "abc"
  z? : Option Nat := some 1
deriving ToJson, FromJson, Repr, DecidableEq, Hashable

#eval toJson { z? := none : Foo }   -- {"y": "abc", "x": true}
```

Instances are not canonical, and search is bounded by "heartbeats", so failures read as `failed to synthesize instance`.

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| Machine-checked correctness for code and maths | A small kernel re-checks every declaration; elaborator and tactics are untrusted | Learning to write proofs; elaboration time dominates builds |
| Refinements and indices at zero run-time cost | Proof-irrelevant `Prop` lets the compiler erase proofs | Every producer must supply the proof; index arithmetic needs casts |
| Automation that scales (`simp`, `omega`, `grind`) | Decision procedures emit proof terms | Proofs can be slow to check and brittle to library changes |
| Imperative-looking code that is pure | `do` desugars to monads; reference counting reuses memory | Performance depends on invisible uniqueness |
| A user-extensible language | Parser, macros and elaborators are Lean code | A complex parser/elaborator; global syntax categories |
| Total functions you can reason about | Termination checking, with a ladder of escape hatches | Writing measures; `Nat` subtraction truncates, `x / 0 = 0` |

## Where it falls short

- One extra reference silently turns an in-place update into a full copy; the only checks are runtime traces and `markLinear` (4.35). → [memory](memory.md#17-what-it-costs-the-programmer)
- `IO` is opaque to the logic; verifying effectful code needs `vcgen`, which is experimental. → [effects](effects.md#trade-offs), [verification](verification.md#vcgen-hoare-triples-over-any-monad)
- No JavaScript or WebAssembly target and a C-only FFI with no struct-by-value. → [runtime](runtime.md#trade-offs)
- No row types or mapped types over declared structures; computing record shapes needs codes or elaborators. → [metaprogramming](metaprogramming.md#mapped-types-two-ways)
- Index arithmetic (`n + (m + k)` vs `(n + m) + k`) is not definitional, so indexed families need casts. → [type-system](type-system.md#indexed-families-vect-and-fin)
- Universes, `Prop` vs `Type`, transparency levels and instance search details leak into everyday errors. → [type-system](type-system.md#trade-offs-1), [metaprogramming](metaprogramming.md#reduction-transparency-and-whnf)
- Build time is dominated by elaboration (instance search, `simp` sets, unfolding), not the kernel. → [tooling](tooling.md#mathlib-and-performance)
- Effects are monad transformer stacks: order changes meaning and higher-order operations need `MonadControl`. → [effects](effects.md#monads-and-transformer-order)

## Try reading this

A small command-line tool: parse `LEVEL: message` lines, count them per level, and fail with a typed error. **(sketch)**, using APIs documented in the reference manual (`String.splitOn`, `trimAscii`, `Std.HashMap`, `IO.FS.lines`).

```lean
import Std.Data.HashMap
open Std (HashMap)

/-- One parsed log line. -/
structure Entry where
  level : String
  msg   : String
deriving Repr, BEq

inductive ParseError where
  | missingColon (line : Nat)
  | emptyLevel (line : Nat)
deriving Repr, BEq

def parseLine (n : Nat) (s : String) : Except ParseError Entry :=
  match s.splitOn ":" with
  | lvl :: rest@(_ :: _) =>
    let lvl := lvl.trimAscii.copy
    if lvl.isEmpty then .error (.emptyLevel n)
    else .ok { level := lvl, msg := (":".intercalate rest).trimAscii.copy }
  | _ => .error (.missingColon n)

/-- Count entries per level; the map is used linearly, so `alter` updates in place. -/
def countLevels (es : Array Entry) : HashMap String Nat :=
  es.foldl (init := {}) fun m e =>
    m.alter e.level fun n? => some (n?.getD 0 + 1)

def parseAll (lines : Array String) : Except ParseError (Array Entry) := do
  let mut out := #[]
  for h : i in 0...lines.size do
    let line := lines[i]                       -- in bounds: `h` says `i ∈ 0...lines.size`
    if line.trimAscii.isEmpty then continue
    out := out.push (← parseLine (i + 1) line)
  return out

-- Tests are ordinary commands, checked whenever the file is elaborated
/-- info: Except.error (ParseError.missingColon 3) -/
#guard_msgs in
#eval parseLine 3 "no colon here"

def main (args : List String) : IO UInt32 := do
  let some path := args.head?
    | IO.eprintln "usage: logcount FILE"
      return 1
  let lines ← IO.FS.lines path
  match parseAll lines with
  | .error e =>
    IO.eprintln s!"parse error: {repr e}"
    return 2
  | .ok entries =>
    for (lvl, n) in (countLevels entries).toList do
      IO.println s!"{lvl}\t{n}"
    return 0
```

## Where to go next

| Page | Answers |
| --- | --- |
| [syntax](syntax.md) | Every surface construct, with code: terms, tactics, `do`, declarations, macros, commands |
| [assessment](assessment.md) | The research assessment: status, what to take and leave, open questions, full source list |
| [type-system](type-system.md) | Inductives, structures, indexed families, subtypes, `Prop` and universes, quotients, axioms, termination, type classes, coercions, `Decidable` |
| [metaprogramming](metaprogramming.md) | Type-level computation, deriving, macros and elaborators, `Syntax`/`Expr`, hygiene, the `meta` phase, reflection, proof by reflection, DSLs |
| [verification](verification.md) | Term proofs, tactics, `decide`, `grind`, `bv_decide`, `vcgen`, external SMT, axiom tracking, external kernels |
| [effects](effects.md) | `do` and its desugaring, monad transformers, `IO`/`EIO`/`ST`, exceptions, tasks and `Async` |
| [runtime](runtime.md) | Compiler pipeline, IR, reference counting and reuse, FFI, logical vs runtime models |
| [memory](memory.md) | Object layout, compiler-inserted reference counting, uniqueness and `markLinear`, closures, cycles, concurrency, performance evidence |
| [tooling](tooling.md) | Lake, the editor, Mathlib and build performance |
