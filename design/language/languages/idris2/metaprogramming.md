# Idris 2: metaprogramming

Idris 2's headline metaprogramming feature is that there is mostly no need for one: types are values, so a "type-level program" is an ordinary total function returning `Type`, checked and evaluated by the same compiler. `printf`, schema-typed records, typed state machines and session types are all written this way. Where you need to generate declarations or inspect definitions, **elaborator reflection** runs Idris programs in an `Elab` monad at compile time, with quotation of terms (`` `(…) ``), declarations (`` `[…] ``) and names (`` `{…} ``), `%runElab`, `%macro`, and compile-time file reading. There is no user syntax extension (Idris 1's `syntax` rules are gone), no runtime reflection of compiled code, and no `Typeable`; but a type argument kept at quantity ω can be pattern-matched at run time. Back to [overview](overview.md). Quantities and equality are on [type-system](type-system.md).

Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not compiled. Several TypeScript-style examples below are sketches: Idris has no direct equivalent and we show the idiomatic encoding.

---

## 1. Type-level computation is ordinary functions

### `printf`: a type computed from data

The ECOOP paper's first example. `PrintfType` is a plain recursive function on a data type; `printf`'s result type is that function applied to the first argument.

```idris
data Format : Type where                      -- (real, Brady 2021 §2.3.1, Listing 1)
  Num : Format -> Format
  Str : Format -> Format
  Lit : String -> Format -> Format
  End : Format

PrintfType : Format -> Type
PrintfType (Num f) = (i : Int) -> PrintfType f
PrintfType (Str f) = (str : String) -> PrintfType f
PrintfType (Lit str f) = PrintfType f
PrintfType End = String

printfFmt : (fmt : Format) -> (acc : String) -> PrintfType fmt
printfFmt (Num f) acc = \i => printfFmt f (acc ++ show i)
printfFmt (Str f) acc = \str => printfFmt f (acc ++ str)
printfFmt (Lit str f) acc = printfFmt f (acc ++ str)
printfFmt End acc = acc

printf : (fmt : Format) -> PrintfType fmt
printf fmt = printfFmt fmt ""
```

```
Main> :t printf (Num (Lit " " (Str End)))
printf (Num (Lit " " (Str End))) : Int -> String -> String
```

Type synonyms need no special feature either: `Point : Type; Point = (Int, Int)`.

### Constraint lists computed from a list

`Control.App`'s `Has` turns a list of interfaces into a tuple of constraints. It is declared at quantity 0, so it exists only for the type checker.

```idris
0 Has : List (a -> Type) -> a -> Type         -- (real, docs "Introducing App")
Has [] es = ()
Has (e :: es') es = (e es, Has es' es)

helloCount : Has [Console, State Counter Int] es => App es ()
```

### State machines whose next state is computed from a result

`Next` computes a socket's next type from the action and whether it succeeded; `Res` pairs a runtime value with a linear resource whose type depends on it. The caller must branch on the result before the protocol can continue.

```idris
Next : (action : Action st) -> (success : Bool) -> Type   -- (real, libs/network/Control/Linear/Network.idr)
Next Bind    True  = Socket Bound
Next Listen  True  = Socket Listening
Next Accept  True  = LPair (Socket Listening) (Socket Open)
Next Connect True  = Socket Open
Next Send    True  = Socket Open
Next Receive True  = Socket Open
Next Close   True  = Socket Closed
Next _       False = Socket Closed

bind : LinearIO io =>
       (1 sock : Socket Ready) -> (addr : Maybe SocketAddress) -> (port : Port) ->
       L1 io (Res (Maybe SocketError) (\res => Next Bind (isNothing res)))
```

The paper's session-type library computes both endpoint types from one global protocol, itself written with `do`:

```idris
Utils : Protocol ()                           -- (real, Brady 2021 Listing 5)
Utils = do cmd <- Request Command
           case cmd of
                Add => do Request (Int, Int)
                          Respond Int
                          Done
                Reverse => do Request String
                              Respond String
                              Done

fork : ((1 chan : Server p) -> L ()) -> L {use=1} (Client p)
```

### Matching on types

