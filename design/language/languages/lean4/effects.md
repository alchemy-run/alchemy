# Lean 4: effects

`do` notation, monads and transformer stacks, `IO`/`EIO`/`ST`, exceptions, tasks and `Async`. Back to [overview](overview.md). The extensible `do` elaborator is on [metaprogramming](metaprogramming.md#extensible-do-lean-429); verifying monadic code (`vcgen`) on [verification](verification.md#vcgen-hoare-triples-over-any-monad). Snippets are copied from the sources unless marked **(sketch)**.

---

## `do` with `let mut`, `for`, early `return`

Imperative-looking code that is pure. `Id.run` gives local effects in pure functions.

```lean
def three : Nat := Id.run do
  let mut x := 0
  for _ in [1, 2, 3] do
    x := x + 1
  return x

def firstNeg (xs : Array Int) : Option Int := Id.run do
  for h : i in 0...xs.size do              -- (sketch)
    if xs[i] < 0 then return some xs[i]     -- early return; `h` carries the bound
  return none
```

Also: `break`, `continue`, `while`, `repeat … until`, `unless`, single-branch `if`, parallel `for x in xs, y in ys`, `let some x ← e | fallback`, and nested actions `(← e)`.

## How it desugars

```
do e1; es                  ⇒ e1 >>= fun () => do es
do let x ← e1; es          ⇒ e1 >>= fun x => do es
let some x ← e1? | fb      ⇒ match with default alternative | _ => fb
(← e) inside a step        ⇒ hoisted to a fresh `let y ← e` before that step
for x in xs do body        ⇒ ForIn.forIn xs init fun x b => … ForInStep.yield b
break / return             ⇒ ForInStep.done …
let mut                    ⇒ a state-like whole-block transformation
early return               ⇒ "akin to ExceptT α m α", scoped to the enclosing do block
```

Since Lean 4.29 (opt-in; the default from 4.32, per the release notes) the elaborator behind this is continuation-passing and user-extensible ([metaprogramming](metaprogramming.md#extensible-do-lean-429)).

## Monads and transformer order

No effect rows: effects are monads and transformer stacks, with `-Of` classes for several states of different types.

```lean
def StateT  σ m α := σ → m (α × σ)
def ExceptT ε m α := m (Except ε α)
def ReaderT ρ m α := ρ → m α

-- ExceptT String (StateM Nat)  keeps state after a throw
-- StateT Nat (Except String)   rolls it back
```

Effect polymorphism is `[Monad m] [MonadStateOf σ m] [MonadExcept ε m]`; lifting is automatic via `MonadLiftT`; higher-order operations need `MonadControl`. `modify`/`modifyGet` exist so the state keeps one reference and stays updatable in place ([runtime](runtime.md#reference-counting-and-reuse-functional-but-in-place)).

## `IO`, `EIO`, `BaseIO`, `ST`

`IO` is a world-token state monad with typed errors; it is deliberately opaque to the logic ("essentially black boxes… not amenable to verification").

```lean
@[reducible] def IO : Type → Type := EIO IO.Error
def EIO : Type → Type → Type := fun ε α => EST ε IO.RealWorld α
-- BaseIO: cannot throw; auto-promoted to IO

def runST {α : Type} (x : (σ : Type) → ST σ α) : α   -- local mutation, deterministic
```

## Exceptions

`try`/`catch`/`finally` desugar to `MonadExcept.tryCatch` and `MonadFinally`; `throw` is a method, not a language construct.

```lean
repeat
  try
    accessControl
    break
  catch
    | .userError "Incorrect password" => continue
    | other => throw other
```

Instantiating an error parameter at `Empty` proves a call cannot fail:

```lean
match f (ε := Empty) n with
| .error e => Empty.elim e
| .ok v => v
```

## Tasks and `Async`

`Task` is a runtime primitive (pure tasks die when dropped; IO tasks cancel cooperatively). `Async` is tasks plus promises over libuv, with no CPS transform.

```lean
def fetchBoth : Async (String × String) := do
  let color ← async fetchColor
  let flavor ← async fetchFlavor
  return (← await color, ← await flavor)
```

## Trade-offs

| Lean | Consequence for us |
| --- | --- |
| Transformer stacks | Order changes meaning; lifting boilerplate; `MonadControl` for `catch`-like ops |
| `do` as a whole-block rewrite | Great ergonomics on any monad; we can reuse it over handlers |
| `IO` opaque to the logic | Programs that do IO cannot be verified except through abstractions (`vcgen`, [verification](verification.md#vcgen-hoare-triples-over-any-monad)) |
| Refcount-driven finalization | Handles close at last reference; JS has no equivalent |

## What we take

- **Pluggable `pure`/`bind` in `do` elaboration**, extended so a library can retarget `do` to effect handlers ([§7](../../design.md#7-effects-errors-handlers-layers)). Mechanism: [metaprogramming](metaprogramming.md#extensible-do-lean-429).

## What we leave

- **Monad transformers as the effect system.** Ordering changes meaning, lifting needs `MonadControl`, and `IO` is opaque. We keep `do`'s surface over algebraic handlers instead ([§7](../../design.md#7-effects-errors-handlers-layers)).

## Sources

- Lean reference manual (https://lean-lang.org/doc/reference/latest/): `Terms/do--Notation`, `Functors___-Monads-and--do--Notation/` (`API-Reference`, `Laws`, `Lifting-Monads`, `Syntax`, `Varieties-of-Monads`), `IO/` (`Async`, `Control-Structures`, `Logical-Model`, `Mutable-References`, `Tasks-and-Threads`, and the rest), `Iterators/`
- *Functional Programming in Lean*: `Monads/`, `Functors___-Applicative-Functors___-and-Monads/`, `Monad-Transformers/` (incl. `Ordering-Monad-Transformers`, `More-do-Features`)
- Full page list: [overview](assessment.md#sources)
