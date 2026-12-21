# Haskell (GHC): effects, errors, concurrency

Haskell is where most typed effect systems were first tried. A pure function's type says it has no effects, so every effect must appear in a type: first as `IO`, then as **monad transformer** stacks and **mtl** classes, then as free and freer monads, and since 2019 as a crowded field of **effect libraries** that disagree about semantics. Two findings matter most for a new language. First, *higher-order* operations (`catch`, `local`, `bracket`) are where algebraic effects and real programs collide: the libraries give different answers to the same program, and the 2022–2025 winners (effectful, Bluefin) are typed wrappers around `ReaderT IO` that give up multi-shot continuations to get predictable semantics and speed. Second, GHC's runtime gives `IO` asynchronous exceptions, masking, STM and green threads, and GHC 9.6 added delimited-continuation primops that no safe library has yet built a production effect system on. Compare throughout with effect-ts ([typescript-effect/effects](../typescript-effect/effects.md)), whose `Effect<A, E, R>` and Layers descend from the same `ReaderT`-over-`IO` idea. Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not compiled.

---

## 1. `IO` and purity

A value of type `IO a` is a *description* of an action producing an `a`; only `main` (and `unsafePerformIO`) runs one. GHC implements it as a state-passing function over a token the optimiser erases; the primop types in §6.8 below have exactly this shape. (sketch of the definition in `GHC.Types`, not re-read from source)

```haskell
newtype IO a = IO (State# RealWorld -> (# State# RealWorld, a #))
```

Everything the effect libraries below do is either a different encoding of "what this computation may do" layered over `IO`, or a pure data structure later interpreted into `IO`.

## 2. Monad transformers and mtl

### Transformers

A **monad transformer** adds one effect to an underlying monad: `StateT s m`, `ReaderT r m`, `ExceptT e m`, `WriterT w m`. A stack is their composition, and order changes meaning. (sketch)

```haskell
type App = ReaderT Config (StateT Counter (ExceptT AppError IO))

step :: App ()
step = do
  cfg <- ask                       -- ReaderT
  modify (+ 1)                     -- lift . modify, via mtl classes below
  when (tooMany cfg) (throwError TooMany)
```

### mtl: effects as classes

**mtl** abstracts over the stack with one class per effect (`MonadReader r m`, `MonadState s m`, `MonadError e m`), so functions state their requirements as constraints and stay polymorphic in the concrete stack. This is the "tagless final" style. (real, from the Bluefin docs' introduction)

```haskell
exampleMTL :: (MonadState Int m, MonadError String m) => String -> m String
exampleMTL name = do
  maximum <- get
  let l = length name
  if l > maximum then throwError "Name was too long"
  else do put l; pure ("Your name was length " ++ show l)

exampleMTLStateHandled :: (MonadError String m) => String -> m String
exampleMTLStateHandled name = flip evalStateT 1000 (exampleMTL name)   -- state handled away
```

### The n² instances problem

Each class needs an instance for each transformer that is not its own (`MonadState s (ReaderT r m)`, `MonadState s (ExceptT e m)`, …), so *n* classes over *n* transformers need on the order of *n²* instances, and a user-defined effect class must provide instances for every existing transformer (or none work through it). The polysemy README opens with this: "It's like `mtl` but composes better, requires less boilerplate, and avoids the O(n^2) instances problem."

mtl's other limits: functional dependencies (`MonadState s m | m -> s`) allow only one state of each type per stack; performance depends on GHC specialising every polymorphic function to the concrete stack (Alexis King's "Effects for Less" talk is the reference); and `StateT` loses state on exceptions (§5).

## 3. Free and freer monads

A **free monad** turns a functor of operations into a monad whose values are *syntax trees* of operations; a separate **interpreter** walks the tree. A **freer monad** (Kiselyov and Ishii, 2015) removes the `Functor` requirement and adds an open union of effects, the basis of `freer-simple` and, with higher-order extensions, `polysemy`. (sketch)

