# Haskell (GHC) and Liquid Haskell

> A lazy, purely functional language in which a function's type says everything it may do: a pure function can do nothing but compute its result, and every effect (I/O, state, transactions) shows up in the type. GHC builds a deep type-level language and compile-time code generation on top; Liquid Haskell adds SMT-checked refinement types as a plugin.

Made by the GHC team (Glasgow and Microsoft Research origins; today Well-Typed and community contributors, partly funded by the Haskell Foundation) · Haskell 1.0 report 1990, last standard Haskell 2010; current GHC 9.14.2 (2026-12-01, the first long-term-support series), GHC 10.0.1-rc1 (2026-12-15) · native code for x86-64, AArch64 and more via its own backend or LLVM; JavaScript and WebAssembly backends are technology previews · stable and in production use (compilers, finance, Cardano, web services); Liquid Haskell v0.9.14.1 (2026-05-07) is maintained but has "no coordinated roadmap".

Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not compiled. Extension names (`GADTs`, `LinearTypes`…) are per-module switches; the `GHC2024` **edition** turns a curated set on and is the default from GHC 10.0.

## The pitch in one program

Bank accounts shared between threads, with no locks. `STM a` is the type of a **transaction**: code that may only read and write transactional variables (`TVar`s). Because the type forbids every other effect, the runtime can re-run a transaction freely, and two transactions glued together are still one atomic transaction. (sketch, after the STM paper and the `stm` package API)

```haskell
import Control.Concurrent.STM
import Control.Concurrent.Async (concurrently_)
import Control.Monad (forM_, when)

type Account = TVar Int

withdraw :: Account -> Int -> STM ()          -- STM: only TVar reads/writes allowed
withdraw acc n = do
  bal <- readTVar acc
  when (bal < n) retry                         -- block until acc changes, then re-run
  writeTVar acc (bal - n)

deposit :: Account -> Int -> STM ()
deposit acc n = modifyTVar' acc (+ n)

transfer :: Account -> Account -> Int -> STM ()
transfer from to n = withdraw from n >> deposit to n     -- composes: both or neither

payFromEither :: Account -> Account -> Account -> Int -> STM ()
payFromEither a b shop n =
  (withdraw a n `orElse` withdraw b n) >> deposit shop n -- if a would block, try b

main :: IO ()
main = do
  alice <- newTVarIO 50
  bob   <- newTVarIO 100
  shop  <- newTVarIO 0
  concurrently_                                          -- two green threads
    (forM_ [1 .. 10 :: Int] $ \_ -> atomically (payFromEither alice bob shop 10))
    (atomically (transfer bob alice 30))
  total <- atomically (sum <$> traverse readTVar [alice, bob, shop])
  print total                                            -- always 150
```

What just happened: `retry` blocks a thread until something it read changes, `orElse` chooses between two blocking transactions, and `>>` composes them, all without locks or lost updates. It works because the type `STM ()` guarantees the transaction has no side effects to undo: a `putStrLn` inside `withdraw` is a type error, not a bug found in production. Composable blocking is something locks cannot offer, and most languages cannot type-check "this block does no I/O".

## What makes it different

### Purity: effects are in the type

A function without `IO` (or another effect type) in its result can only compute. Effects are values of type `IO a` that describe actions; only `main` runs them. (sketch)

```haskell
area :: Double -> Double           -- pure: same input, same output, nothing else
area r = pi * r * r

greet :: String -> IO ()           -- an action: may do I/O
greet name = putStrLn ("hello " ++ name)

bad :: Double -> Double
bad r = do putStrLn "computing"; pure (area r)   -- rejected
```

GHC rejects `bad`: `putStrLn "computing" :: IO ()` cannot appear where the result type `Double` leaves no room for an effect. Every effect library in [effects](effects.md) is a refinement of this one rule.

### Algebraic data types and pattern matching

