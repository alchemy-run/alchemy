# PureScript: effects, errors, concurrency

PureScript is pure and strict: a function type `a -> b` performs no side effects, and native side effects are values of type `Effect a`, which at run time are zero-argument JavaScript functions. Until 2018 the effect type carried a **row of effect labels** (`Eff (console :: CONSOLE | e) a`), the same idea as Koka's effect rows but without handlers; it was removed because the row was a phantom that guaranteed little and produced hard unification errors. Today the ecosystem has three layers: `Effect` (synchronous, untracked), `Aff` (asynchronous, with fibers, cancellation and `bracket`, implemented as a JavaScript interpreter), and opt-in libraries for typed effects: monad-transformer classes (`MonadState`, `MonadAsk`, …) and `purescript-run`, which recovers row-typed **algebraic effects** as a free monad over `Variant` functors. Errors are `Either`/`ExceptT` values, JavaScript exceptions inside `Effect`/`Aff`, or `Variant`-typed checked exceptions. Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from a cited source and **(sketch)** when written for this page and not compiled. Versions: `effect` 4.x, `aff` 7.x/8.x, `run` 5.x, `st` 6.x (current registry versions; exact numbers not pinned).

---

## 1. `Effect`: native side effects as thunks

An `Effect a` is a description of a computation; building one does nothing, running one is calling a function. Effects can be passed around and run zero or many times. **(real, `purescript-effect` README)**

```purescript
-- | Runs an effect three times, provided that the given condition is true.
thriceIf :: Boolean -> Effect Unit -> Effect Unit
thriceIf cond effect =
  if cond
    then do
      effect
      effect
      effect
    else
      pure unit
```

The whole monad is four lines of JavaScript. **(real, `purescript-effect` `src/Effect.js`)**

```javascript
export const pureE = function (a) {
  return function () {
    return a;
  };
};

export const bindE = function (a) {
  return function (f) {
    return function () {
      return f(a())();
    };
  };
};
```

The compiler special-cases it ("magic do"): a `do` block in `Effect` is compiled to straight-line JavaScript rather than nested `bind` calls. **(real, `purescript-effect` README)**

```javascript
var printRandom = function __do() {
  var $0 = Effect_Random.random();
  return Effect_Console.log(Data_Show.show(Data_Show.showNumber)($0))();
};
```

There is no safe `Effect a -> a`; `unsafePerformEffect` exists in `Effect.Unsafe` and "is best avoided outside of exceptional circumstances" (README). `main :: Effect Unit` is the only entry point the build tools call.

| | TypeScript + effect ([effects](../typescript-effect/effects.md)) | PureScript `Effect` |
| --- | --- | --- |
| Representation | `Effect<A, E, R>` fiber-interpreted data | zero-argument JS function |
| Error channel in type | `E` | none (exceptions are untyped `Error`) |
| Requirements in type | `R` (services) | none |
| Async | built in | separate `Aff` type |
| Interruption | built in | `Aff` only |

## 2. The `Eff` row and why it was removed

From 2014 to 2018, `Eff` was indexed by a row of effects of kind `Effect`. **(real, `purescript-eff` v3.1.0 `src/Control/Monad/Eff.purs`)**

```purescript
-- | The kind of all effect types.
-- | Declare new effect types using `foreign data` declarations, as follows:
-- |   foreign import data MyEffect :: Effect
foreign import kind Effect

foreign import data Eff :: # Effect -> Type -> Type

foreign import pureE :: forall e a. a -> Eff e a
foreign import bindE :: forall e a b. Eff e a -> (a -> Eff e b) -> Eff e b

type Pure a = Eff () a
foreign import runPure :: forall a. Pure a -> a
```

A logging function had a type like `MonadEff (console :: CONSOLE | eff) m => …` (0.8.3 changelog). The row was purely a type-level annotation: the runtime was the same zero-argument function as today's `Effect`, so there was nothing to *handle*. Version 0.12 (2018) replaced it with `Effect :: Type -> Type`. The reasons, from the tracking issue (compiler #3080) and the deprecation notice:

| Reason given | Source |
| --- | --- |
| "getting the effect rows to line up was sometimes quite tricky, without providing a great deal of benefit" | `purescript-eff` deprecation notice |
| "the effect row is purely a phantom type and does not allow introspection"; no interpreters can be specified | issue #3080, comment by a core contributor |
| `Eff` "is always a 0-argument JS function, which means you can't have different implementations for different effects" | issue #3080 |
| effect rows "are anti-modular in that you need a canonical location for an effect like DOM", and add complexity with little benefit in small/medium projects | issue #3080 |
| "So many unintuitive errors for things which *should* work" | issue #3080 |
| effect rows did not really guarantee which effects ran; exception tracking was poor | PureScript-Resources, "Why did PureScript go from Eff to Effect?" |

There was dissent ("This is one of the only reasons I use PureScript over transpiling Haskell", #3080). The migration was mostly renames, except for code that used tricks with types of kind `Type -> Effect` (PureScript-Resources). The deprecation notice points to `purescript-run` for people who want rows, because it "uses a similar effect row mechanic but provides true algebraic effect handling".

The lesson for a designer is specific: **an effect row with no handlers and no per-effect semantics was judged not worth its inference cost**. Koka's rows ([Koka effects](../koka/effects.md)) differ on exactly those points: each label has operations and handlers, and the row determines the compiled code.

## 3. `Aff`: asynchronous effects, fibers, cancellation

`Aff a` is an asynchronous computation that may fail with a JavaScript `Error`. It is the closest thing to effect-ts's `Effect` in the ecosystem: fibers, cancellation, `bracket`, supervision, parallel applicative, racing. **(real, `purescript-aff` docs)**

```purescript
deleteBlankLines path = do
  contents <- loadFile path
  let contents' = S.join "\n" $ A.filter (\a -> S.length a > 0) (S.split "\n" contents)
  saveFile path contents'
```

`Aff` is not a JavaScript Promise. It is an ADT interpreted by a scheduler written in JavaScript; the file's header gives the data type in PureScript notation. **(real, `purescript-aff` `src/Effect/Aff.js`)**

```javascript
  /*
  data Aff eff a
    = Pure a
    | Throw Error
    | Catch (Aff eff a) (Error -> Aff eff a)
    | Sync (Eff eff a)
    | Async ((Either Error a -> Eff eff Unit) -> Eff eff (Canceler eff))
    | forall b. Bind (Aff eff b) (b -> Aff eff a)
    | forall b. Bracket (Aff eff b) (BracketConditions eff b) (b -> Aff eff a)
    | forall b. Fork Boolean (Aff eff b) ?(Fiber eff b -> a)
    | Sequential (ParAff aff a)
  */
```

### 3.1 Fibers and cancellation

A **fiber** is a lightweight thread of `Aff` execution; on JavaScript it is cooperative: "forking does not actually cause the computation to be run in a separate thread" (Aff docs). The signatures **(real, `src/Effect/Aff.purs`)**:

```purescript
forkAff    :: forall a. Aff a -> Aff (Fiber a)
joinFiber  :: Fiber ~> Aff
killFiber  :: forall a. Error -> Fiber a -> Aff Unit   -- runs cancelers and cleanup, blocks until exited
supervise  :: forall a. Aff a -> Aff a                 -- kills fibers forked inside when the parent completes
invincible :: forall a. Aff a -> Aff a                 -- runs an effect such that it cannot be killed
```

Cancellation is cooperative through **cancelers**: every primitive async action built with `makeAff` returns an effect that unschedules it. **(real, Aff docs)**

```purescript
makeAff :: forall a. ((Either Error a -> Effect Unit) -> Effect Canceler) -> Aff a
```

### 3.2 Resources

`bracket` guarantees release: "Neither acquisition nor disposal may be cancelled and are guaranteed to run until they complete" (`Aff.purs`). **(real, Aff docs)**

```purescript
example =
  bracket
    (openFile myFile)
    (\file -> closeFile file)
    (\file -> appendFile "hello" file)
```

There is no `Scope` service or `Layer` type in the core libraries; resource lifetimes are lexical (`bracket`, `finally`, `generalBracket`) or tied to a supervised fiber.

### 3.3 Parallelism and racing

`ParAff` is the applicative for parallel composition; its `Alternative` instance races and cancels the losers. **(real, Aff docs)**

```purescript
-- Make a request with a 3 second timeout
example =
  sequential $ oneOf
    [ parallel (Just <$> Ajax.get "https://foo.com")
    , parallel (Nothing <$ delay (Milliseconds 3000.0))
    ]
```

### 3.4 Promises

JavaScript promises cross into `Aff` through `aff-promise`; an `Effect` returning a `Promise` is converted with `toAffE`. **(real, PureScript by Example ch. 10)**

```purescript
foreign import sleepImpl :: Int -> Effect (Promise Unit)

sleep :: Int -> Aff Unit
sleep = sleepImpl >>> toAffE
```

## 4. `Run`: extensible effects on `Variant` functors

`purescript-run` is "an implementation of extensible, algebraic effects": a program is a free monad over a `VariantF` of effect functors, so its type lists the effects it uses as a row, and **handlers** (interpreters) discharge them one at a time. **(real, `purescript-run` README)**

```purescript
newtype Run r a = Run (Free (VariantF r) a)

data TalkF a
  = Speak String a
  | Listen (String -> a)

type TALK r = (talk :: TalkF | r)
_talk = Proxy :: Proxy "talk"

speak :: forall r. String -> Run (TALK + r) Unit
speak str = Run.lift _talk (Speak str unit)

listen :: forall r. Run (TALK + r) String
listen = Run.lift _talk (Listen identity)

program :: forall r. Run (TALK + r) Unit
program = do
  speak $ "Hello, what is your name?"
  name <- listen
  speak $ "Nice to meet you, " <> name
```

`TALK + r` is `RowApply` from `Type.Row`: a type synonym applied to a row, so effect sets compose by addition. A handler interprets one label and forwards the rest with `send`; the result type has that label removed. **(real, README)**

```purescript
handleTalk :: forall r. TalkF ~> Run (EFFECT + r)
handleTalk = case _ of
  Speak str next -> do
    liftEffect $ Console.log str
    pure next
  Listen reply -> do
    pure (reply "I am Groot")

runTalk
  :: forall r
   . Run (EFFECT + TALK + r)
  ~> Run (EFFECT + r)
runTalk = interpret (on _talk handleTalk send)
```

A pure handler with state, eliminating the effect entirely. **(real, README)**

```purescript
runDinnerPure :: forall r a. Tally -> Run (DINNER + r) a -> Run r (Tuple Bill a)
runDinnerPure = runAccumPure
  (\tally -> on _dinner (Loop <<< handleDinner tally) Done)
  (\tally a -> Tuple tally.bill a)
```

### 4.1 Continuations are ordinary functions, so multi-shot works

Because the continuation in a `Free` node is a plain PureScript function, a handler can resume it twice. The library's nondeterminism handler does exactly that. **(real, `purescript-run` `src/Run/Choose.purs`)**

```purescript
runChoose :: forall f a r. Alternative f => Run (CHOOSE + r) a -> Run r (f a)
runChoose = loop
  where
  handle = Run.on _choose Left Right
  loop r = case Run.peel r of
    Left a -> case handle a of
      Left a' -> case a' of
        Empty -> pure empty
        Alt k -> do
          x <- loop (k true)    -- resume the continuation with true
          y <- loop (k false)   -- and again with false
          pure (alt x y)
      Right a' ->
        Run.send a' >>= loop
    Right a ->
      pure (pure a)
```

### 4.2 Costs

| Cost | Source |
| --- | --- |
| Every operation allocates a `Free` node and a `VariantF` value; interpretation is a loop over data | design of `Run` (README) |
| Stack safety must be chosen: "`Effect`, however, is not stack safe, and you should use the `*Rec` variations"; `*Cont` interpreters cannot guarantee it | README "Stack-safety" |
| `onMatch`/`match` record sugar "can be finicky" with polymorphic handlers | README |
| No integration with `Aff` cancellation semantics beyond interpreting into `Aff` | not documented; inferred |

`Run` is a library, not the platform: Halogen, Payload and most of the ecosystem use `Aff` and type classes. That is the practical outcome of the 2018 decision.

## 5. Typed capabilities with type classes

The common alternative to `Run` is **mtl style**: functions are polymorphic in the monad and require capabilities as class constraints; one concrete transformer stack (often `ReaderT Env Aff`) satisfies them at the edge. **(real, PureScript by Example ch. 11)**

```purescript
get    :: forall m s. MonadState s m =>             m s
put    :: forall m s. MonadState s m => s        -> m Unit
modify :: forall m s. MonadState s m => (s -> s) -> m Unit
```

A transformer stack in full. **(real, book ch. 11)**

```purescript
type Parser = StateT String (WriterT Log (ExceptT Errors Identity))

split :: Parser String
split = do
  s <- get
  lift $ tell ["The state is " <> s]
  case s of
    "" -> lift $ lift $ throwError ["Empty string"]
    _ -> do
      put (drop 1 s)
      pure (take 1 s)
```

The ordering of transformers changes semantics (with `ExceptT` innermost, the log is lost on error), as the book shows. A user-defined capability class over an application monad, the "ReaderT/capability pattern" used by Halogen's `MonadAff m =>` components, looks like this. **(sketch)**

```purescript
class Monad m <= LogMessages m where
  logMessage :: String -> m Unit

newtype AppM a = AppM (ReaderT Env Aff a)
derive newtype instance Monad AppM
instance LogMessages AppM where
  logMessage s = AppM (liftEffect (Console.log s))

doWork :: forall m. LogMessages m => MonadAff m => m Unit   -- the "R" of effect-ts, as constraints
```

This is the closest analogue of effect-ts's `R` channel and `Layer`s: constraints list the services; one instance per application monad wires them. Unlike `Layer`, there is no run-time memoised construction graph; the dictionary *is* the service.

## 6. Errors

| Kind | Type | Handled with |
| --- | --- | --- |
| Expected failure, pure | `Maybe a`, `Either e a` | pattern matching, `Monad` |
| Expected failure in a stack | `ExceptT e m a`, `MonadThrow e m` | `throwError`, `catchError` |
| Native exceptions | `Error` inside `Effect`/`Aff` | `try :: Effect a -> Effect (Either Error a)`, `attempt`, `catchError` |
| Coverage failure | `Partial =>` | `unsafePartial` (crashes at run time) |
| Open, typed error sets | `ExceptT (Variant errs)` (`checked-exceptions`), `Run (EXCEPT e + r)` | handlers per label |

Native exceptions in `Effect` are untyped. **(real, book ch. 8)**

```purescript
main :: Effect Unit
main = do
  result <- try $ readTextFile UTF8 "iDoNotExist.md"
  case result of
    Right lines -> log $ "Contents: \n" <> lines
    Left  error -> log $ "Couldn't open file. Error was: " <> message error
```

The Aff documentation tells users not to use its error channel for control flow: "For control-flow exceptions, it's advised to use `ExceptT` instead throwing errors in the `Aff` context. The support for errors mainly exists to notify you when very bad things happen."

`Run` has a typed exception effect, labelled by row like any other. **(real, `src/Run/Except.purs`)**

```purescript
newtype Except e a = Except e
type EXCEPT e r = (except :: Except e | r)

throw :: forall e a r. e -> Run (EXCEPT e + r) a
throw = throwAt _except

throwAt
  :: forall t e a r s
   . IsSymbol s
  => Row.Cons s (Except e) t r
  => Proxy s
  -> e
  -> Run r a
```

Checked exceptions as an open union, in the style of `purescript-checked-exceptions` (library exists; signatures below not checked against its source). **(sketch)**

```purescript
type ExceptV errs = ExceptT (Variant errs)

getUser :: forall r m. Monad m => Id -> ExceptV (notFound :: Id, denied :: Unit | r) m User
-- handling one label removes it from the row, like a Run handler
```

## 7. `ST`: local mutation with a region type

`ST r` allows mutable references and arrays inside a computation, and the rank-2 type of `run` guarantees they cannot escape, so the result is pure. **(real, book ch. 8)**

```purescript
simulate :: forall r. Number -> Number -> Int -> ST r Number
simulate x0 v0 time = do
  ref <- new { x: x0, v: v0 }
  for 0 (time * 1000) \_ ->
    modify
      ( \o ->
          { v: o.v - 9.81 * 0.001
          , x: o.x + o.v * 0.001
          }
      )
      ref
  final <- read ref
  pure final.x

simulate' :: Number -> Number -> Int -> Number
simulate' x0 v0 time = run (simulate x0 v0 time)
```

`ST` is a **region**: the phantom `r` names one region of memory; `run :: (forall r. ST r a) -> a` creates a fresh one. The compiler inlines `ST` like `Effect` (0.15.5 added the same optimisation for uncurried `ST` functions of up to 10 arguments). Escaping is a compile error; see [memory](memory.md) for the real error text and in-place array updates.

## 8. Concurrency

JavaScript gives one thread per realm. `Aff` fibers interleave at asynchronous boundaries; there is no shared-memory parallelism in the core libraries, and no data-race question for pure values. Web Workers or Node worker threads exist only through FFI libraries and copy data by structured clone (not surveyed in detail). On the Erlang backend (`purerl`), concurrency is BEAM processes with their own libraries ([runtime](runtime.md#8-alternative-backends)).

## Options this suggests

- **The `Eff` episode is direct evidence on effect rows.** A row that is a phantom over one runtime representation was removed after four years. An option that keeps rows must give them operational meaning (handlers, per-effect compilation, or capabilities that IAM can be read from), or users will experience them as unification cost only.
- **Separate sync and async types** (`Effect`/`Aff`) are simple to compile but force lifting (`liftEffect`, `MonadAff m =>`) everywhere. An option is one effect type whose async-ness is an effect label.
- **Free-monad algebraic effects as a library** (`Run`) show that row-typed handlers, including multi-shot resumption, need no compiler support. The cost is allocation per operation and opt-in stack safety; an option is native handlers with the same row typing.
- **mtl-style capabilities** give `R`-like requirements as constraints and compile to dictionary passing. An option is to treat Layers as instance resolution, but PureScript has no memoised construction graph or resource scope for services.
- **`bracket` + cancelers + supervision** is a compact, proven design for cancellation on a single-threaded host.

## Sources

- `purescript-effect` README and `src/Effect.purs`, `src/Effect.js`, `src/Effect/Uncurried.purs`. https://github.com/purescript/purescript-effect
- `purescript-eff` v3.1.0 `src/Control/Monad/Eff.purs` (cloned at the tag; repository archived 2020) and the deprecation notice. https://github.com/purescript-deprecated/purescript-eff
- Compiler issue #3080 "Switch from Eff to IO" (2017–2018), read via summary of the issue page. https://github.com/purescript/purescript/issues/3080
- PureScript-Resources, "Why did PureScript go from Eff to Effect?". https://purescript-resources.readthedocs.io/en/latest/eff-to-effect.html
- `purescript-aff` README, `docs/README.md`, `src/Effect/Aff.purs`, `src/Effect/Aff.js`. https://github.com/purescript-contrib/purescript-aff
- `purescript-run` README, `src/Run/Choose.purs`, `src/Run/Except.purs`. https://github.com/natefaubion/purescript-run
- `purescript-st` `Control/Monad/ST/Internal.purs`, `Global.purs`. https://github.com/purescript/purescript-st
- PureScript by Example chapters 8 (Effect, exceptions, ST), 9 (Aff), 10 (FFI, promises), 11 (monad transformers). https://book.purescript.org/
- Compiler `CHANGELOG.md` (0.8.3 `MonadEff` example, 0.12.0 magic-do for `Effect`, 0.15.5 `ST` optimisation). https://github.com/purescript/purescript
- `purescript-checked-exceptions` (named only; not read). https://github.com/natefaubion/purescript-checked-exceptions