```haskell
data Teletype a where            -- the effect is data, not a class
  ReadTTY  :: Teletype String
  WriteTTY :: String -> Teletype ()

-- Eff '[Teletype, IO] () is a tree of requests; runTeletypeIO interprets each node
```

The appeal: an effect is a value, many interpreters (real, test, logging) can handle it, and handlers compose by peeling one effect at a time off a type-level list. The cost: every bind allocates a tree node or continuation, and higher-order operations (§4) do not fit the plain encoding.

## 4. Higher-order effects and the semantics zoo

### First-order vs higher-order operations

An operation is **first-order** (algebraic) if its arguments are values: `get`, `put`, `throw`, `readFile`. It is **higher-order** (scoped) if it takes a *computation* as an argument: `catch m h`, `local f m`, `bracket acquire release use`, `listen m`, a `Profile label m` timing wrapper. Algebraic effect theory handles the first kind by capturing the continuation at the operation; a higher-order operation has a computation *inside* it whose own effects must be handled somewhere, and theories disagree on where.

effectful's docs show the practical symptom: the naive handler for a higher-order effect does not type-check, because the inner action lives in the *caller's* effect context. **(real, `Effectful.Dispatch.Dynamic`)**

```haskell
data Profiling :: Effect where
  Profile :: String -> m a -> Profiling m a

runProfiling :: IOE :> es => Eff (Profiling : es) a -> Eff es a
runProfiling = interpret $ \_ -> \case
  Profile label action -> do
    t1 <- liftIO getMonotonicTime
    r <- action                              -- ... Couldn't match type ‘localEs’ with ‘es’
    ...
-- fix: run the action through the handler's local environment
runProfiling = interpret $ \env -> \case
  Profile label action -> localSeqUnliftIO env $ \unlift -> do
    t1 <- getMonotonicTime
    r <- unlift action
    t2 <- getMonotonicTime
    putStrLn $ "Action '" ++ label ++ "' took " ++ show (t2 - t1) ++ " seconds."
    pure r
```

### The zoo: same program, different answers

Alexis King's "effect semantics zoo" (in the `eff` repository) runs small programs against each library. The first: **(real, `notes/semantics-zoo.md`)**

```haskell
action :: (State Bool :< es, Error () :< es) => Eff es Bool
action = do
  (put True *> throw ()) `catch` \() -> pure ()
  get

main = do
  print $ run (evalState False $ runError @() action)   -- Error handler inner
  print $ run (runError @() $ evalState False action)   -- State handler inner
```

| Library | `Error` inner | `State` inner |
| --- | --- | --- |
| mtl, fused-effects, polysemy | `Right True` | `Right False` (the `put` inside `catch` is rolled back) |
| eff (delimited continuations) | `Right True` | `Right True` |

With `NonDet` (`<|>`) the disagreement widens: for `(pure True <|> throw ()) \`catch\` \() -> pure False` with `NonDet` innermost, fused-effects and polysemy give `Right [False]` (the first branch vanishes) while eff gives `Right [True, False]`. The note concludes that "without any well-defined laws or underlying semantics, there is no definitive answer", and argues for the continuation-based semantics in which handler order cannot change what `catch` means. With `Writer`'s `listen` plus `NonDet` there are three different answers across four libraries.

This is the core risk for any language that offers user-defined handlers with scoped operations: **handler order silently changes program meaning** unless the semantics is fixed by design. Heftia (§6.7) and the Hefty Algebras paper (POPL 2023) are the current attempt to give higher-order effects a compositional, algebraic semantics.

## 5. Unlifting: running `m` inside `IO` callbacks

`bracket`, `catch`, `forkIO`, `withFile` take `IO` callbacks. To pass them an action in some other monad `m`, you need to turn `m a` back into `IO a`: **unlifting**. `MonadUnliftIO` captures exactly the monads where that is lawful. **(real, `Control.Monad.IO.Unlift` docs)**