Type-level functions may pattern-match on `Type` itself (a **type case**). The docs' runtime example is in [§4](#4-runtime-reflection); at the type level it gives TypeScript's conditional types. Type case on "large" parameters has an open proof-of-false issue (#1326), so this corner is not sound today.

```idris
Unwrap : Type -> Type                         -- (sketch) ~ T extends Array<infer U> ? U : T
Unwrap (List a) = a
Unwrap t = t
```

### A well-typed interpreter: an embedded language's type system as an index

The tutorial's larger example indexes expressions by their context and type, so only well-typed object programs can be built, and the interpreter's result type is computed by `interpTy`. This is the standard dependently typed way to embed a typed DSL (an IAM policy language or a query language would follow the same shape).

```idris
data Ty = TyInt | TyBool | TyFun Ty Ty        -- (real, tutorial "The Well-Typed Interpreter")

interpTy : Ty -> Type
interpTy TyInt       = Integer
interpTy TyBool      = Bool
interpTy (TyFun a t) = interpTy a -> interpTy t

data Expr : Vect n Ty -> Ty -> Type where
    Var : HasType i ctxt t -> Expr ctxt t
    Val : (x : Integer) -> Expr ctxt TyInt
    Lam : Expr (a :: ctxt) t -> Expr ctxt (TyFun a t)
    App : Expr ctxt (TyFun a t) -> Expr ctxt a -> Expr ctxt t
    Op  : (interpTy a -> interpTy b -> interpTy c) -> Expr ctxt a -> Expr ctxt b -> Expr ctxt c
    If  : Expr ctxt TyBool -> Lazy (Expr ctxt a) -> Lazy (Expr ctxt a) -> Expr ctxt a

interp : Env ctxt -> Expr ctxt t -> interpTy t
```

### Evaluation during type checking

Type-level functions only reduce across modules if their definitions are exported with `public export`; `export` exposes the type only. The modules tutorial: "if it's also meant to be used at *compile* time (e.g. to prove a theorem), use `public export`." Type synonyms are functions and need the same.

The compile-time evaluator is "part of the Idris kernel, and is implemented as an interpreter", uses call-by-name, and only unfolds total functions. The REPL evaluates with the same evaluator, which is why `\n, m => S n + m` prints as `\n, m => S (plus n m)`; `:exec` compiles and runs. Lean exposes transparency levels for this ([Lean metaprogramming](../lean4/metaprogramming.md#reduction-transparency-and-whnf)); Idris has only total-vs-not plus `%tcinline`.

---

## 2. The TypeScript use cases, written in Idris 2

### Mapped types as functions on schemas

TypeScript's `Partial<T>`, `Pick<T, K>` and `keyof T` operate on a structural object type. Idris records are nominal, so the idiom is a **schema** (a value describing fields) and a function computing the record type from it. Mapped types then become ordinary list functions over the schema.

```idris
-- (sketch) structural records over a schema
Schema : Type
Schema = List (String, Type)

data Record : Schema -> Type where
  Nil  : Record []
  (::) : {0 k : String} -> (v : t) -> Record s -> Record ((k, t) :: s)

0 Partial : Schema -> Schema                  -- Partial<T>
Partial = map (\(k, t) => (k, Maybe t))

data HasField : String -> Type -> Schema -> Type where   -- k extends keyof T, with T[k] = t
  Here  : HasField k t ((k, t) :: s)
  There : HasField k t s -> HasField k t (f :: s)

get : (k : String) -> Record s -> {auto 0 p : HasField k t s} -> t   -- r[k], checked statically

User : Schema
User = [("name", String), ("age", Nat)]
```

`HasField` is found by `auto` search, like `Elem` in the base library (`[search x]` on a data type lets search start once the key is known). The cost: field names are `String` values compared at compile time, errors read as failed proof searches, and nothing derives a `Schema` from an existing `record` automatically (elaborator reflection can, [§3](#3-elaborator-reflection)). Lean's answer is the same "universe pattern" ([Lean metaprogramming](../lean4/metaprogramming.md#computing-record-types-the-universe-pattern)).

### Literal types

A singleton type pins a value into a type. `Data.Singleton` gives `Singleton x` with one inhabitant `Val x`; the RLE example in [type-system](type-system.md#quantity-0-erasure) uses it as a return type. TypeScript literal unions (`"GET" | "POST"`) map to an enum, or to a string checked at compile time by a restricted `fromString`, the same trick as `Fin` literals.

```idris
data Singleton : a -> Type where              -- (real, libs/base/Data/Singleton.idr)
     Val : (x : a) -> Singleton x

-- (sketch) "GET" | "POST" as checked string literals
data Method = GET | POST

parseMethod : String -> Maybe Method

fromString : (s : String) -> {auto 0 ok : IsJust (parseMethod s)} -> Method
fromString s {ok} = fromJust (parseMethod s)

m : Method
m = "GET"        -- accepted; "PUT" fails with "Can't find an implementation for IsJust (parseMethod "PUT")"
```

The last comment is a sketch of the message, modelled on the real `Fin` one: `Can't find an implementation for IsJust (integerToFin 5 3)`. It relies on `parseMethod` reducing at compile time, which needs it to be total and its `String` primitives to evaluate in the normaliser (believed true for `==` on literals; not verified here).

### Template literal types

TypeScript can compute `{ id: string }` from the literal `"/users/:id"`. In Idris the route string is a value and the parameter type is a function of it; the parsing runs in the type checker.

```idris
-- (sketch)
0 Params : List String -> Schema
Params [] = []
Params (seg :: rest) =
  case unpack seg of
    (':' :: name) => (pack name, String) :: Params rest
    _             => Params rest

handler : (route : String) -> (Record (Params (split '/' route)) -> IO ()) -> IO ()
```

Whether `split`/`unpack` on a literal reduce far enough during unification is the practical risk; Idris gives no guarantee about how far `String` primitives normalise. Unverified.

### Discriminated unions and payloads that depend on a tag

An ADT is a discriminated union. When the payload type depends on a tag chosen at run time, use a dependent pair; this is TypeScript's "narrowing by `kind`" with a proof the compiler can check.

```idris
-- (sketch)
data Kind = Bucket | Queue

Props : Kind -> Type
Props Bucket = Record [("versioned", Bool)]
Props Queue  = Record [("fifo", Bool), ("retentionDays", Nat)]

Resource : Type
Resource = (k : Kind ** Props k)
```

### Derived structural types

Generating a new named type from an old one (TypeScript's `Omit` producing a new interface, a DTO from an entity) is elaborator reflection's job: read the constructors and fields, build `Decl`s, `declare` them. The compiler's own test does exactly this for records of 1 to 4 `Double` fields:

```idris
mkPoint : (n : Nat) -> {auto gt : GT n 0} -> {auto lte : LTE n 4} -> Decl   -- (real, tests/idris2/reflection/reflection004)
mkPoint n
    = let type = "Point" ++ show n ++ "D" in
      let mkMainUN = NS (MkNS ["Main"]) . UN . Basic in
      IRecord emptyFC Nothing (specified Public) Nothing
      (MkRecord emptyFC (mkMainUN type) [] [] (mkMainUN ("Mk" ++ type))
        (toList $ map (\axis => MkIField emptyFC MW ExplicitArg (UN (Field axis)) `(Double)) (axes n)))

-- inside an Elab script:  declare [ mkPoint 3 ]

point : Point3D
point = MkPoint3D 1.0 2.0 3.0
```

---

## 3. Elaborator reflection

### The `Elab` monad

`%language ElabReflection` enables it. `Elab` is a data type of primitive requests that the elaborator interprets: check a `TTImp` against an expected type, quote a value back to `TTImp`, ask for the goal, generate fresh names, look up types, constructors and definitions, declare new top-level declarations, read and write files.

```idris
data Elab : Type -> Type where                -- (real, libs/base/Language/Reflection.idr, abridged)
     Fail : FC -> String -> Elab a
     Try : Elab a -> Elab a -> Elab a
     Check : TTImp -> Elab expected                     -- elaborate syntax to a value
     Quote : (0 _ : val) -> Elab TTImp                  -- value back to syntax
     Lambda : (0 x : Type) -> {0 ty : x -> Type} ->
              ((val : x) -> Elab (ty val)) -> Elab ((val : x) -> (ty val))
     Goal : Elab (Maybe TTImp)
     LocalVars : Elab (List Name)
     GenSym : String -> Elab Name
     GetType : Name -> Elab (List (Name, TTImp))
     GetCons : Name -> Elab (List Name)
     GetReferredFns : Name -> Elab (List Name)
     GetFC : Elab FC                                    -- macro call site (new after v0.8.0)
     Declare : List Decl -> Elab ()
     ReadFile : LookupDir -> (path : String) -> Elab $ Maybe String
     WriteFile : LookupDir -> (path : String) -> (contents : String) -> Elab ()
```

`TTImp` (the elaborator's input language: core terms plus implicits, local definitions, `case` and name disambiguation) and `Decl` are ordinary Idris data types in `Language.Reflection.TTImp`, so scripts pattern-match and build them like any data.

### Quotation

`` `(e) `` quotes an expression to `TTImp`, `` `[decls] `` quotes declarations to `List Decl`, `` `{n} `` quotes a name, and `~(e)` splices. Quoting is typed only as `TTImp`: the mismatch below is caught because the splice expects syntax, not because the quoted program is checked.

```idris
add : TTImp -> TTImp -> TTImp                 -- (real, tests/idris2/reflection/reflection001)
add x y = `(~(x) + ~(y))

bad : Int -> TTImp
bad val
    = `(let xfn : Int -> Int
            xfn var = var * 2 in
            xfn ~(val))

names : List Name
names = [ `{ names }, `{ Prelude.(+) } ]
```

```
(real)
Error: While processing right hand side of bad. When unifying:
    Int
and:
    TTImp
Mismatch between: Int and TTImp.
...
Error: %language ElabReflection not enabled
```

### Running scripts: `%runElab`, `%macro`, declaration generation

`%runElab` runs a script at the top level (usually to `declare`) or in expression position (to produce a term). A `%macro` function returning `Elab t` runs at each use site and is replaced by its result.

```idris
logDecls : TTImp -> Elab (Int -> Int)         -- (real, reflection004, abridged)
logDecls v
    = do declare `[ foo x y = x + y ]
         declare [ mkPoint 3 ]
         declare `[ multBy : Int -> Int
                    multBy x = x * ~(v) ]
         check `( multBy )

mkMult : Int -> Int
mkMult = %runElab logDecls `(4)
```

Reflection literals let a quotation elaborate straight into a user type: with `%TTImpLit fromTTImp` and a `%macro fromTTImp : TTImp -> Elab NatExpr`, writing `` `(1 + 2 + x) `` where a `NatExpr` is expected builds the DSL value at compile time (real example in `reference/pragmas`).

### Deriving

There is no `deriving` clause. The `base` library ships elaboration-script derivers for `Show`, `Functor`, `Foldable` and `Traversable` (`libs/base/Deriving/`); community libraries (stefan-hoeck's `elab-util`, which CHANGELOG_NEXT's `GetDecEqConPairs` primitive was added for) cover `DecEq`, JSON and more.

```idris
data Tree a = Leaf a | Node (Tree a) (Tree a) -- (real, libs/base/Deriving/Show.idr doc comment)
treeShow : Show a => Show (Tree a)
treeShow = %runElab derive
```

### Compile-time I/O

`ReadFile`/`WriteFile` relative to the project, source, module or build directory (added in v0.7.0, "allowing the support for type providers and similar stuff") make elaborator scripts the replacement for Idris 1's type providers (`%provide` no longer exists in the parser). This is unhermetic: nothing records the file as a dependency of the module (we found no mention of dependency tracking for `ReadFile`), and Lean's `meta` phase separation has no counterpart ([Lean metaprogramming](../lean4/metaprogramming.md#the-meta-phase)).

### Trust

Everything a script produces goes back through the ordinary elaborator (`check`, `declare`), so generated code is type-checked like hand-written code. But there is no separate kernel behind the elaborator ([verification](verification.md#4-trust-no-small-kernel)), so "checked" means "checked by the same code that has open soundness issues".

---

## 4. Runtime reflection

### Types at quantity ω are runtime values

A type passed at quantity ω survives compilation as a value (a type-constructor tag), and functions can branch on it. This is not `Typeable`: there is no `typeOf x`, only the types you choose to pass relevantly.

```idris
showType : Type -> String                     -- (real, "Multiplicities": pattern matching on types)
showType Int = "Int"
showType (List a) = "List of " ++ showType a
showType _ = "something else"

showType (Nat -> a) = "Function from Nat to " ++ showType (a Z)
```

```
Main> showType (List Int)
"List of Int"
```

The backend cookbook confirms the representation: "some type constructors need to be kept around even at runtime because pattern matching on types is allowed", compiled "the same as… data constructors"; primitive types have tags (`IntType`, `StringType`, …). On the JS backend a type constructor's `h` field is a string naming it ([runtime](runtime.md#javascript)).

### No runtime code reflection

Compiled functions are closures in Scheme, C or JS; nothing maps them back to `TTImp`. `TTImp` values quoted at compile time can be stored and shipped as data (they are ordinary values), and a program that links the `idris2api` package (the compiler as a library, which custom backends use) could in principle elaborate and evaluate `TTImp` at run time; we found no smaller runtime evaluator and did not test this. No closure serialization exists ([runtime](runtime.md#serialization)).

---

## 5. DSL support

### `do` is syntax, so `(>>=)` is whatever is in scope

`do` desugars purely syntactically to `(>>=)`/`(>>)`, chosen by type-directed name resolution; `Prelude.do` qualifies it, and local rebinding swaps it inside one block. This is how `Control.App` and `Control.Linear.LIO` run linear code through `do`.

```idris
storeProg : Has [Console, StoreI] e => App e ()   -- (real, docs "Linear Resources")
storeProg = let (>>=) = bindL
                (>>) = seqL in
      do putStr "Password: "
         password <- getStr
         connect $ \s =>
           do let True # s = login s password
                | False # s => do putStrLn "Wrong password"
                                  disconnect s
              let str # s = readSecret s
              putStrLn $ "Secret: " ++ show str
              let s = logout s
              disconnect s
```

### `!`-notation, idiom brackets, comprehensions, pattern-matching bind

```idris
m_add : Maybe Int -> Maybe Int -> Maybe Int   -- (real, tutorial "Interfaces")
m_add x y = pure (!x + !y)                    -- !e lifts e to the nearest do

eval : Expr -> Eval Int
eval (Var x)   = fetch x
eval (Val x)   = [| x |]                      -- idiom brackets: pure f <*> a <*> b
eval (Add x y) = [| eval x + eval y |]

pythag : Int -> List (Int, Int, Int)          -- comprehensions for any Monad + Alternative
pythag n = [ (x, y, z) | z <- [1..n], y <- [1..z], x <- [1..y], x*x + y*y == z*z ]

readNumbers = do Just x_ok <- readNumber      -- pattern-matching bind with alternatives
                    | Nothing => pure Nothing
                 Just y_ok <- readNumber
                    | Nothing => pure Nothing
                 pure (Just (x_ok, y_ok))
```

### Overloaded built-in syntax

List syntax `[a, b]` works for any type whose constructors are named `Nil`/`::`; snoc-list syntax `[< a, b]` for `Lin`/`:<`; numeric, string, char and double literals go through `%integerLit`-style pragmas; string interpolation goes through an `Interpolation` interface. The paper's `L` reuses `fromInteger` so that `{use=1}` reads as a number.

### Binder-shaped operators: `typebind` and `autobind` (v0.8.0)

Operators can bind a name on their left, which gives user-defined arrows and binders without macros.

```idris
typebind infixr 0 =@                          -- (real, reference "Operators")
0 (=@) : (x : Type) -> (x -> Type) -> Type
(=@) x f = (1 v : x) -> f v

linearSingleton : (x : Nat) =@ Singleton x    -- desugars to Nat =@ (\x : Nat => Singleton x)

autobind infixr 0 =>>
(=>>) : Value -> (Value -> Value) -> Value
sig = (fstTy <- VStar) =>> (sndTy <- (_ <- fstTy) =>> VStar) =>> VSigma fstTy sndTy
```

### `%transform`, `%spec`, `%inline`

`%transform` replaces a function with another at code generation only, so a function can have a slow, proof-friendly definition and a fast runtime one. Nothing checks the two agree.

```idris
plus : Nat -> Nat -> Nat                      -- (real, reference "Pragmas")
plus Z y = y
plus (S x) y = S $ plus x y

%transform "plus" plus j k = integerToNat (natToInteger j + natToInteger k)
```

The `builtins` page shows the risk in its own example: its `plus` transform reads `natToInteger j + natToInteger j` (a typo; CHANGELOG_NEXT records fixing the pragma page's copy). Lean's `@[implemented_by]` has the same unchecked status; `@[csimp]` with a proof is Lean's checked version ([Lean runtime](../lean4/runtime.md#logical-model-vs-runtime-model)).

### `failing` blocks

A `failing "message"` block asserts that the code inside does not type check (optionally with a given error substring). It turns negative type-level tests (this protocol misuse is rejected) into compiled source. One block per falsehood: a block passes if any statement in it fails.

### What is gone

Idris 1's `syntax` rules, `dsl` blocks, `%language` extensions other than `ElabReflection`, and type providers are not in Idris 2 (the parser recognises none of them; `%language Borrowing` was accepted but unimplemented and is removed after v0.8.0).

---

## Scorecard: the six goals

| Goal | Idris 2 | How |
| --- | --- | --- |
| Dependent types | **Yes, full** | First-class types, indexed families, Π/Σ, equality; but `Type : Type` and open soundness bugs |
| Mapped types | **By encoding** | Functions over a schema value; no structural records, no automatic schema from a `record`; elaborator scripts can generate one |
| Runtime type reflection | **Partial** | Types passed at quantity ω can be matched at run time; no `typeOf`, no field metadata at run time unless you derive it |
| Runtime code reflection | **No** | `TTImp` exists only at compile time unless you quote and store it yourself, or link the whole compiler API |
| Literal types | **By encoding** | `Singleton x`, restricted `fromInteger`/`fromString` with an `auto` proof, enums |
| Derived structural types | **Via elaborator reflection** | `%runElab` + `declare`; `derive` for a handful of interfaces in `base` |

## Options to take

- **Type-level computation as ordinary total functions**, with no second language. It covers most of what TypeScript does with conditional, mapped and template-literal types, and the same functions are usable at run time.
- **`Res` and computed next states** for resources whose next state depends on a runtime answer; the caller cannot continue without inspecting it.
- **Rebindable `do` plus binder operators** as the whole DSL story, instead of a macro system.
- **Quotation into user types** (`%TTImpLit`) for embedded languages whose terms should be checked at compile time.
- **`failing` blocks** for negative tests of types.

## Options to leave

- **Unhermetic compile-time I/O** without dependency tracking.
- **`%transform` without a proof obligation.**
- **A single evaluator for REPL and type checking** that confuses users ("Evaluation at the REPL doesn't behave as I expect" is an FAQ entry).

## Questions it raises

- If schema values replace structural types, where do users write the schema: as a `record` that reflection turns into a value, or as the value from which a `record` is generated?
- Should relevant type arguments be the mechanism for runtime reflection, given they are explicit and parametricity is lost only where you ask for it ([open question 2](../../design.md#open-question-2-reflection))?
- Should compile-time scripts have effects only through declared, hashed inputs?

## Sources

- Idris 2 documentation at `0f3cee3`: `tutorial/typesfuns` (first-class types), `tutorial/multiplicities` (type matching), `tutorial/interfaces` (`do`, `!`, idioms, comprehensions), `reference/pragmas` (`%runElab`, `%macro`, `%TTImpLit`, `%transform`, `%spec`), `reference/operators` (`typebind`, `autobind`), `reference/overloadedlit`, `reference/failing`, `reference/strings`, `reference/builtins`, `backends/backend-cookbook` (type constructors at run time), `faq/faq`, `app/*` (`Has`, `bindL`). https://idris2.readthedocs.io/en/latest/
- E. Brady, *Idris 2: Quantitative Type Theory in Practice*, ECOOP 2021, https://arxiv.org/abs/2104.00480: `printf`, ATM, session types.
- Library sources at `0f3cee3`: `libs/base/Language/Reflection.idr` (the `Elab` primitives), `libs/base/Deriving/Show.idr`, `libs/base/Data/Singleton.idr`, `libs/network/Control/Linear/Network.idr`, `libs/linear/Control/Linear/LIO.idr`.
- Compiler sources and tests: `src/Idris/Parser.idr` (only `ElabReflection` is a `%language` extension; no `syntax`/`%provide`), `tests/idris2/reflection/reflection001`, `reflection004`.
- `CHANGELOG.md` v0.8.0 (autobind/typebind, `getVis`, `WithFC` in reflected trees) and `CHANGELOG_NEXT.md` (`getFC`, `GetDecEqConPairs`, `Borrowing` removal).
- stefan-hoeck, *idris2-elab-util* (linked from the pragmas page as the ElabReflection tutorial), https://github.com/stefan-hoeck/idris2-elab-util — referenced, not read in full.
- Open issue #1326 (type case on large parameters) from the GitHub "safety: proof of false" listing.
