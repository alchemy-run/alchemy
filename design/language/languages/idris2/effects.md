# Idris 2: effects

Idris 2 has no effect system in the language. Effects are monads, `do` is purely syntactic, and `IO` is a state-passing function over a **linear world token** (`%World`, quantity 1), which is how the type system guarantees the world is never duplicated or dropped. `IO` has no exceptions: a linear bind must run its continuation exactly once. Above `IO` sit the `HasIO` interface, ordinary monad transformers, and `Control.App`, Brady's library that types the exceptions a computation may throw (`App es a`) and whether it may throw at all (`Path`), so that linear resources are only touched on paths that cannot throw. Protocols and state machines are written with linear resources inside an indexed monad (`Control.Linear.LIO`'s `L`). Idris 1's algebraic-effects library (`Effects`) and its state-machine library (`ST`) were not ported; community freer-monad libraries fill the gap. Concurrency is OS threads with mutexes and channels on the Scheme and C backends; there is no async, no structured concurrency and no cancellation. Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not compiled.

---

## 1. `IO` is a linear world-passing function

`PrimIO a` takes the world at quantity 1 and returns a result paired with a new world, also at quantity 1. `IO` wraps it, and `io_bind` runs the action and its continuation exactly once.

```idris
PrimIO : Type -> Type                         -- (real, Brady 2021 §3.3.2; libs/prelude/PrimIO.idr)
PrimIO a = (1 x : %World) -> IORes a

data IORes : Type -> Type where
     MkIORes : (result : a) -> (1 w : %World) -> IORes a

data IO : Type -> Type where
     MkIO : (1 fn : PrimIO a) -> IO a

io_bind : (1 act : IO a) -> (1 k : a -> IO b) -> IO b
io_bind (MkIO fn) k
    = MkIO (\w => let MkIORes x' w' = fn w
                      MkIO res = k x' in
                      res w')
```