```haskell
class MonadIO m => MonadUnliftIO m where
  withRunInIO :: ((forall a. m a -> IO a) -> IO b) -> m b
-- "the intuition is that a monad must have no monadic state, but may have monadic context.
--  This essentially limits MonadUnliftIO to ReaderT and IdentityT transformers on top of IO."

-- invalid: discards state changes made inside the callback
withRunInIO inner = StateT $ \s -> withRunInIO $ \run -> inner (run . flip evalStateT s)
```

This is the formal reason for the **ReaderT-over-IO pattern**: keep all mutable state in `IORef`s inside a read-only environment, so every operation can be unlifted and exceptions never discard updates. (sketch)

```haskell
data Env = Env { envLog :: Text -> IO (), envDb :: Pool Connection, envCounter :: IORef Int }
newtype App a = App (ReaderT Env IO a)
  deriving (Functor, Applicative, Monad, MonadIO, MonadReader Env, MonadUnliftIO)
```

The correspondence with effect-ts is close: `Env` plays the role of `Context<R>`, a record of services; constructing `Env` at start-up (opening the pool, reading config) plays the role of building Layers; `MonadReader Env` is `yield* Service`. What `ReaderT Env IO` does *not* give is effect-ts's per-function `R` channel: every function sees the whole `Env`. The effect libraries below exist largely to add that per-function tracking back without losing unlifting.

## 6. The same program in each library

The program: a **Teletype** effect with `readTTY` / `writeTTY`, an `echo` loop, an interpreter to real stdio, and a pure interpreter over a list of inputs. Several libraries ship exactly this example, which keeps the comparison honest.

### 6.1 mtl (sketch)

```haskell
class Monad m => MonadTeletype m where
  readTTY  :: m String
  writeTTY :: String -> m ()

echo :: MonadTeletype m => m ()
echo = do i <- readTTY; if null i then pure () else writeTTY i >> echo

newtype TeletypeIO a = TeletypeIO (IO a) deriving (Functor, Applicative, Monad)
instance MonadTeletype TeletypeIO where
  readTTY = TeletypeIO getLine; writeTTY = TeletypeIO . putStrLn

newtype TeletypePure a = TeletypePure (State ([String], [String]) a) deriving (...)
instance MonadTeletype TeletypePure where ...       -- plus instances through every transformer
```

Interpretation is instance selection by type, so "the handler" is a newtype. No higher-order problem for `readTTY`, but `bracket` over `MonadTeletype m` needs `MonadUnliftIO m` or `MonadMask m`.

### 6.2 polysemy (real, README)

Freer monad with higher-order support (`interpretH`, "Tactics"), Template Haskell for boilerplate, and a GHC plugin for inference.

```haskell
data Teletype m a where
  ReadTTY  :: Teletype m String
  WriteTTY :: String -> Teletype m ()
makeSem ''Teletype

teletypeToIO :: Member (Embed IO) r => Sem (Teletype ': r) a -> Sem r a
teletypeToIO = interpret \case
  ReadTTY      -> embed getLine
  WriteTTY msg -> embed $ putStrLn msg

runTeletypePure :: [String] -> Sem (Teletype ': r) a -> Sem r ([String], a)
runTeletypePure i = runOutputMonoid pure . runInputList i . reinterpret2 \case
  ReadTTY -> maybe "" id <$> input
  WriteTTY msg -> output msg

echo :: Member Teletype r => Sem r ()
echo = do i <- readTTY; case i of "" -> pure (); _ -> writeTTY i >> echo
```

Polysemy's README shows its custom error when the wrong combinator is used for a scoped effect: **(real)**

```
• 'Resource' is higher-order, but 'interpret' can help only
  with first-order effects.
  Fix:
    use 'interpretH' instead.
```

### 6.3 fused-effects (real, `examples/Teletype.hs`)

Effects as signature functors interpreted by **carrier** types through an `Algebra` class; GHC fuses the handler into the code when it specialises, which is the source of both the speed and the boilerplate.