Types are sums of products, declared nominally; functions are defined by equations over their shapes. (real, [type-system §1](type-system.md#1-values-and-data))

```haskell
data Shape = Circle Double | Rect { width :: Double, height :: Double }

area :: Shape -> Double
area (Circle r) = pi * r * r
area (Rect w h) = w * h            -- -Wincomplete-patterns warns on a missing case
```

Coverage checking is precise even for GADTs, but a missing case is a warning (an error with `-Werror`), and `Maybe`/`Either` replace null and exceptions for expected failures.

### Type classes: overloading by type, derived from shape

A **type class** is an interface implemented per type; the compiler passes the chosen implementation as a hidden argument. Instances can be derived from a type's shape, or borrowed from another type with the same run-time representation. (real, User's Guide §6.6.8)

```haskell
newtype Hex a = Hex a
instance (Integral a, Show a) => Show (Hex a) where
  show (Hex a) = "0x" ++ showHex a ""

newtype Unicode = U Int
  deriving Num  via Int
  deriving Show via (Hex Int)       -- euroSign = 0x20ac shows as "0x20ac"

data V4 a = V4 a a a a
  deriving stock (Generic, Generic1)
  deriving (Semigroup, Monoid)    via Generically (V4 a)
```

`deriving … via` checks that the two types are representation-equal (`Coercible`) and reuses the instance at zero cost; JSON, equality and ordering are usually one `deriving` line ([metaprogramming §4](metaprogramming.md#4-derived-structural-code)).

### Lazy by default

Arguments are evaluated only when needed, so infinite structures, knot-tying and user-defined control flow are ordinary code. (sketch)

```haskell
primes = sieve [2 ..] where sieve (p : xs) = p : sieve [x | x <- xs, x `mod` p /= 0]
-- take 5 primes == [2,3,5,7,11]    -- an infinite list, computed only as far as demanded

mean xs = s / fromIntegral n
  where (s, n) = foldl (\(a, l) x -> (a + x, l + 1)) (0, 0 :: Int) xs
-- on 10^7 elements this builds 10^7 unevaluated thunks first: a space leak
```

The surprise for newcomers is the second half: memory use depends on *when* things are evaluated, and the fix (`foldl'`, strict fields `!Double`) is invisible to the type checker ([memory §13](memory.md#13-what-can-still-go-wrong)).

### Types that learn from a match (GADTs, type families, `DataKinds`)

A **GADT** lets each constructor fix its result type, so matching refines types per branch; `DataKinds` promotes values to types; **type families** are functions on types. (sketch, [metaprogramming §1](metaprogramming.md#1-type-level-programming))

```haskell
data Expr :: Type -> Type where
  IntE  :: Int  -> Expr Int
  BoolE :: Bool -> Expr Bool
  If    :: Expr Bool -> Expr a -> Expr a -> Expr a
  Add   :: Expr Int -> Expr Int -> Expr Int

eval :: Expr a -> a                 -- no tags, no casts
eval (IntE n)   = n                 -- here a ~ Int
eval (BoolE b)  = b                 -- here a ~ Bool
eval (If c t e) = if eval c then eval t else eval e
eval (Add x y)  = eval x + eval y

type family Elem c where Elem [e] = e; Elem Text = Char   -- a function on types
```

`Add (BoolE True) (IntE 1)` does not type-check. What is missing is a true dependent function (a result *type* computed from a run-time *value*): GHC 9.10's `forall a ->` makes type arguments visible but erased, and full dependent types are "a subject of ongoing research" ([metaprogramming §1](metaprogramming.md#dependent-haskell-status-as-of-2026-12-20)).

### An interface can be a type with many interpreters

Servant writes an HTTP API as a type built from type-level strings; type families compute the server's handler types and a typed client from it. (real, Servant tutorial)

```haskell
type API = "position" :> Capture "x" Int :> Capture "y" Int :> Get '[JSON] Position
      :<|> "hello" :> QueryParam "name" String :> Get '[JSON] HelloMessage

position :<|> hello = client (Proxy :: Proxy API)
-- position :: Int -> Int -> ClientM Position
-- hello    :: Maybe String -> ClientM HelloMessage
```

A handler with the wrong argument types fails to compile. When a mistake is anticipated, the library prints its own message ("Maybe you have used '->' instead of ':>'"); when it is not, GHC prints the fully expanded handler type, often hundreds of lines ([metaprogramming §2](metaprogramming.md#2-typed-routes-servant)).

### Effect systems are libraries, and they compete

Because effects are types, libraries can track them precisely. Bluefin passes each effect as a value scoped by a type variable, so two states of the same type are just two variables. (real, Bluefin docs)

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
```

Letting a capability escape its handler is rejected: `Couldn't match type ‘e0’ with ‘e’ … because type variable ‘e’ would escape its scope` (real). The cost is choice: mtl, polysemy, fused-effects, effectful, Bluefin and Heftia give *different answers* to the same `catch`-plus-state program ([effects §4](effects.md#the-zoo-same-program-different-answers)).

### Compile-time code: Template Haskell and quasi-quotes

**Template Haskell** runs Haskell at compile time over syntax trees: `[| e |]` quotes code, `$(e)` splices generated code in, and `[name| text |]` hands raw text to a user parser. (real, User's Guide §6.13)

```haskell
-- Printf.hs (must be a different module from its use)
gen :: Quote m => [Format] -> m Exp
gen [D]   = [| \n -> show n |]
gen [S]   = [| \s -> s |]
gen [L s] = stringE s
pr :: Quote m => String -> m Exp
pr s = gen (parse s)

-- Main.hs
main = putStrLn ( $(pr "Hello") )       -- the format string is parsed at compile time
```

```haskell
{-# LANGUAGE TemplateHaskell, ExplicitLevelImports #-}   -- GHC 9.14 (real, §6.13.4)
import splice A (makeFunction)   -- used only inside splices: compiled and run first
import quote C (runtimeValue)    -- used only inside quotes
$(makeFunction "generatedFunction")
```

Lenses, JSON instances, effect boilerplate and embedded SQL are generated this way; the price is the stage restriction (generators live in another module), slower builds and generated code you cannot see without `-ddump-splices` ([metaprogramming §5](metaprogramming.md#5-template-haskell-compile-time-code-generation)).

### Linear arrows (experimental)

`a %1 -> b` promises the argument is consumed exactly once, which makes in-place mutation behind a pure interface safe. Existing data types work unchanged. (real, linear-base docs)

```haskell
alloc  :: (HasCallStack, Movable b) => Int -> a -> (Array a %1 -> b) %1 -> b
set    :: HasCallStack => Int -> a -> Array a %1 -> Array a
get    :: HasCallStack => Int -> Array a %1 -> (Ur a, Array a)
freeze :: Array a %1 -> Ur (Vector a)

dup :: a %1 -> (a, a)
dup x = (x, x)                       -- rejected: x used twice
```

The checker is erased (the GC is unchanged) and still marked **Experimental** in 9.14: "Multiplicity polymorphism is incomplete and experimental… Expect it to be really unreliable" ([type-system §6](type-system.md#6-linear-types)).

## Liquid Haskell: refinement types as a plugin

Liquid Haskell (LH) adds **refinement types**: an ordinary type plus a logical predicate, written in special comments so plain GHC ignores them. A GHC plugin turns the module into constraints and asks an SMT solver (Z3 or cvc5) to prove them. (real, LH blog "LiquidHaskell is a GHC Plugin")

```haskell
{-@ type Pos = {v:Int | 0 < v} @-}
{-@ incr :: Pos -> Pos @-}
incr :: Int -> Int
incr x = x - 1
```

```
**** LIQUID: UNSAFE ************************************************************
    Liquid Type Mismatch
    The inferred type
      VV : {v : GHC.Types.Int | v == x - 1}
    is not a subtype of the required type
      VV : {VV : GHC.Types.Int | 0 < VV}
    in the context
      x : {v : GHC.Types.Int | 0 < v}
```

With **reflection** and **proof by logical evaluation** (PLE: unfolding function definitions automatically), ordinary Haskell functions are proofs; with `--ple` the proof of list-append associativity is its induction skeleton. (real, POPL 2018 Fig. 1)

```haskell
app_assoc :: AppendAssoc          -- {-@ … { xs ++ (ys ++ zs) == (xs ++ ys) ++ zs } @-}
app_assoc [] ys zs     = ()
app_assoc (x:xs) ys zs = app_assoc xs ys zs
```

Laziness forced LH to check termination by default (a diverging binder's refinement is not a fact), and type-class code is its largest gap ([liquid-haskell §4](liquid-haskell.md#4-termination-totality-and-laziness), [§8](liquid-haskell.md#8-limits)).

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| Effects you can see in every signature | Purity; `IO`, `STM`, `ST` and effect libraries are types | Plumbing effects through types; choosing among competing effect libraries |
| Lock-free composable concurrency | STM plus green threads in the runtime | GC pauses with large live heaps; laziness interacting with shared thunks |
| Illegal states unrepresentable | ADTs, GADTs, `DataKinds`, type families, phantom types | A separate type-level language; long errors; slower compiles |
| Boilerplate written by the compiler | `deriving`, `Generic`, `DerivingVia`, Template Haskell | Unspecified `Generic` shape; TH staging and build cost |
| Modular, compositional code | Laziness, higher-order functions, type classes | Space leaks that no type reveals; performance depends on the optimiser |
| Refactoring confidence and search by type | Hindley–Milner inference, parametricity, Hoogle | Learning curve: monads, kinds, extensions |
| SMT-checked invariants without leaving Haskell | Liquid Haskell as a GHC plugin | Termination obligations; weak type-class support; a plugin pinned to GHC versions |

## Where it falls short

- Memory use depends on evaluation order, and space leaks are the characteristic failure ([memory §13](memory.md#13-what-can-still-go-wrong)).
- No dependent functions after fifteen years of incremental work; type-level code duplicates term-level code ([metaprogramming §1](metaprogramming.md#dependent-haskell-status-as-of-2026-12-20)).
- Effect libraries disagree on what `catch` means under state and non-determinism ([effects §4](effects.md#4-higher-order-effects-and-the-semantics-zoo)).
- Records are weak: no anonymous or row types; polymorphic field update is still experimental ([metaprogramming §3](metaprogramming.md#3-records-rows-and-the-mapped-type-question)).
- Features stay experimental for years (`LinearTypes` since 2021), and 132 extensions combine per module ([tooling §5](tooling.md#5-language-governance-and-stability)).
- JavaScript and WebAssembly backends are previews, outside the official distributions ([runtime §3](runtime.md#3-targets)).
- The compiler and its optimisation rules are unverified; laws live in documentation ([verification §7](verification.md#7-formal-semantics)).
- Liquid Haskell lags each GHC release and handles type classes only partially ([liquid-haskell §8](liquid-haskell.md#8-limits)).

## Try reading this

A small log summariser with typed errors, a strict map, record dot syntax and a property test, in the style of current application code. (sketch)

```haskell
{-# LANGUAGE GHC2024, OverloadedStrings, OverloadedRecordDot #-}
module Main (main) where

import Data.Map.Strict qualified as Map
import Data.Text (Text)
import Data.Text qualified as T
import Data.Text.IO qualified as TIO
import System.Exit (exitFailure)
import Test.QuickCheck (quickCheck)

data Level = Info | Warn | Error
  deriving stock (Show, Eq, Ord, Enum, Bounded)

data Entry = Entry { level :: !Level, service :: !Text, message :: !Text }
  deriving stock Show

data ParseError = BadLevel Text | MissingField Int
  deriving stock Show

parseLevel :: Text -> Either ParseError Level
parseLevel = \case
  "INFO"  -> Right Info
  "WARN"  -> Right Warn
  "ERROR" -> Right Error
  other   -> Left (BadLevel other)

parseLine :: Int -> Text -> Either ParseError Entry
parseLine n line = case T.splitOn "|" line of
  [lvl, svc, msg] -> do
    l <- parseLevel (T.strip lvl)
    pure Entry { level = l, service = T.strip svc, message = T.strip msg }
  _ -> Left (MissingField n)

summarise :: [Entry] -> Map.Map (Text, Level) Int
summarise es = Map.fromListWith (+) [((e.service, e.level), 1) | e <- es]

prop_countsAddUp :: [(Bool, Bool)] -> Bool
prop_countsAddUp flags = sum (summarise entries) == length entries
  where entries = [Entry (if w then Warn else Info) (if a then "api" else "db") "" | (w, a) <- flags]

main :: IO ()
main = do
  quickCheck prop_countsAddUp
  input <- TIO.getContents
  case traverse (uncurry parseLine) (zip [1 ..] (T.lines input)) of
    Left err -> do
      TIO.putStrLn ("parse error: " <> T.pack (show err))
      exitFailure
    Right entries ->
      mapM_ print (Map.toList (summarise entries))
```

The texture to notice: imports are qualified (`Map.fromListWith`), errors are values (`Either ParseError`), `traverse` turns a list of `Either`s into an `Either` of a list (stopping at the first failure), `\case` matches directly, `e.service` reads a field, strict fields (`!Text`) avoid thunk build-up, and the test is an ordinary function that QuickCheck feeds random inputs.

## Where to go next

| Page | What it answers |
| --- | --- |
| [syntax](syntax.md) | Every construct of GHC Haskell and of Liquid Haskell's annotations, with code |
| [assessment](assessment.md) | Status, history, what to take and leave, open questions, sources |
| [type-system](type-system.md) | ADTs and ⊥, type classes and coherence, higher kinds and ranks, newtypes and roles, inference, linear types, soundness holes |
| [metaprogramming](metaprogramming.md) | Type families, `DataKinds`, type-level strings, Servant, records, `Generic`/`DerivingVia`, Template Haskell, plugins, rewrite rules, reflection, static pointers |
| [effects](effects.md) | `IO`, transformers and mtl, free monads, the effect-semantics zoo, eight effect libraries, exceptions and masking, STM, `async` |
| [runtime](runtime.md) | Core/STG/Cmm pipeline, laziness cost model, RTS and green threads, JS and wasm backends, FFI, serialization |
| [memory](memory.md) | Heap objects and thunks, generational and non-moving GC, space leaks, linear types and off-heap pools, compact regions |
| [verification](verification.md) | Types as proofs, QuickCheck and Hedgehog, laws, hs-to-rocq, Agda2HS, inspection-testing, formal semantics |
| [tooling](tooling.md) | GHCup, Cabal/Stack/Hackage, HLS, GHCi, Hoogle type search, governance and LTS, compile times |
| [liquid-haskell](liquid-haskell.md) | Refinement types, measures, Horn-constraint pipeline, termination under laziness, reflection and PLE, published costs, limits |