The paper names two consequences: "the outside world is never duplicated or thrown away", and "There is no built-in mechanism for exception handling, because the type of io_bind requires that the continuation is executed exactly once." `unsafePerformIO` manufactures a fresh world (`unsafeCreateWorld`), so the guarantee holds only for code that does not use it. Linearity is gone by code generation; the token itself is still passed at run time as a dummy value that each backend creates (`%MkWorld` compiles to `WorldVal`, [runtime](runtime.md#the-world-token)).

### `HasIO` and `HasLinearIO`

Library I/O is written against an interface, not `IO` itself. In the source at `0f3cee3`, `HasIO` lifts non-linearly and a separate `HasLinearIO` lifts a linear `IO`; the tutorial still shows the older single linear signature.

```idris
interface Monad io => HasLinearIO io where    -- (real, libs/prelude/Prelude/IO.idr)
  constructor MkHasLinearIO
  liftIO1 : (1 _ : IO a) -> io a

HasLinearIO io => HasIO io where
  liftIO x = liftIO1 x

primIO : HasIO io => (fn : (1 x : %World) -> IORes a) -> io a
```

### Errors without exceptions

Primitives that can fail return `Either`; `do` has a pattern-matching bind with alternatives to keep the happy path flat. `idris_crash` (`%unsafe`, `partial`) aborts.

```idris
openFile : (f : String) -> (m : Mode) -> IO (Either FileError File)   -- (real, tutorial)

readNumbers : IO (Maybe (Nat, Nat))           -- (real, tutorial "Pattern Matching Bind")
readNumbers
  = do Just x_ok <- readNumber
            | Nothing => pure Nothing
       Just y_ok <- readNumber
            | Nothing => pure Nothing
       pure (Just (x_ok, y_ok))
```

Compared with Lean ([Lean effects](../lean4/effects.md#io-eio-baseio-st)): Lean's `IO` is `EIO IO.Error` with built-in `throw`/`try`; Idris's `IO` cannot throw by construction, and exceptions live in libraries.

---

## 2. Monads and transformers

`base` has the usual transformer stack: `Control.Monad.State`, `Reader`, `Writer`, `RWS`, `Either`, `Maybe`, `Identity`, `Trans`, and `ST` with `runST : (forall s . ST s a) -> a` over `IORef`s. Interfaces with **determining parameters** (`interface Monad m => MonadState s (0 m : Type -> Type) | m`) play the role of functional dependencies. `do` can be qualified (`Prelude.do`) or locally rebound, which matters below.

```idris
interface Monad m => MonadState s (0 m : Type -> Type) | m where   -- (real, tutorial "Interfaces")
  get : m s
  put : s -> m ()
```

The `Monad` interface cannot say "this bind runs its continuation once", which is why linear code uses its own binds ([§4](#4-linear-resources-and-indexed-monads)). Laws are not part of the interfaces; the `Control.Algebra` attempt in `contrib` was removed in v0.8.0 as "broken, unfixed for years".

---

## 3. `Control.App`: exceptions and linearity in the type

### The type

`App {l} es a` is a computation over a list of possible error types `es` (`Error` is a synonym for `Type`), with a `Path` saying whether it may throw. Effects are interfaces over `es`.

```idris
data App : {default MayThrow l : Path} ->     -- (real, docs "Introducing App")
           (es : List Error) -> Type -> Type

data Path = MayThrow | NoThrow

hello : Console es => App es ()
hello = putStrLn "Hello, App world!"

main : IO ()
main = run hello                              -- run : App {l} Init a -> IO a,  Init = [AppHasIO]
```

### Exceptions, handlers, state

`throw`/`catch` need a `HasErr` proof that the error type is in the list; `handle` introduces one exception type, so the type records which errors are still unhandled. `new` introduces a labelled state, stored in an `IORef` "primarily for performance reasons".

```idris
data HasErr : Error -> List Error -> Type where   -- (real, docs "Exceptions and State")
     Here : HasErr e (e :: es)
     There : HasErr e es -> HasErr e (e' :: es)

throw : HasErr err es => err -> App es a
catch : HasErr err es => App es a -> (err -> App es a) -> App es a
handle : App (err :: e) a -> (onok : a -> App e b) -> (onerr : err -> App e b) -> App e b

get : (0 tag : _) -> State tag t e => App {l} e t
put : (0 tag : _) -> State tag t e => (1 val : t) -> App {l} e ()
new : t -> (1 p : State tag t e => App {l} e a) -> App {l} e a
```

The `es` list is closer to Effect's error channel than to a row: it is an ordered list, membership is a proof found by search, and only `handle` removes an element. The interfaces (`Console`, `FileIO`, `PrimIO`) are effect *capabilities*; implementations are chosen by interface resolution, which is the nearest thing to a Layer in the standard library.

```idris
interface Has [Exception IOError] e => FileIO e where   -- (real, docs "Defining Interfaces")
  withFile : String -> Mode ->
             (onError : IOError -> App e a) ->
             (onOpen : File -> App e a) ->
             App e a
  fGetStr : File -> App e String
  ...

Has [PrimIO, Exception IOError] e => FileIO e where
  withFile fname m onError proc
      = do Right h <- primIO $ openFile fname m
              | Left err => onError (FileErr (toFileEx err))
           res <- catch (proc h) onError
           primIO $ closeFile h
           pure res
```

### Why `Path` exists: linearity and exceptions do not mix

A linear resource must be used exactly once; an exception thrown between its creation and its consumption would skip the use. `App`'s bind computes the resulting path, and a separate `bindL` runs a continuation exactly once but only after an action that cannot throw.

```idris
data SafeBind : Path -> (l' : Path) -> Type where       -- (real, docs "Linear Resources")
     SafeSame : SafeBind l l
     SafeToThrow : SafeBind NoThrow MayThrow

(>>=) : SafeBind l l' => App {l} e a -> (a -> App {l=l'} e b) -> App {l=l'} e b

bindL : App {l=NoThrow} e a -> (1 k : a -> App {l} e b) -> App {l} e b
```

`App1` goes further: a linear-only computation (`Usage = One | Any` on its result) that "can never throw", with `app`/`app1` to move between the two worlds.

```idris
data App1 : {default One u : Usage} -> (es : List Error) -> Type -> Type   -- (real)

app  : (1 p : App {l=NoThrow} e a) -> App1 {u=Any} e a
app1 : (1 p : App1 {u=Any} e a) -> App {l} e a
```

The paper's verdict on the same tension: "Linearity and exceptions do not mix well, since when we catch an exception, we need to know what state the machine was in at the point it was thrown in order to clean up effectively." The `FileIO` docs choose bracketing over linear handles for ordinary programs: "One could also imagine an interface using a linear resource for the file, which might be appropriate in some safety critical contexts, but for most programming tasks, exceptions should suffice."

---

## 4. Linear resources and indexed monads

### `L`: one bind for erased, linear and unrestricted results

`Control.Linear.LIO` wraps any monad with a `Usage` on each result. Because there is no quantity polymorphism, the continuation's type is computed from the action's usage ([type-system](type-system.md#what-quantities-cannot-do-yet)). The library is an interpreter: `L` is a data type of `Pure0`/`Pure1`/`PureW`/`Action`/`Bind`, run by `run`.

```idris
data L : (io : Type -> Type) -> {default Unrestricted use : Usage} -> (ty : Type) -> Type where
     Pure0 : (0 _ : a) -> L io {use=0} a      -- (real, libs/linear/Control/Linear/LIO.idr)
     Pure1 : (1 _ : a) -> L io {use=1} a
     PureW : a -> L io a
     Action : (1 _ : io a) -> L io {use} a
     Bind : {u_act : _} -> (1 _ : L io {use=u_act} a) ->
            (1 _ : ContType io u_act u_k a b) -> L io {use=u_k} b

(>>=) : {u_act : _} -> LinearBind io =>
        L io {use=u_act} a -@ ContType io u_act u_k a b -@ L io {use=u_k} b
```

### A protocol in types: the ATM

The state of the machine is an index; each operation consumes the old handle and returns a new one; `checkPIN` returns a handle whose state is computed from the result, so the program must branch before dispensing.

```idris
insertCard : (1 _ : ATM Ready) -> L {use=1} (ATM CardInserted)          -- (real, Brady 2021 Listing 2)
checkPIN   : (1 _ : ATM CardInserted) -> (pin : Int) ->
             L {use=1} (Res PINCheck (\res => ATM (case res of
                                                     CorrectPIN => Session
                                                     IncorrectPIN => CardInserted)))
dispense   : (1 _ : ATM Session) -> L {use=1} (ATM Session)
ejectCard  : HasCard st => (1 _ : ATM st) -> L {use=1} (ATM Ready)

runATM : L ()                                                           -- (real, Listing 3)
runATM = do m <- initATM
            m <- insertCard m
            ok # m <- checkPIN m 1234
            m <- message m "Checking PIN"
            case ok of
              CorrectPIN => do m <- dispense m
                               m <- ejectCard m
                               shutDown m
              IncorrectPIN => do m <- ejectCard m
                                 shutDown m
```

Leaving out `shutDown` is a "0 uses of linear name" error; calling `dispense` in `CardInserted` is a unification error. This is typestate (the paper compares it to Typestate) with first-class types for transitions whose target is only known at run time.

### Session types

`Channel (Send ty next)` can only `send` a `ty`; the rest of the protocol is `next val`, computed from the value sent. `fork` derives client and server channel types from one global `Protocol`, and linearity forces both sides to run to `close` (sketched in the paper; the paper assumes total, non-failing processes and lists timeouts, exceptions and distribution as future work).

```idris
data Actions : Type where                     -- (real, Brady 2021 §5)
  Send : (a : Type) -> (a -> Actions) -> Actions
  Recv : (a : Type) -> (a -> Actions) -> Actions
  Close : Actions

send : (1 chan : Channel (Send ty next)) -> (val : ty) -> L {use=1} (Channel (next val))
recv : (1 chan : Channel (Recv ty next)) -> L {use=1} (Res ty (\val => Channel (next val)))
```

The shipped `network` library has an "experimental linear type based API to sockets" in the same style (`Control.Linear.Network`, [metaprogramming](metaprogramming.md#state-machines-whose-next-state-is-computed-from-a-result)).

---

## 5. Algebraic effects: Idris 1's libraries and their fate

Idris 1 had two effect libraries built on dependent types:

- **`Effects`** (Brady, *Resource-dependent algebraic effects*, TFP 2014; *Programming and reasoning with algebraic effects and dependent types*, ICFP 2013): an embedded DSL where each effect carries a resource whose type can change, `Eff a [STATE Int, STDIO]` style, with handlers per effect.
- **`ST`** (Brady, *State machines all the way down*, 2016 draft): typed state transitions over labelled resources.

Neither is in Idris 2's libraries (`libs/` has no `Effects` or `Control.ST`). The ECOOP paper explains the change of direction: indexed monads and effect DSLs "are effective, but generally difficult to compose; even if we can compose effects in a single EDSL, it is hard to compose multiple EDSLs", whereas with linearity in the core "tracking state changes, which we have previously had to encode in a state-tracking monad, is now possible directly in the language". `Control.App` and `L` are the replacements.

Community libraries (all in the `pack` collection, read from their READMEs only):

| Library | Style | Status |
| --- | --- | --- |
| `stefan-hoeck/idris2-eff` | Extensible effects over a stack-safe freer monad (`idris2-freer`); `Choose`, `Except`, `Reader`, `State`, `Writer` | In the current pack collection |
| `Russoul/Idris2-Effect` | fused-effects style | Last noted as tested on Idris 2 0.5.1 |
| `alissa-tung/eff` | Port of resource-dependent effects | Archived; describes itself as "Unusable" |

No library offers multi-shot continuations or handler-level access to the continuation as a first-class value beyond what a free monad gives; there are no delimited continuations in the runtime.

---

## 6. Totality and partiality as effects

Partiality is tracked per definition, not in types. A `partial` function and a `total` one have the same type; the difference is that partial definitions do not reduce during type checking, and a function calling a partial one cannot itself be `total`. The default since Idris 2 is `covering` (missing patterns are errors; non-termination is allowed). There is no `Div` effect or partiality monad in the standard library; `Inf` and `Stream` give productive codata. Compare Lean's `partial`/`partial_fixpoint` ladder ([Lean type-system](../lean4/type-system.md#3-termination)) and [open question 3](../../design.md#open-question-3-non-termination).

```idris
partial fromMaybe : Maybe a -> a              -- (real, tutorial) runtime error on Nothing
fromMaybe (Just x) = x
```

Laziness is an effect in the type (`Lazy a`, `Inf a`). On Chez and Racket, non-top-level `Lazy` values are not memoised unless the `lazy=weakMemo` directive is set (v0.8.0).

---

## 7. Concurrency

### Threads, locks, channels

`fork : (1 prog : IO ()) -> IO ThreadID` starts an OS thread on Chez (`blodwen-thread`) and RefC (`refc_fork`); there is no JavaScript implementation (a `%foreign_impl` example in the docs fills it with `throw new Error()`). `threadWait` is Scheme-only. `System.Concurrency` provides thread-local data, mutexes, condition variables, semaphores, barriers and channels; `channelGetNonBlocking`, `channelGetWithTimeout`, `getThreadId` and `IORef.atomically` are Chez-only (v0.8.0).

```idris
fork : (1 prog : IO ()) -> IO ThreadID        -- (real, libs/prelude/Prelude/IO.idr)
threadWait : (1 threadID : ThreadID) -> IO ()

makeMutex : HasIO io => io Mutex              -- (real, libs/base/System/Concurrency.idr)
makeChannel : HasIO io => io (Channel a)
```

`contrib`'s `System.Future` gives `fork : Lazy a -> Future a` and `await`, Scheme only.

### Linear concurrency

`System.Concurrency.Linear` runs linear computations in parallel and returns a linear pair; its implementation bypasses the checker with `assert_linear`, with a comment arguing why that is safe.

```idris
par1 : L1 IO a -@ L1 IO b -@ L1 IO (LPair a b)  -- (real, libs/linear/System/Concurrency/Linear.idr)
par1 ioa iob
  = do recva <- concurrently1 ioa
       recvb <- concurrently1 iob
       a <- recva
       b <- recvb
       pure1 (a # b)

-- inside concurrently1:
-- "This unsafe implementation temporarily bypasses the linearity checker."
withChannel ch = assert_linear $ \ act => do ...
```

`Control.App`'s `PrimIO.fork` starts the child in a fresh error list `e'` "so that states are only available in a single thread", a type-level isolation rule.

### What is missing

No async/await, no green threads or fibers, no structured concurrency, no cancellation or interruption API, no timeouts beyond the Chez channel helper, no data-race freedom guarantee (sharing an `IORef` across threads is allowed). Effect's fibers, `Scope` and interruption have no counterpart.

---

## 8. Resources

Three patterns coexist:

| Pattern | Example | Cleanup on failure |
| --- | --- | --- |
| Bracket over `Either` | `System.File.withFile : … -> (onOpen : File -> io (Either a b)) -> io (Either a b)` | Runs if `onOpen` returns; a crash or foreign exception skips `closeFile` |
| Bracket with `catch` | `Control.App.FileIO.withFile` | Closes after `catch` |
| Linear handle | `Control.Linear.Network.Socket st` | Type error if not closed; but no exceptions allowed on that path |

Plus GC finalisers for foreign pointers (`onCollect : Ptr t -> (Ptr t -> IO ()) -> IO (GCPtr t)`), which run "when the garbage collector determines that the pointer is no longer accessible, or at the end of execution" and may not be supported on every backend ([memory §9](memory.md#9-resources-that-are-not-memory)).

---

## Trade-offs

| Choice | Gain | Cost |
| --- | --- | --- |
| Linear `%World` in `IO` | Type-level argument that I/O is sequenced and not duplicated | No exceptions in `IO`; `unsafePerformIO` breaks it |
| Errors as an ordered list (`App es`) | Exact set of throwable types; `handle` removes one | Membership proofs, ordering; not a row |
| `Path` | Linear resources and exceptions in one library | Two binds (`>>=`, `bindL`), two monads (`App`, `App1`), explicit transitions |
| Effects as interfaces over `es` | Swappable implementations | Implementation choice by interface search, no explicit Layer value |
| No algebraic effects in core | Simple core | Libraries re-implement free monads; no continuations to capture |

## Options to take

- **Typing "may this code throw?" separately from "what may it throw?"** (`Path` vs `es`), because linear resources need the first.
- **`Res`-style results** whose second component's type depends on the first.
- **Computing a protocol's local types from one global description** (session types from `Protocol`).

## Options to leave

- **A world token as the only effect discipline.** It proves sequencing, not which effects happen; `Control.App` had to be added on top.
- **Concurrency primitives that exist on some backends only**, discovered at link time.

## Questions it raises

- If effects are handlers with Layers, how do linear resources survive an aborting handler? Idris's answer (forbid throwing on linear paths) is one end of the range; finalisers are the other.
- Should "runs its continuation exactly once" be a property of a handler that the type system can see, as `bindL` makes it for `App`?

## Sources

- Idris 2 documentation at `0f3cee3` (https://idris2.readthedocs.io/en/latest/): `app/index`, `app/introapp`, `app/interfaces`, `app/exceptionsstate`, `app/linear` (all of `Control.App`); `tutorial/interfaces` (`do`, `HasIO`, transformers); `tutorial/typesfuns` (I/O, laziness, codata); `ffi/ffi` (finalisers, `PrimIO`); `backends/backend-cookbook` (the world token); `faq/faq`.
- E. Brady, *Idris 2: Quantitative Type Theory in Practice*, ECOOP 2021, https://arxiv.org/abs/2104.00480: `IO` definition, `L`, ATM, session types, related-work discussion of effect EDSLs.
- E. Brady, *Programming and Reasoning with Algebraic Effects and Dependent Types*, ICFP 2013, and *Resource-Dependent Algebraic Effects*, TFP 2014; *State Machines All The Way Down*, 2016 draft — Idris 1 libraries, cited for history; not re-read for these pages, content from the ECOOP paper's related work and general knowledge.
- Library sources at `0f3cee3`: `libs/prelude/PrimIO.idr`, `libs/prelude/Prelude/IO.idr`, `libs/base/Control/App.idr`, `libs/base/Control/Monad/*`, `libs/base/System/Concurrency.idr`, `libs/base/System/File/Handle.idr`, `libs/linear/Control/Linear/LIO.idr`, `libs/linear/System/Concurrency/Linear.idr`, `libs/network/Control/Linear/Network.idr`, `libs/contrib/System/Future.idr`.
- `CHANGELOG.md` v0.8.0 (Chez-only concurrency helpers, `lazy=weakMemo`, `Control.Algebra` removal).
- Community effect libraries: https://github.com/stefan-hoeck/idris2-eff, https://github.com/stefan-hoeck/idris2-freer, https://github.com/Russoul/Idris2-Effect, https://github.com/alissa-tung/eff (READMEs via search results only).