```haskell
data Teletype (m :: Type -> Type) k where
  Read  ::           Teletype m String
  Write :: String -> Teletype m ()

read :: Has Teletype sig m => m String
read = send Read

newtype TeletypeIOC m a = TeletypeIOC { runTeletypeIO :: m a }
  deriving (Applicative, Functor, Monad, MonadIO)

instance (MonadIO m, Algebra sig m) => Algebra (Teletype :+: sig) (TeletypeIOC m) where
  alg hdl sig ctx = case sig of
    L Read      -> (<$ ctx) <$> liftIO getLine
    L (Write s) -> ctx <$ liftIO (putStrLn s)
    R other     -> TeletypeIOC (alg (runTeletypeIO . hdl) other ctx)
```

### 6.4 cleff (real, README)

`ReaderT`-over-`IO` with a polysemy-like interface; `State` and `Writer` are `IORef`s and `Error` is real exceptions, "so it is able to interact well with `IO` and provide semantics that are predictable in the presence of concurrency and exceptions."

```haskell
data Teletype :: Effect where
  ReadTTY :: Teletype m String
  WriteTTY :: String -> Teletype m ()
makeEffect ''Teletype

runTeletypeIO :: IOE :> es => Eff (Teletype : es) a -> Eff es a
runTeletypeIO = interpretIO \case
  ReadTTY    -> getLine
  WriteTTY s -> putStrLn s

echo :: Teletype :> es => Eff es ()
echo = do x <- readTTY; if null x then pure () else writeTTY x >> echo
main = runIOE $ runTeletypeIO echo
```

### 6.5 effectful (real, `Effectful.Dispatch.Dynamic`, with its `FileSystem` example)

