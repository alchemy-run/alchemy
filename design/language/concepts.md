# Concepts

Short explanations of the type-theory and effect-system terms that come up in these documents. Each one starts with the idea in a sentence or two, then shows it in code: Lean 4 (real syntax) and the provisional syntax from [design.md](./design.md) for the type-theory terms, and Koka, Effekt, OCaml 5 and effect-ts for [algebraic effects](#9-algebraic-effects) and [free monads and user-defined colors](#10-free-monads-and-colors-defined-by-users). Memory-management terms are in [memory-concepts.md](./memory-concepts.md). Nothing here decides how our language works; where a concept touches an open choice, the open question is linked.

---

## 1. Propositions are types, proofs are values

Everything below rests on this one idea (the Curry–Howard correspondence). A **proposition** ("2 + 2 = 4", "this list is sorted") is a **type**. A **proof** of it is a **value** of that type. If you can construct a value, the proposition is true; if the type has no values, it is false (or at least unproved).

```lean
-- The type `2 + 2 = 4` is a proposition. `rfl` is a value of it, i.e. a proof.
example : 2 + 2 = 4 := rfl

-- The type `2 + 2 = 5` has no values. Nothing you write here will typecheck.
example : 2 + 2 = 5 := rfl   -- error
```

| Logic | Types |
| --- | --- |
| proposition `P` | type `P` |
| proof of `P` | value `p : P` |
| `P` implies `Q` | function `P → Q` (turns a proof of P into a proof of Q) |
| `P` and `Q` | pair `P × Q` (a proof of each) |
| `P` or `Q` | sum `P ⊕ Q` (a proof of one, tagged with which) |
| for all `x`, `P x` | dependent function `(x : A) → P x` |
| there exists `x` with `P x` | dependent pair `Σ x, P x` (a witness plus a proof) |
| false | empty type (no values) |

So a type checker that checks programs is also a proof checker. That is why one language can hold code and proofs.

---

## 2. Witness

A **witness** is the concrete value that shows an "exists" statement is true. To prove "there exists an even number greater than 10", you hand over a specific number (the witness, say 12) together with a proof that it has the property.

```lean
-- ∃ n, n > 10 ∧ n % 2 = 0   — "some even number is bigger than 10"
example : ∃ n, n > 10 ∧ n % 2 = 0 := ⟨12, by decide⟩
--                                     ^^  ^^^^^^^^^
--                                 witness  proof that 12 has the property
```

The same idea appears whenever a value travels with evidence about it. A refined value is a witness plus a proof:

```lean
def nine : { n : Nat // n % 3 = 0 } := ⟨9, by rfl⟩   -- 9 is the witness
```

```
// ours: the decoder returns the value (the witness) and a proof of the refinement
let qty: Nat where qty > 0 = decode(raw)?
```

"Witness" is also used more loosely for any value that *demonstrates* something: Bend's `exs head: String` asks the proof to return the string that makes the law true; Unison's `Refl : Equ a a` is called an equality witness.

---

## 3. `rfl` (reflexivity)

`rfl` is the proof that a thing equals itself: `a = a`. It's useful because the checker **computes before comparing**. If both sides reduce to the same value, `rfl` proves them equal.

```lean
example : 2 + 2 = 4 := rfl                 -- both sides compute to 4
example : [1, 2] ++ [3] = [1, 2, 3] := rfl -- both sides compute to the same list
example (n : Nat) : n + 0 = n := rfl       -- works: Nat.add recurses on its 2nd argument
example (n : Nat) : 0 + n = n := rfl       -- fails: needs induction, not just computation
```

The last two lines show the catch. `n + 0` reduces by the definition of `+`, but `0 + n` doesn't, because `n` is unknown. Equalities that hold by computation are **definitional**; the rest are **propositional** and need a real proof (induction, rewriting, a tactic, or SMT).

```lean
theorem zero_add (n : Nat) : 0 + n = n := by
  induction n with
  | zero => rfl
  | succ k ih => simp [Nat.add_succ, ih]
```

Bend writes `rfl` as `{==}`. A language that tries computation first and then SMT could make it mostly invisible.

---

## 4. Type universes

If types are values, then a type like `Nat` must itself have a type. Call it `Type`. But what's the type of `Type`? Saying `Type : Type` makes the logic inconsistent (Girard's paradox, a type-level version of Russell's "set of all sets"). Every value would then have a "proof" of false, so proofs would mean nothing.

The fix is a ladder of **universes**: each level contains the ones below it.

```lean
#check 3          -- 3 : Nat
#check Nat        -- Nat : Type          (Type = Type 0)
#check Type       -- Type : Type 1
#check Type 1     -- Type 1 : Type 2
#check Prop       -- Prop : Type         (Prop = Sort 0, the universe of propositions)
```

```lean
-- A function that works at any level is "universe polymorphic"
def id.{u} {α : Sort u} (a : α) : α := a
```

Most users never write universe levels; they're inferred. They matter for library authors, and when you want a type that ranges over types (a list of types, a record of resource types).

Bend 2 is a counterexample: it allows `Type : Type` and stays consistent because its values are affine (the paradox needs to use something twice). See [bend2.md](./languages/bend2/overview.md).

---

## 5. Impredicative

A definition is **impredicative** when it quantifies over a collection that includes the thing being defined. In type theory, the question is whether "for all propositions P, …" is itself a proposition, living in the same universe it quantifies over.

```lean
-- Quantifies over every Prop, yet is itself a Prop (not Type 1). That is impredicativity.
example : Prop := ∀ (P : Prop), P → P
```

For data types, Lean forbids this: quantifying over every `Type` lands you one level up.

```lean
#check ∀ (α : Type), α → α     -- : Type 1, not Type   (predicative)
#check ∀ (P : Prop), P → P     -- : Prop                (impredicative)
```

Why allow it for `Prop`? It's convenient: logical statements about "all propositions" stay propositions, and it's safe because of the **elimination restriction**: a proof of a (non-singleton) `Prop` can't be matched on to compute data. Lean adds that proofs are definitionally **irrelevant** (any two proofs of the same `Prop` are considered equal); Rocq's `Prop` is impredicative and consistent without that (only its `SProp` is definitionally irrelevant), so the restriction, not irrelevance, is what makes it safe ([Rocq memory](./languages/rocq/memory.md#corrections-applied-to-other-pages), [Rocq overview](./languages/rocq/assessment.md#rocq-versus-lean-4-at-a-glance)). The price is that you can't extract data from a proof of an existential:

```lean
def getWitness : (∃ x, p x) → α := fun ⟨x, _⟩ => x
-- error: can only eliminate into Prop
```

For us it's an implementation choice: it affects how proofs are erased at run time ([open question 4](./design.md#open-question-4-smt-trust)), not how users write code.

---

## 6. Affine (and linear) values

These describe **how many times a value may be used**:

| Discipline | Uses allowed | Example in surveyed languages |
| --- | --- | --- |
| Unrestricted | any number, including zero | ordinary values in most languages |
| Affine | at most once (may be dropped) | Bend 2 default, Rust moves |
| Linear | exactly once (may not be dropped) | Blood's `linear`, Rattle's default |
| Relevant | at least once | rare |

Affine means "use it once or throw it away, but never use it twice". Rust's move semantics is the familiar example:

```rust
let s = String::from("hi");
let t = s;          // s moved into t
println!("{s}");    // error: s used after move
```

Bend 2 makes it the default, with quantities on binders:

```python
def replicate(-A: Data, n: Nat, +x: A) -> List<A>:   # -A erased, n affine, +x reusable
```

Why it matters:

- **Memory:** if a value has one owner, it can be updated in place and freed when that owner is done, with no garbage collector.
- **Parallelism:** no two places can touch the same value, so work can split safely.
- **Resources:** a file handle or credential used "at most once" can't be leaked into two places. **Linear** is stronger: "exactly once" means you also can't forget to close it.

How much of this our language uses is undecided ([open question 21](./design.md#open-question-21-linearity)). The options range from linear only for capabilities to linear or affine everywhere:

```
// A: only capabilities are linear; ordinary data is unrestricted (in-place updates via reference counting)
fn sign(creds: AwsCredentials /* linear */, req: Request) -> Signed

// B: every value is linear by default (Rattle); copying is explicit
fn total(xs: List<Nat>) -> Nat            // consumes xs
fn total(xs: &List<Nat>) -> Nat           // borrows xs

// C: quantities on every binder (Bend 2): erased, use-once, reusable
fn replicate(-A: Type, n: Nat, +x: A) -> List<A>
```

---

## 7. Dependent types and refinement types

Both let a type talk about values. They differ in mechanism.

**A refinement type** is an existing type plus a predicate. The value's representation doesn't change; a checker (usually an SMT solver) proves the predicate holds.

```
type Balance = Int where self >= 0                       // ours
fn withdraw(b: Balance, amt: Nat where amt <= b) -> Balance = b - amt
//                                                  obligation: b - amt >= 0, given amt <= b → SMT proves it
```

```lean
def Balance := { n : Int // n ≥ 0 }   -- Lean's subtype: a value plus a proof, same runtime representation
```

**A dependent type** is a type computed from a value. The type itself takes values as parameters:

```lean
inductive Vect (α : Type) : Nat → Type where        -- the length is part of the type
  | nil  : Vect α 0
  | cons : α → Vect α n → Vect α (n + 1)

def Vect.zip : Vect α n → Vect β n → Vect (α × β) n  -- types say: same length in, same length out
  | .nil, .nil => .nil
  | .cons x xs, .cons y ys => .cons (x, y) (zip xs ys)
```

```lean
-- the *type* of the result depends on the *value* of the argument
def Response : (m : Method) → Type
  | .get  => Body
  | .head => Unit
```

| | Refinement | Dependent |
| --- | --- | --- |
| Shape | `T where p(self)` | `T(v)`, `(x : A) → B x` |
| Who proves | Usually SMT, automatically | Often you, with proofs or tactics (SMT can help) |
| Strength | Predicates over existing types | Can compute types, index families, encode any proposition |
| Feel | "Int, but non-negative" | "a list whose length is n" |

Refinements are a special case of dependent types: `{ x : T // p x }` is a dependent pair. One option for us (not decided) is refinements as the everyday surface with full dependent types underneath ([§6.1](./design.md#61-refinements-and-dependent-types)). Typed DOM trees and dataframes (`Frame<n, {...}>`) are dependent types.

---

## 8. Laws/theorems vs functions vs types

With propositions-as-types, these are one mechanism viewed three ways.

**A type** describes what values are allowed.

```lean
Nat                     -- natural numbers
List Nat → Nat          -- functions from lists to numbers
2 + 2 = 4               -- proofs that 2 + 2 is 4 (a type with one value)
∀ xs, (xs.reverse).length = xs.length   -- proofs of a general statement
```

**A function** is a value of a function type: it computes an output for each input.

```lean
def length : List α → Nat
  | [] => 0
  | _ :: xs => 1 + length xs
```

**A theorem (or law)** is a value of a proposition type. Its body is the proof. A theorem with `∀` *is* a function: given any input, it produces a proof for that input.

```lean
theorem length_append (xs ys : List α) : (xs ++ ys).length = xs.length + ys.length := by
  induction xs with
  | nil => simp
  | cons x xs ih => simp [ih, Nat.add_assoc]

#check length_append [1] [2, 3]    -- a proof about these specific lists: apply the theorem like a function
```

The differences are about **purpose**, not mechanism:

| | Function | Theorem / law |
| --- | --- | --- |
| Type is | Data (`List Nat → Nat`) | A proposition (`… = …`) |
| You care about | The value it computes | Only that it exists (any proof will do) |
| At run time | Compiled and executed | Erased: never runs |
| Two different bodies | Different programs | Considered the same (proof irrelevance) |

"Law" vs "theorem" is naming, not a technical distinction. Bend 2 uses `law` for the statement and a `def` of the same name for the proof; Lean uses `theorem`; property-based testing calls the same statements "laws" (functor laws, monoid laws). A candidate for us (not decided): `law` as the declaration form, with the proof written, found by a tactic, or discharged by SMT, and the verdict saying which ([§9](./design.md#9-proofs-and-verdicts)):

```
law length_map<A, B>(f: A -> B, xs: List<A>): length(map(f, xs)) == length(xs)
// no proof written → SMT or a library tactic tries it → verdict Proved or Unknown
```

---

## 9. Algebraic effects

An **effect** is something a function does besides returning a value: fail, read configuration, write a log, wait, call a cloud API. **Algebraic effects** split that into two halves that are written separately:

- an **operation** is a *request* ("give me the config", "store this object"). Code *performs* it without knowing who answers.
- a **handler** is the *answer*. It is installed around a piece of code and decides what each operation means there.

If you know effect-ts, you already use the shape: `yield* Config` is the request, and the `Layer` you provide is the answer. What algebraic effects add is that the handler also receives **the rest of the computation** as a value, and may run it once, never, or several times.

The examples use Koka (where effects are part of every function type), Effekt, OCaml 5 and effect-ts, since Lean has no effect handlers. Sources and longer versions: [Koka effects](./languages/koka/effects.md), [Effekt effects](./languages/effekt/effects.md), [OCaml 5 and OxCaml effects](./languages/oxcaml/effects.md), [TypeScript + effect](./languages/typescript-effect/effects.md), and the cross-language comparison in [perspectives/effects.md](./perspectives/effects.md).

### 9.1 Effects in the type

In Koka the effect is the middle part of a function type, `(args) -> effect result`, and it is inferred. (Real, from the Koka book.)

```koka
fun square1( x : int ) : total int   { x*x }                       // no effect at all
fun square2( x : int ) : console int { println("side effect"); x*x }
fun square3( x : int ) : div int     { x * square3( x ) }          // may not terminate
fun square4( x : int ) : exn int     { throw("oops"); x*x }        // may throw
```

The same three slots exist in effect-ts as `Effect<A, E, R>`: `A` is the result, `E` the typed errors, and `R` the services the code still needs. The difference is that TypeScript tracks them in a wrapper type you build with combinators, while Koka tracks them on ordinary functions.

### 9.2 Operations: declaring the requests

An effect declaration lists operations and their types. It says nothing about what they do. (Real, Koka book.)

```koka
effect ask<a>
  fun ask() : a                      // "give me a value of type a"

effect raise
  ctl raise( msg : string ) : a      // "I cannot continue"; `ctl` = the handler gets control

effect state<a>
  fun get() : a
  fun set( x : a ) : ()
```

Code that calls `ask()` gets the effect `ask<a>` in its type. That is a debt: some caller must install a handler before the program can run.

### 9.3 Handlers: answering the requests

A handler wraps a computation and gives each operation a body. Inside that body, `resume(v)` continues the computation from the point where the operation was performed, as if the operation had returned `v`. (Real, Effekt tour.)

```effekt
interface Yield[A] {
  def yield(x: A): Unit
}

def fib(): Unit / { Yield[Int] } = {          // "/ { Yield[Int] }": needs a Yield handler
  def inner(a: Int, b: Int): Unit = { do yield(a); inner(b, a + b) }
  inner(0, 1)
}

def collect[A](n: Int) { prog: () => Unit / Yield[A] }: List[A] = {
  var yielded: List[A] = []
  var count = 0
  try { prog() }
  with Yield[A] {
    def yield(x) =
      if (count < n) { yielded = Cons(x, yielded); count = count + 1; resume(()) }
      // no resume when count >= n: the infinite generator is simply abandoned
  }
  yielded
}
```

`fib` never returns, yet `collect(10) { fib() }` terminates: after ten values the handler stops resuming. The same `fib` could be handled by a printer, a filter, or a test double. That swap is the whole value proposition.

### 9.4 Resumption: never, once, many

What a handler does with the rest of the computation (the **continuation**, also called the **resumption**) decides which familiar feature you get.

| The handler resumes | You get | Example |
| --- | --- | --- |
| never | exceptions, early exit | `raise`, the abandoned generator above |
| exactly once, as its last step (**tail-resumptive**) | dependency injection, config, state, logging | `ask`, `get`/`set` |
| once, but later | async I/O, schedulers, generators | a handler stores the resumption and calls it when the socket is ready |
| more than once (**multi-shot**) | backtracking, search, nondeterminism, probabilistic programming | `choice` below |

Resuming twice runs the rest of the program twice. (Real, Koka book.)

```koka
effect ctl choice() : bool

fun xor() : choice bool
  val p = choice()
  val q = choice()
  if p then !q else q

fun choice-all(action : () -> <choice|e> a) : e list<a>
  with handler
    return(x)    [x]
    ctl choice() resume(False) ++ resume(True)      // run the rest for both answers
  action()
// choice-all(xor) == [False,True,True,False]
```

A language may forbid this. OCaml 5's continuations are **one-shot**: a second resume is a run-time error. (Real, OCaml manual.)

```ocaml
try perform (Xchg 0) with
| effect Xchg n, k -> continue k 21 + continue k 21
(* Exception: Stdlib.Effect.Continuation_already_resumed. *)
```

Whether to allow multi-shot is [open question 11](./design.md#open-question-11-continuations). It is what makes a handler able to explore every outcome of a nondeterministic operation, which is how a verifier can enumerate a model's behaviours. It also means anything the continuation holds gets duplicated, which breaks values that must be used once (§6): a file handle captured by a continuation that is resumed twice is closed twice. Evidence on both sides is in [perspectives/effects.md §2.3](./perspectives/effects.md#23-resumption-and-continuations) and [perspectives/memory.md](./perspectives/memory.md).

### 9.5 What each kind of operation costs

Most operations in real programs are tail-resumptive, and those need no continuation at all: the handler body runs like a method call on the caller's stack. Only operations that take control pay for capturing the stack. Koka makes the programmer say which is which. ([Koka: operation kinds and what each costs](./languages/koka/effects.md#operation-kinds-and-what-each-costs).)

| Koka clause | Meaning | Cost |
| --- | --- | --- |
| `val v = e` | a constant | a field load |
| `fun op(x) e` | tail-resumptive | about a virtual call, no allocation |
| `ctl op(x) e` | general: `resume` is a function the body may call 0..n times | unwinds to the handler, builds a continuation |
| `final ctl op(x) e` | never resumes | unwinds, no continuation |

This matters for a language that wants effects everywhere: "services as effects" is cheap, "everything may backtrack" is not.

### 9.6 Effect rows and effect polymorphism

An **effect row** is the list of effects in a type, optionally ending in a variable that stands for "whatever else". **Effect polymorphism** means a higher-order function passes its argument's effects through without naming them. (Real, Koka book.)

```koka
map : (xs : list<a>, f : (a) -> e b) -> e list<b>
//                              ^ whatever f does ...    ^ ... map does too

fun looptest()
  while { is-odd(srandom-int()) }      // predicate : <ndet|e1>
    throw("odd")                       // action    : <exn|e2>
                                       // inferred  : <exn,ndet,div|e3>
```

Handling an effect removes it from the row: `choice-all` above takes an action with `<choice|e>` and returns just `e`. A program is runnable when its row is empty (or contains only what the runtime itself handles, such as `io`). effect-ts users know this as `R` shrinking to `never` as Layers are provided.

Effekt gets the same result without row variables: a function's effect list names the handlers its *caller* must supply, and functions passed as arguments simply use whatever is in scope where they were written. The price is that functions are second-class by default (they can be passed down but not returned or stored) unless boxed. ([Effekt: contextual effect polymorphism](./languages/effekt/effects.md#7-contextual-effect-polymorphism-no-effect-variables).)

### 9.7 Which handler answers: dynamic or lexical

With **dynamic binding** (Koka, OCaml 5, and effect-ts's `Context`), an operation is answered by the nearest enclosing handler on the call stack *when it runs*. With **lexical binding** (Effekt), it is answered by the handler that was in scope *where the code was written*; the handler is passed along as a hidden argument called a **capability**. (Real, Effekt docs.)

```effekt
effect Exc1(): String
effect Exc2(): String

def main() =
  try {
    def abort(): String / {} = { do Exc1() }     // bound to the Exc1 handler here
    try { abort() } with Exc2 { () => "aborted two" }
  } with Exc1 { () => "aborted one" }
// result: "aborted one", and no inner handler could have intercepted it
```

| | Dynamic binding | Lexical binding |
| --- | --- | --- |
| Which handler runs | nearest on the stack at run time | the one in scope at the definition |
| A library function with its own internal handler | may accidentally catch its argument's operations | cannot |
| Run-time lookup | search the stack, or index a table passed along (**evidence passing**) | none: the capability is an argument |
| What it costs the language | row variables, masking, duplicate labels | second-class functions, boxes, capture sets |

Lexical binding also gives a useful by-product: a closure's type can list the capabilities it holds (its **capture set**), so "this function may be shipped to another machine only if it holds no live handler" becomes a type check. See [Effekt: boxes and capture sets](./languages/effekt/effects.md#9-boxes-and-capture-sets) and, for the link to IAM, [perspectives/effects.md §2.17](./perspectives/effects.md#217-resource-lists-capture-sets-and-frames-as-permission-sets-added-with-batch-a).

### 9.8 Deep and shallow handlers

A **deep** handler stays installed after it resumes, so it answers every later occurrence of the operation too. A **shallow** handler answers one occurrence; the resumed computation needs a new handler for the next one. Deep is the default nearly everywhere (Koka, Effekt, OCaml's `try … with effect`). Shallow handlers make state machines natural (each step picks the handler for the next) and are harder to compile efficiently. ([OCaml 5 effects](./languages/oxcaml/effects.md#effects-in-ocaml-5-ocaml-5).)

### 9.9 Effects, monads and Layers

Three ways to get "the caller decides what this operation means":

| | Code looks like | Composition | Continuations |
| --- | --- | --- | --- |
| Monad transformers (Haskell `mtl`) | `do`-notation over a stack of wrappers | order of the stack matters; n² instances | whatever the monad encodes |
| A fixed effect type plus dependency injection (effect-ts, ZIO; Haskell's `ReaderT Env IO`) | generators / `do` over one `Effect<A, E, R>` type | services are values in a context; no ordering | none exposed to users |
| Algebraic effects and handlers (Koka, Effekt, OCaml 5) | direct style: plain calls | handlers nest; rows track what is left | first-class, one-shot or multi-shot |

In effect-ts terms, a **service** is an effect whose operations are all tail-resumptive, and a **Layer** is a handler plus three things handlers do not give by themselves: it is built once and shared (memoized), it can acquire and release resources with a scope, and it can depend on other Layers. (Sketch, not compiled.)

```ts
class Bucket extends Context.Tag("Bucket")<Bucket, {
  readonly put: (key: string, body: string) => Effect.Effect<void, PutError>
}>() {}

const save = Effect.gen(function* () {
  const bucket = yield* Bucket            // perform: "who is Bucket here?"
  yield* bucket.put("a.txt", "hello")
})                                         // Effect<void, PutError, Bucket>

const InMemory = Layer.succeed(Bucket, { put: () => Effect.void })   // the handler
Effect.runPromise(save.pipe(Effect.provide(InMemory)))               // R becomes never
```

Whether Layers are handlers with extra structure, or a separate construct, is one of the things the effects perspective lays out as options: [perspectives/effects.md §2.7](./perspectives/effects.md#27-dependency-injection-layers-and-their-composition) and [design.md §7](./design.md#7-effects-errors-handlers-layers).

### 9.10 Where the simple story stops

Four things do not fit the request/answer picture cleanly, and every language studied makes a choice about each.

| Problem | What goes wrong | Where it is compared |
| --- | --- | --- |
| **Scoped (higher-order) operations** such as `catch`, `local`, `bracket`, which take a computation as an argument | the meaning depends on handler order; Haskell's effect libraries give different answers for the same program | [perspectives/effects.md §2.18](./perspectives/effects.md#218-scoped-operations-and-handler-order-added-with-batch-b) |
| **Resources** | a handler that never resumes skips the cleanup code after the operation; one that resumes twice runs it twice | [perspectives/effects.md §2.10](./perspectives/effects.md#210-resource-safety) |
| **Function colour** | when effects are separate keywords (`async`, `throws`, `const`) instead of one row, each splits every API in two | [perspectives/effects.md §2.16](./perspectives/effects.md#216-phases-and-inferred-permissions-wing) |
| **Compiling to JavaScript** | handlers that switch stacks need a whole-program transform or engine support on a JS host; handlers that only pass tables along do not | [perspectives/runtime.md](./perspectives/runtime.md) |

### 9.11 Vocabulary

| Term | Meaning |
| --- | --- |
| effect | a named set of operations; also, loosely, anything a function does besides return |
| operation | one request an effect offers (`ask`, `raise`, `put`) |
| perform (`do`, `yield*`) | make the request |
| handler | code that answers the operations of an effect for a delimited computation |
| resume / continue | run the rest of the computation from the perform site with an answer |
| continuation, resumption | "the rest of the computation", as a value |
| one-shot / multi-shot | whether a continuation may be resumed at most once, or many times |
| tail-resumptive | resumes exactly once as the handler's last step; needs no captured continuation |
| deep / shallow handler | stays installed across resumes / handles one operation |
| effect row | the list of effects in a function type, possibly open-ended |
| effect polymorphism | a function generic in the effects of the functions passed to it |
| masking | hiding an inner handler so an operation reaches an outer one |
| capability | a handler passed as a value or hidden argument (lexical binding) |
| evidence passing | compiling handlers by passing a table of the current handlers to every effectful call |
| pure, total | no effects at all; in Koka `total` also means terminating, while `pure` allows exceptions and divergence. The word differs between languages: check the page for each |

---

## 10. Free monads, and colors defined by users

A **function color** is a mark on a function's type that says "calling this is not just computing a value": `async`, `throws`, `IO`. A language can build each color in, or it can provide one general mechanism and let libraries define colors. The general mechanism is the **monad**, and the most general monad is the **free monad**.

The Lean code in this section is a sketch written for this page and was not compiled. Longer treatments: [Rocq: free monads and the positivity check](./languages/rocq/effects.md#3-free-monads-and-the-positivity-check), [Rocq: interaction trees](./languages/rocq/effects.md#4-interaction-trees), [Haskell effects](./languages/haskell/effects.md), [F\* effects](./languages/fstar/effects.md).

### 10.1 A color is a type constructor with two functions

A **monad** is a type constructor `M` (the color) with a way to put a plain value in it and a way to sequence two colored steps.

```lean
class Monad (M : Type → Type) where
  pure : α → M α                       -- a value that does nothing extra
  bind : M α → (α → M β) → M β         -- run the first step, feed its result to the next
```

`Promise` is one such `M`, with `Promise.resolve` as `pure` and `.then` as `bind`. So is "may fail", "reads a config", "has state". `await` is `bind` written as a prefix keyword: the rest of the function is the `α → M β` argument.

That is why a language needs only **one** notation, not one per color. Lean's `do` works for any `Monad`, and so does F#'s computation-expression syntax, where `async { … }`, `task { … }` and `result { … }` are library definitions.

```lean
def addBoth [Monad M] (a b : M Nat) : M Nat := do
  let x ← a          -- "await" in whatever color M is
  let y ← b
  pure (x + y)
```

### 10.2 The free monad: the requests, as data

Writing `bind` by hand for every color is repetitive, and it fixes what the color *means* at the point of definition. The **free monad** separates the two. You list the operations (a **signature**), and you get a monad whose values are just trees of requests: "perform this operation, then continue with this function". Nothing runs.

```lean
-- A signature: each operation, indexed by the type of its answer.
inductive KV : Type → Type where
  | get : String → KV (Option String)
  | put : String → String → KV Unit

-- The free monad over any signature Op.
inductive Free (Op : Type → Type) (α : Type) : Type 1 where
  | pure : α → Free Op α
  | op   : {β : Type} → Op β → (β → Free Op α) → Free Op α     -- a request and the rest of the program

def Free.bind : Free Op α → (α → Free Op β) → Free Op β
  | .pure a,    f => f a
  | .op o next, f => .op o (fun x => (next x).bind f)
```

`Free` lives in `Type 1` because the `op` constructor stores a `β : Type`. That is the only connection to universes (§4): universes say how big a type is, not what color a function has.

A program in this color is a value you can inspect, store or send:

```lean
def copy (src dst : String) : Free KV Unit :=
  .op (.get src) fun v =>
  match v with
  | some s => .op (.put dst s) fun () => .pure ()
  | none   => .pure ()
```

### 10.3 Meaning is given later, by an interpreter

An **interpreter** walks the tree and answers each request. Different interpreters give the same program different meanings: a real database, an in-memory list for tests, a recorder that only logs what would happen.

```lean
def runInMemory : Free KV α → List (String × String) → α × List (String × String)
  | .pure a,                s => (a, s)
  | .op (.get k) next,      s => runInMemory (next (s.lookup k)) s
  | .op (.put k v) next,    s => runInMemory (next ()) ((k, v) :: s)
```

This is the same split as §9: the signature is an effect's operations, the interpreter is its handler, and calling `next` is `resume`.

| Algebraic effects (§9) | Free monad |
| --- | --- |
| effect declaration | the signature `Op` |
| performing an operation | an `op` node in the tree |
| handler | an interpreter (a fold over the tree) |
| `resume(v)` | calling `next v` |
| never resuming | not calling `next` |
| multi-shot | calling `next` twice |
| effect row | a sum of signatures |
| an un-run `Effect` value | a `Free` tree |

effect-ts's `Effect<A, E, R>` is this idea with a fixed, optimised set of node kinds and a fiber runtime as the interpreter: an `Effect` is a description, and `runPromise` interprets it.

### 10.4 What this buys, and what it costs

| | With a free monad in the language itself |
| --- | --- |
| Colors in user land | Yes. A new color is a new signature plus interpreters. No compiler change |
| Proofs about effectful code | Yes. The tree is ordinary data, so its laws are ordinary theorems. Rocq's interaction trees do this |
| Inspection before running | Yes. A handler can read the whole tree: plan, dry-run, derive permissions |
| Performance | The cost. Every step allocates a node, and left-nested `bind`s are quadratic unless re-associated |
| Composing colors | Needs a sum of signatures (a row); plain monads do not compose |
| Scoped operations (`catch`, `local`) | Need extra structure; see [§9.10](#910-where-the-simple-story-stops) |

The usual resolution is to keep the free monad as the **definition** and compile something faster: the compiler implements handlers directly (Koka's evidence passing, OCaml's fibers) and the free-monad interpreter remains the specification that the compiled code must agree with. Two operations connect the views, named as in F\*: **reify** turns a running computation into its tree, and **reflect** runs a tree in the current context. A generic `await` is `reflect`.

### 10.5 What cannot be pushed into a library

Three things remain the compiler's business in every language studied.

| Stays built in | Why |
| --- | --- |
| One control primitive (handlers or delimited continuations) | Without it, user-defined colors are trees that must be interpreted, with the cost above |
| Totality | The checker must know which functions terminate before it can run them inside types and proofs (§7, §8). Koka models non-termination as an effect, but the check is the compiler's |
| Stages | Whether code runs at compile time, deploy time or run time needs quoting and a stage check in the compiler |

### 10.6 Vocabulary

| Term | Meaning |
| --- | --- |
| function color | a mark on a function type that restricts how it is called (`async`, `throws`, an effect row) |
| monad | a type constructor with `pure` and `bind` obeying three laws; the general form of a color |
| `bind` | sequencing: run a colored step, pass its result to the next. `await`, `yield*` and `←` are notations for it |
| free monad | the monad whose values are trees of un-run requests over a signature |
| freer monad | the form used above, with the continuation stored beside the request; needs no `Functor` instance |
| signature | the list of operations of an effect, each with argument and answer types |
| interpreter | a function that gives a free-monad tree a meaning; the same thing as a handler |
| reify / reflect | turn a computation into its tree / run a tree in the current context |
| graded or indexed monad | a monad whose type also records *which* effects occur; an effect row is one |
| modality | a type former that marks *where or when* a value is available (a stage, erased, linear); the type-theory relative of a color that is not about sequencing |

---

## Further reading

- *Theorem Proving in Lean 4*: https://lean-lang.org/theorem_proving_in_lean4/ (chapters on dependent types, propositions and proofs, quantifiers)
- *Functional Programming in Lean*, "Programming with dependent types": https://lean-lang.org/functional_programming_in_lean/
- Liquid Haskell (refinement types): https://ucsd-progsys.github.io/liquidhaskell/
- The Koka book, "Effect handlers": https://koka-lang.github.io/koka/doc/book.html (the clearest introduction to algebraic effects; summarised in [Koka effects](./languages/koka/effects.md))
- The Effekt language tour: https://effekt-lang.org/tour (lexical handlers and capabilities; summarised in [Effekt effects](./languages/effekt/effects.md))
- The OCaml manual, "Effect handlers": https://ocaml.org/manual/effects.html
- The per-language documents in [languages/](./languages/) for each system's own take.