A widely used newer library (on Stackage LTS per its README; no adoption survey was read). The README describes `Eff` as "essentially a `ReaderT` over `IO` on steroids": an environment array of effect handlers indexed by a type-level list `es`, with constraints `e :> es`. It supports *static* dispatch (the operation's implementation is fixed, fastest) and *dynamic* dispatch (interpreted by a handler).

```haskell
data FileSystem :: Effect where
  ReadFile  :: FilePath -> FileSystem m String
  WriteFile :: FilePath -> String -> FileSystem m ()
type instance DispatchOf FileSystem = Dynamic

readFile :: (HasCallStack, FileSystem :> es) => FilePath -> Eff es String
readFile path = send (ReadFile path)

runFileSystemIO :: (IOE :> es, Error FsError :> es) => Eff (FileSystem : es) a -> Eff es a
runFileSystemIO = interpret $ \_ -> \case
  ReadFile path           -> adapt $ IO.readFile path
  WriteFile path contents -> adapt $ IO.writeFile path contents
  where adapt m = liftIO m `catchIO` \e -> throwError . FsError $ show e

runFileSystemPure :: Error FsError :> es => M.Map FilePath String -> Eff (FileSystem : es) a -> Eff es a
runFileSystemPure fs0 = reinterpret (evalState fs0) $ \_ -> \case
  ReadFile path -> gets (M.lookup path) >>= \case
    Just contents -> pure contents
    Nothing       -> throwError . FsError $ "File not found: " ++ show path
  WriteFile path contents -> modify $ M.insert path contents

-- >>> runPureEff . runErrorNoCallStack @FsError . runFileSystemPure M.empty $ action
-- Left (FsError "File not found: \"effectful-core.cabal\"")
```

What it gives up, in its own words: "The `Eff` monad doesn't support effect handlers that require the ability to suspend or capture the rest of the computation and resume it later (potentially multiple times)", so no `NonDet` handler and no `Coroutine` effect; it points to `conduit` for streaming. mtl classes are bridged by an orphan instance `instance RNG :> es => MonadRNG (Eff es)`.

### 6.6 Bluefin (real, `Bluefin` module docs)

Bluefin is effectful's design with **value-level capabilities**: a handler passes the body a capability *value* (like an `IORef` or a file handle), and a phantom type variable, as in `ST`, stops it escaping. Two states of the same type are just two variables. (The 2026 API names are `Modify`, `evalModify`, `Throw`; older docs say `State`/`evalState`.)

```haskell
example3 :: Int -> Either String Int
example3 n = runPureEff $
  try $ \ex -> do
    evalModify 0 $ \total -> do
      for_ [1..n] $ \i -> do
         soFar <- get total
         when (soFar > 20) $ throw ex ("Became too big: " ++ show soFar)
         put total (soFar + i)
      get total

incrementReadLine ::
  (e1 <: es, e2 <: es, e3 <: es) =>
  Modify Int e1 -> Throw String e2 -> IOE e3 -> Eff es ()

newtype Eff (es :: Effects) a = UnsafeMkEff (IO a)          -- the implementation
newtype Modify s (st :: Effects) = UnsafeMkState (IORef s)
```

Escaping a capability is a type error, the ST trick: **(real)**

```
• Couldn't match type ‘e0’ with ‘e’
  Expected: (Integer, Modify Integer e0)
    Actual: (Integer, Modify Integer e)
    because type variable ‘e’ would escape its scope
```

The Bluefin docs classify libraries as **synthetic** (mtl, fused-effects, polysemy: effects built from data and interpreted; multi-shot works; performance "depends critically on GHC optimization"; resource safety hard) versus **analytic** (effectful, Bluefin: a typed wrapper around `IO`; predictable performance and `bracket`; no multi-shot continuations).

### 6.7 Heftia: higher-order *algebraic* effects

Heftia (0.7, status note 2025-08-02) implements **hefty algebras** (Bach Poulsen and van der Rest, POPL 2023): higher-order operations are *elaborated* into first-order ones by a separate handler, after which ordinary algebraic handlers with continuations apply. It claims to be "the only library that fully supports higher-order algebraic effects with complete type safety", supports coroutines, non-determinism and `MonadUnliftIO` together, and uses continuation-based semantics "almost equivalent to those of freer-simple and … similar to Alexis King's eff". Its own caveats: performance "roughly on par with effectful" per its benchmark page (vendor claim), a recommended `-fconstraint-solver-iterations=16` because GHC's default of 4 fails ("solveWanteds: too many iterations"), and a new multi-prompt implementation still in research. **(real, README example, abridged)**

```haskell
produce :: (Output Int :> es, Timer :> es, FOEs es) => Eff es ()
produce = void . runThrow @() $
    for_ [1 ..] \(i :: Int) -> do
        when (i == 5) $ throw ()
        output i
        sleep 0.5

main = runUnliftIO . runTimerIO $ do
    let produceWithBracket = bracket_ (liftIO $ putStrLn "Start") (liftIO $ putStrLn "End") (onlyFOEs produce)
    runMachineryIO_ $
        Unit @() @Int do produceWithBracket; produceWithBracket
            >>> Unit @Int @Int plus100
            >>> Unit @Int @() consume
```

### 6.8 eff and GHC's delimited-continuation primops

`eff` (Alexis King, Hasura) implements effects with **delimited continuations** in the RTS: `prompt` marks a point on the stack; `control0` captures the stack slice up to it as a function. GHC proposal #313 added the primops, shipped in GHC 9.6. **(real, proposal #313)**

```haskell
newPromptTag# :: forall (a :: Type). State# RealWorld -> (State# RealWorld, PromptTag a)
prompt#   :: PromptTag# a -> (State# RealWorld -> (# State# RealWorld, a #))
          -> State# RealWorld -> (# State# RealWorld, a #)
control0# :: PromptTag# a
          -> (((State# RealWorld -> (# State# RealWorld, b #))
               -> State# RealWorld -> (# State# RealWorld, a #))
              -> State# RealWorld -> (# State# RealWorld, a #))
          -> State# RealWorld -> (# State# RealWorld, b #)
-- in IO terms: prompt :: PromptTag a -> IO a -> IO a
--              control0 :: PromptTag a -> ((IO b -> IO a) -> IO a) -> IO b
```

Implementation: "`control0#` copies the stack above the `prompt#` frame into the heap", and resuming pushes the frames back, so a continuation can be resumed more than once (each resume copies). The proposal forbids capturing through `unsafePerformIO`, `unsafeInterleaveIO` or an STM transaction (an exception is raised), and the 9.6 notes state that "no safe API to access this functionality is provided anywhere in base". `eff`'s README still says it is "currently under construction"; effectful's README says its development "has stalled due to a few subtle issues related to its use of delimited continuations underneath". As of December 2026 the primops are the substrate for experiments (Heftia's multi-prompt research, `eff`), not for a mainstream library.

### 6.9 Comparison

| Library | Encoding | Higher-order ops | Multi-shot | Unlifting / `bracket` | Semantics on the zoo | Status (Dec 2026) |
| --- | --- | --- | --- | --- | --- | --- |
| mtl | classes over transformers | via `MonadMask`/`MonadUnliftIO` per stack | via `ListT`/`LogicT` | Only for `ReaderT` stacks | transactional (state rolls back) | standard, everywhere |
| polysemy | freer + higher-order "tactics" | yes (`interpretH`) | yes | `Final`/`Resource` effects | mtl-like | maintained, slower |
| fused-effects | carriers + `Algebra` | yes | yes | carriers | mtl-like | maintained |
| cleff | `ReaderT IO` + effects | yes | no | yes | IO semantics | quieter |
| effectful | `ReaderT IO` + effect array | yes (`localSeqUnlift`) | **no** | yes | IO semantics, no state loss | active, on Stackage LTS |
| Bluefin | `IO` + value capabilities | yes | **no** | yes | IO semantics | active |
| Heftia | hefty algebras + freer | yes, algebraic | yes | yes (as an effect) | continuation-based | active, small ecosystem |
| eff | RTS delimited continuations | yes | yes | partial | continuation-based | stalled |

The status column is taken from each README's own statements (eff "under construction", Heftia's 2025 status note, Bluefin's and effectful's current docs); release dates of polysemy, fused-effects and cleff were not checked, so "maintained" and "quieter" there are unverified.

## 7. Exceptions

### Three kinds

Haskell has **imprecise exceptions** from pure code (`error`, `div 1 0`, pattern-match failure: any expression may be bottom), **synchronous exceptions** thrown in `IO` (`throwIO`), and **asynchronous exceptions** thrown *into* a thread by another (`throwTo`, `killThread`, timeouts, `StackOverflow`, `HeapOverflow`). All are values of types in the open `SomeException` hierarchy; none appear in function types. Typed errors live in `Either`/`ExceptT` or in effect-library `Error e` effects, separately.

### `mask` and `bracket`

Asynchronous exceptions can arrive between any two steps, so resource acquisition must be **masked**: asynchronous exceptions are deferred until the mask lifts or the thread blocks in an *interruptible* operation. **(real, `Control.Exception` docs)**

```haskell
mask :: ((forall a. IO a -> IO a) -> IO b) -> IO b

mask $ \restore -> do
    x <- acquire
    restore (do_something_with x) `onException` release
    release
```

`bracket acquire release use` packages this. Two traps documented in the same module: `restore` returns to the *enclosing* masking state, not necessarily unmasked; and a masked thread can still receive an exception while blocked (`takeMVar` is interruptible), which is why `uninterruptibleMask` exists. Since 9.10–9.12 exceptions carry backtraces and rethrows add `WhileHandling` context (CLC proposals #164, #202, #231, #261, #285).

### effect-ts comparison

| Concern | GHC Haskell | effect-ts |
| --- | --- | --- |
| Typed failures | `Either`/`ExceptT`/`Error e` effect; separate from exceptions | `E` channel |
| Defects | any exception, untyped (`SomeException`) | `Die` in `Cause` |
| Interruption | asynchronous exceptions via `throwTo`; `mask` regions | fiber interruption; uninterruptible regions |
| Resource scopes | `bracket`, `ResourceT`, effect-library `Resource` | `Scope`, `acquireRelease` |
| Structured concurrency | `async`'s `withAsync`/`concurrently` (library) | `forkChild` default |

## 8. Concurrency

### Green threads and `MVar`

`forkIO` creates a **green thread** (scheduled by the RTS on a pool of OS threads called capabilities, see [runtime](runtime.md#the-rts-green-threads-capabilities-and-the-io-manager)); threads cost a small heap-allocated stack, so programs run hundreds of thousands. `MVar a` is a one-slot box that blocks on empty `take` and full `put`, the basic synchronisation primitive.

### STM: composable blocking transactions

**Software transactional memory** (Harris, Marlow, Peyton Jones, Herlihy, PPoPP 2005) runs a block of `TVar` reads and writes atomically, with `retry` to block until a read variable changes and `orElse` to choose. Transactions compose: two atomic operations combined are still atomic, which locks cannot offer. Effects other than `TVar` access are excluded by the type `STM a`. (sketch after the paper)

```haskell
withdraw :: TVar Int -> Int -> STM ()
withdraw acc n = do
  bal <- readTVar acc
  when (bal < n) retry                -- block until acc changes, then rerun
  writeTVar acc (bal - n)

transfer :: TVar Int -> TVar Int -> Int -> IO ()
transfer from to n = atomically $ do
  withdraw from n                      -- composes: both or neither
  deposit to n

withdrawEither :: TVar Int -> TVar Int -> Int -> STM ()
withdrawEither a b n = withdraw a n `orElse` withdraw b n
```

The `stm` package's API is exactly `atomically`, `retry`, `orElse`, `check`, `throwSTM`, `catchSTM` (with `Alternative STM` = first non-retrying branch); runtime invariant checking (`always`) was removed (#14324). effect-ts's `TxRef` + `Effect.tx` is the same design.

### `async`: structured concurrency as a library

`withAsync` scopes a thread to a callback, cancels it on exit, and rethrows its exception on `wait`. **(real, `Control.Concurrent.Async` docs)**

```haskell
withAsync (getURL url1) $ \a1 -> do
  withAsync (getURL url2) $ \a2 -> do
    page1 <- wait a1
    page2 <- wait a2

(page1, page2) <- concurrently (getURL url1) (getURL url2)
r <- race (threadDelay 1000000) (getURL url1)        -- loser cancelled
```

The docs name the two properties ("No exception is swallowed", "No thread is leaked") and warn that the low-level `async` without `withAsync` violates the second. Structured concurrency is a discipline here, not a language guarantee: `forkIO` remains available and unscoped.

## 9. Laziness and resources

Lazy evaluation interacts badly with resource scopes: a thunk that reads from a handle can outlive `withFile`. `hGetContents` returns the file lazily, so this program closes the file before anything is read. (sketch)

```haskell
main = do
  s <- withFile "data.txt" ReadMode hGetContents   -- returns an unevaluated string
  putStrLn s                                        -- handle already closed: "delayed read on closed handle"
```

The fixes are strict reads (`Data.Text.IO.hGetContents`, `evaluate (force s)`) or streaming libraries (`conduit`, `streaming`, `streamly`) that tie consumption to the scope. The wasm backend has the same shape with `Promise`s: an async JS FFI call returns a thunk, and the guide warns "you need to take some care to force the result thunk before closing the underlying resource". Space leaks from laziness are on [memory](memory.md#13-what-can-still-go-wrong).

## 10. `ST` and rank-2 scoping

`ST s` is local mutable state whose effects cannot be observed outside `runST`. The rank-2 type `runST :: (forall s. ST s a) -> a` makes the region variable `s` impossible to mention outside, so an `STRef s` cannot escape: the origin of **scoped-region typing**, reused by Bluefin's capabilities above and by linear-base. (real, from the Bluefin docs)

```haskell
exampleST :: Int
exampleST = runST $ do
  ref <- newSTRef 0
  for_ [1..10] $ \i -> modifySTRef ref (+ i)
  readSTRef ref            -- 55; the result type mentions no s, no IO
```

## What to take (options)

- **Value-level capabilities with a scoping type variable** (Bluefin, `ST`): handlers pass capabilities as arguments, two effects of one type are two variables, escape is a type error. Cost: one more argument per effect; rank-2 types.
- **Analytic effects (typed wrapper over a direct-style runtime)** as the default for application code: predictable cost and `bracket` semantics. Cost: no multi-shot continuations.
- **A fixed, documented semantics for scoped operations before shipping handlers.** The zoo shows that leaving it to handler order produces three answers for `listen` + `NonDet`. Hefty algebras (elaborate higher-order operations first) are one principled option; effectful's "everything is `IO`" is another.
- **STM with `retry`/`orElse`** as composable blocking state, typed so that only transactional effects run inside.
- **Masking as part of the runtime model**: acquisition uninterruptible by default, interruptible blocking points named.
- **Delimited control in the runtime** (`prompt#`/`control0#` copying stack slices), so multi-shot handlers are possible even if the default library does not use them. GHC's experience: the primitive is easy; a safe library API over an exception- and STM-laden runtime is the hard part.

## What to leave (options)

- **Transformer stacks as the effect system**: n² instances, order-dependent semantics, state lost on exceptions, performance dependent on specialisation.
- **Untyped exceptions next to typed errors** as two unrelated systems.
- **Lazy I/O** and laziness crossing resource scopes.
- **Structured concurrency as an optional library** when unscoped `forkIO` stays the primitive.

## Questions it raises

- Are higher-order operations primitive in the effect calculus, or always elaborated into first-order ones (Heftia), or impossible except through `IO` (effectful)?
- Does a language with multi-shot handlers need effect-ts's restriction that resources live in `Scope`, or a type-level rule that a captured continuation holding a resource cannot be resumed twice?
- effect-ts tracks requirements per function (`R`); `ReaderT Env` does not. Is the per-function row worth its inference cost? effectful and Bluefin say yes and use type-level lists or value capabilities to get it.

## Sources

All read 2026-12-20.

- GHC 9.14.2 User's Guide: `exts/stm`, `exts/concurrent`, `using-concurrent` (capabilities, `-N`, eager blackholing), `wasm` §15.6 (async JSFFI thunks), release notes 9.6.1 (delimited continuation primops), 9.10.1, 9.12.1 (exception backtraces).
- GHC proposal #313 "Delimited continuation primops", https://github.com/ghc-proposals/ghc-proposals/blob/master/proposals/0313-delimited-continuation-primops.rst (specification, restrictions, runtime implementation, copying discussion).
- Alexis King, "The effect semantics zoo", https://github.com/lexi-lambda/eff/blob/master/notes/semantics-zoo.md (all three tests and discussion, read in full).
- `eff` README, https://github.com/hasura/eff (status, example).
- effectful README (https://github.com/haskell-effectful/effectful) and `Effectful.Dispatch.Dynamic` Hackage docs (introduction, first/higher-order effects, mtl integration, read in full).
- Bluefin README and `Bluefin` module docs on Hackage (full introduction including the effect-system comparison and implementation section).
- polysemy README; fused-effects README and `examples/Teletype.hs`; cleff README; heftia README (v0.7, status 2025-08-02).
- `unliftio-core` `Control.Monad.IO.Unlift` docs (class, laws, invalid `StateT` instance); `async-2.2.6` `Control.Concurrent.Async` docs (introduction); `stm-2.5.3.1` `Control.Monad.STM` docs; `base-4.22` `Control.Exception` docs (asynchronous exceptions, `mask`).
- [typescript-effect/effects](../typescript-effect/effects.md) for the comparison rows.
- Not read: "Effects for Less" and "Unresolved challenges of scoped effects" talks (cited via the effectful and Bluefin docs only); the Hefty Algebras paper (cited via Heftia's README); "Composable Memory Transactions" (STM code above is a sketch after it, not copied).
