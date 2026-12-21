# Unison

> A statically typed, purely functional language in which every definition is identified by the hash of its syntax tree. Names are labels pointing at hashes, the codebase is a database instead of a folder of text files, and effects are typed "abilities" with resumable handlers.

Made by Unison Computing (a public benefit corp) · first public alpha (M1) Aug 2019, 1.0 Nov 2025, current UCM 2.0.2 (2026-11-22) with `@unison/base` 8.3.1 · runs on a Haskell interpreter with an opt-in LLVM JIT (2.0), and on Unison Cloud · stable and actively developed.

Snippets are labelled **(real)**, copied or lightly abridged from the source named, or **(sketch)**, written for this page from documented forms and not compiled. The research assessment that used to live here is now [assessment](assessment.md); every construct is on [syntax](syntax.md).

## The pitch in one program

You write code in a scratch file; UCM (the Unison Codebase Manager, the tool that is editor backend, build tool and package manager at once) typechecks it on every save.

```unison
-- scratch.u  (sketch: the ability and handler are the docs' KVStore example)
ability KVStore k v where                        -- an effect is an interface with no implementation
  get : k ->{KVStore k v} Optional v
  put : k -> v ->{KVStore k v} ()

bump : Text ->{KVStore Text Nat} Nat             -- the {…} row lists what bump may do
bump key =
  n = Optional.getOrElse 0 (get key) + 1         -- direct style: no monads, no await
  put key n
  n

inMemory : '{g, KVStore k v} r ->{g} r           -- a handler is an ordinary function
inMemory prog =
  impl : Map k v -> Request {KVStore k v} r -> r
  impl m = cases
    { r }                         -> r
    { KVStore.get k -> resume }   -> handle resume (Map.get k m) with impl m
    { KVStore.put k v -> resume } -> handle resume () with impl (Map.insert k v m)
  handle prog() with impl Map.empty

bumpTwice = do
  _ = bump "a"
  bump "a"

> inMemory bumpTwice                             -- a watch: evaluated on save, cached by hash
test> bump.tests.twice = check (inMemory bumpTwice == 2)
```

```text
scratch/main> update                    -- store the definitions as hashed syntax trees
scratch/main> test
  ◉ bump.tests.twice      : Passed
scratch/main> move bump increment       -- rename: no hash changes, no dependent is touched
scratch/main> test
  Cached test results (`help testcache` to learn more)
  ◉ bump.tests.twice      : Passed      -- not re-run: nothing it depends on has a new hash
```

`bump` says in its type that it reads and writes a key-value store and does nothing else; `inMemory` decides what that means, and a Cloud or file-backed handler could be swapped in without touching `bump`. The rename and the cached test are the part that is hard elsewhere: `bumpTwice` and the test refer to `bump` by hash, so renaming edits one name pointer, nothing is rebuilt, and the test's result stays valid because its dependency graph is byte-for-byte the same.

## What makes it different

### A definition is the hash of its syntax tree

Unison hashes each definition's syntax tree with names removed and dependencies replaced by their hashes (SHA3-512). The hash is the definition's real name; the text name is metadata.

```unison
-- (real, language-reference/unique-types)
structural type Optional a = Some a | None
structural type Maybe a = Just a | Nothing      -- the same type: #5isltsdct9fhcrvu

-- (real, language-reference/literals) hash literals work anywhere a name does
#ko93h54ens increment [1,2]                     -- #ko93h54ens is List.map

type Suit = Hearts | Spades | Diamonds | Clubs  -- `unique` (the default) mixes in a GUID,
                                                -- so a same-shaped Direction stays distinct
```

UCM reports `Optional Nat` and `Maybe Nat` as the type `#5isltsdct9fhcrvu ##Nat`. A **structural** type is its shape; a **unique** type is nominal. Details: [type-system](type-system.md#2-data-types-and-how-they-are-hashed).

### The codebase is a database, and UCM is how you change it

There is no build: each hash is typechecked once and stored. Editing a definition that others use moves its name to a new hash and re-points every dependent. When the type changed, UCM puts every affected dependent in the scratch file and opens a temporary branch, so the codebase is never in a broken state.

```text
-- (real, tooling page, from the update docs)
scratch/main> edit Box                 -- type Box = Box Nat  →  type Box = Box Int
scratch/main> update
  Some definitions don't typecheck with your changes. I've updated the file
  scratch.u with the definitions that need fixing...
  I've also switched you to a new branch update-main for this work.
scratch/update-main> update            -- after fixing them
  ~ type Box   ~ Box.toText   - Box.print
scratch/main>
```

Merges conflict only when both sides edited the same definition; two versions of a library coexist because they are different hashes. The cost is that the source of truth is not text: comments are discarded and code is pretty-printed back ([tooling](tooling.md#5-trade-offs)).

### Effects are part of every arrow's type

Each arrow carries an **ability row**: the set of effects calling it may perform. Rows are inferred, and a variable like `{g}` passes the caller's effects through, so one `map` serves pure and effectful code.

```unison
-- (real, type-system page, from the docs)
List.map   : (a ->{e} b) -> [a] ->{e} [b]               -- no separate traverse/mapM
stopIfTrue : (a ->{g} Boolean) -> a ->{g, Abort} a

doesWork : Text ->{IO, Exception} Text -> Nat           -- effects after the first argument,
doesWork arg1 =                                         -- the returned function is pure
  printLine "Works great!"
  arg2 -> 42
```

What the checker rejects when a region is wrong (real, trunk transcript `numeric-array-regions.md`):

```text
  I found an ability mismatch when checking the expression in red
      1 | noRegion : Nat -> MutablePrimitiveArray {} Nat
      2 | noRegion n = MutablePrimitiveArray.Nats.Scope.new n
  The check that  MutablePrimitiveArray (Scope s6) Nat  is a subtype of
                  MutablePrimitiveArray {} Nat  failed because  {Scope s6}  is not a subtype of  {}
```

### Handlers can resume, abort, or resume many times

An ability operation suspends the program and hands its **continuation** (the rest of the computation, as a function) to the nearest handler. Exceptions, state, generators, async and nondeterminism are all libraries.

```unison
-- (real, language-reference/ability-handlers)
toDefault!.handler : '{g} a -> Request {Abort} a ->{g} a
toDefault!.handler default = cases
  { a }                -> a              -- the program finished normally
  { Abort.abort -> _ } -> default()      -- drop the continuation: that is "abort"

-- (real, effects page) base handlers are the same shape
toOptional! : '{g, Abort} a ->{g} Optional a
catch       : '{g, Exception} a ->{g} Either Failure a
```

Only `IO` and `Exception` are handled by the runtime; everything else must be handled in Unison. Continuations are multi-shot; the 2.0 JIT runs the common resume-once-in-tail-position handlers natively ([effects](effects.md#continuations-are-multi-shot)).

### Effectful code is a delayed computation

This is what surprises newcomers. Top-level values must be pure, so a program is a **thunk**: `'T` means `() -> T`, `do` delays a block, and `x()` (or the older `!x`) forces it.

```unison
-- (real, at-a-glance)
greet : '{IO, Exception} ()
greet = do
  name = console.readLine()             -- readLine : '{IO, Exception} Text, forced with ()
  printLine ("Hello " ++ name)

msg = printLine "hello"                 -- ✗ rejected: a top-level definition must be pure
msg = do printLine "hello"              -- ✓ msg : '{IO, Exception} ()
```

UCM's `run greet` supplies the `IO` and `Exception` handlers. Watches (`> expr`) only evaluate pure code, which is what lets them be cached.

### Tests are watch expressions, cached by hash

A test is a term of type `[Result]` declared with `test>`. Its result is stored against the hashes it depends on, so `test` re-runs exactly the tests whose dependencies changed. Property testing is abilities too: `Each` repeats, `Random` generates.

```unison
-- (real, usage-topics/testing)
test> square.tests.ex1 = check (square 4 == 16)

test.verify do
  Each.repeat 100
  n = Random.nat()
  test.ensureEqual (Nat.fromText (Nat.toText n)) (Some n)
```

Tests that need `IO` are thunks run by `io.test` and are never cached ([tooling](tooling.md#3-testing)).

### Documentation is a typed value with live links

`{{ … }}` is an expression of type `Doc`. Links resolve by hash, so they survive renames; inline code is typechecked; fenced blocks are evaluated when the doc renders.

````unison
-- (real, usage-topics/documentation)
{{
    @signature{repeat}

    `repeat` is a function which will repeat the provided text a specified number of times.

    ```
    (repeat 2 "rose is a ") ++ "rose"
    ```
}}
repeat : Nat -> Text -> Text
````

`docs repeat` renders the signature and `"rose is a rose is a rose"`. A doc written above a definition is stored as `repeat.doc`, a separate term, so editing it never changes `repeat`'s hash.

### Any value, including a function, can be shipped and run elsewhere

Because code is addressed by hash, a closure serializes as hashes plus captured values, and a receiver fetches the code it is missing. Distributed computing is an ability, and Unison Cloud deploys a function by calling a function.

```unison
-- (real, at-a-glance)
forkedTasks : '{Remote} Nat
forkedTasks = do
  task1 = Remote.fork here! do 1 + 1
  task2 = Remote.fork here! do 2 + 2
  Remote.await task1 + Remote.await task2

-- (real, effects page, from the Unison Cloud docs)
deploy : '{IO, Exception} URI
deploy = Cloud.main do                          -- Cloud.main.local.serve runs the same thing locally
  h = deployHttp Environment.default() helloWorld
  ServiceName.assign (ServiceName.named "hello-world") h
```

The deployed service's ability row is the set of capabilities it gets in production ([effects](effects.md#the-deployments-ability-row-is-the-capability-set)). The reflection API under it (`Value.value`, `Value.serialize`, `Value.load`) is on [metaprogramming](metaprogramming.md#the-value-api).

### Records with rows (2.0) and GADTs (1.5)

Records need no declaration and are row-polymorphic: a function that reads `name` accepts any record that has one. GADTs (generalized algebraic data types, where each constructor fixes the type's index) give the only type refinement Unison has.

```unison
-- (real, fundamentals/data-types/record-types)
person = {age: 99, name: "Bob"}
person@{age: @age + 1, name: "Bobby McGee"}     -- ⧨ {age: 100, name: "Bobby McGee"}
setName : {name: Text | r} -> v -> {name: v | r}

-- (real, fundamentals/data-types/gadts)
type Expr a where
  NatLit : Nat -> Expr Nat
  BoolLit : Boolean -> Expr Boolean
  If : Expr Boolean -> Expr a -> Expr a -> Expr a
eval : Expr a -> a                              -- each branch learns what a is
```

There are no typeclasses, dependent types or refinements ([type-system](type-system.md#6-what-is-missing)).

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| Renames that touch nothing, no builds, per-definition merges | Definitions are hashes; names are pointers | Code lives in a database; comments are dropped; git, grep and GitHub review need UCM, LSP or MCP in between |
| A codebase that is never broken mid-refactor | `update` re-points dependents and opens a branch with a `todo` frontier when types change | A workflow built around scratch files and UCM commands |
| Tests and watches that re-run only when their dependencies change | Pure results are cached by hash | Tests cannot use `IO` unless run uncached with `io.test` |
| Effects visible in every type, swappable implementations, one `map` for all effects | Abilities with row polymorphism and resumable handlers | Thunks (`'`, `do`, `()`) everywhere effects appear; no typeclasses to abstract over operations |
| Functions that can be serialized, sent to another machine and deployed by a function call | Closures are hashes plus values; receivers sync missing code | Untyped `Value`/`Any` at the boundary; stored data is typed by hash and has no migration story |
| Docs whose examples are typechecked and evaluated | `Doc` is a data type with hash-linked leaves | Docs are written in Unison's own markup inside the language |

## Where it falls short

- No typeclasses or deriving: JSON codecs and per-type equality are written by hand → [metaprogramming](metaprogramming.md#2-derived-behavior-universal-builtins-instead-of-deriving)
- Universal equality compares representations, so two equal `Set`s can be `!==` → [metaprogramming](metaprogramming.md#universal-equality-ordering-and-hashing)
- The UCM-only editing loop: comments are lost, source is re-printed, edits go through scratch files → [tooling](tooling.md#5-trade-offs)
- Durable data is typed by hash, so changing a stored type means versioned names and offline copies → [effects](effects.md#the-schema-evolution-problem)
- Partiality is unchecked (`bug`, `Nat` subtraction that clamps at 0), and nothing proves anything → [type-system](type-system.md#6-what-is-missing)
- `Value.load` is an unchecked cast; the wrong type is a runtime fault → [metaprogramming](metaprogramming.md#the-value-is-untyped)
- Performance: interpreted by default; the JIT is opt-in and falls back to the interpreter for non-affine handlers → [runtime](runtime.md#native-code-three-attempts)
- Multi-shot continuations duplicate captured refs and handles, and `bracket` cleanup can be skipped → [memory](memory.md#why-multi-shot-fits-a-gc-and-clashes-with-linear-resources)

## Try reading this

A word-frequency command-line tool, in the shape real scratch files take: `use` clauses, docs above definitions, an ability for the error, tests next to the code.

```unison
-- wordfreq.u  (sketch: base 8.3.1 names, not compiled)
use Nat + <=

{{ How often each word occurs in `text`, case-insensitively. }}
frequencies : Text -> Map Text Nat
frequencies text =
  bump = cases
    None   -> 1
    Some n -> n + 1
  Text.words (Text.toLowercase text)
    |> List.foldLeft (m w -> Map.upsert bump w m) Map.empty

{{ The `n` most frequent words, most frequent first. }}
top : Nat -> Map Text Nat -> [(Text, Nat)]
top n freqs =
  Map.toList freqs
    |> List.sortBy (cases (_, count) -> count)
    |> List.reverse
    |> List.take n

test> frequencies.tests.caseInsensitive =
  check (Map.get "the" (frequencies "The cat saw the dog") == Some 2)

test> top.tests.bounded = verify do
  n = Random.natIn 0 5
  ensure (List.size (top n (frequencies "a b b c c c")) <= n)

type UsageError = MissingPath

pathArg : '{IO, Exception, Throw UsageError} FilePath
pathArg = do
  match getArgs() with
    [p] ++ _ -> FilePath p
    []       -> Throw.throw MissingPath

main : '{IO, Exception} ()
main = do
  match Throw.toEither pathArg with
    Left MissingPath -> printLine "usage: wordfreq <file>"
    Right path ->
      counts = frequencies (readFileUtf8 path)
      _ = List.map (cases (w, c) -> printLine (w ++ ": " ++ Nat.toText c)) (top 10 counts)
      ()

> top 2 (frequencies "a b b c c c")              -- ⧩ [("c", 3), ("b", 2)] (expected)
```

```text
wordfreq/main> update
wordfreq/main> test
wordfreq/main> run main notes.txt
wordfreq/main> compile main wordfreq     →   $ ucm run.compiled wordfreq.uc notes.txt
```

## Where to go next

| Page | What it answers |
| --- | --- |
| [syntax](syntax.md) | Every construct: lexical rules, literals, patterns, operators and precedence, abilities and handlers, docs, hash references, watches, UCM commands, transcripts |
| [assessment](assessment.md) | Status, what to take and leave for our design, open questions, full source list |
| [type-system](type-system.md) | Inference, delayed computations, structural vs unique, how hashes are computed, records with rows, GADTs, ability rows, what is missing |
| [effects](effects.md) | Abilities and handlers in depth, built-in abilities, limits, `Remote`, Unison Cloud deploys and typed storage, schema evolution |
| [metaprogramming](metaprogramming.md) | No type-level computation; universal equality instead of deriving; `Link`/`Code`/`Value`; sandboxing; `Doc` as data; rewrite rules; unmerged quote/splice and implicits prototypes |
| [runtime](runtime.md) | Interpreter, `.uc` files and bundles, the three native-code attempts and the LLVM JIT, FFI, serialization, the Cloud deploy artifact |
| [memory](memory.md) | GHC's garbage collector, value layouts, `Scope` regions, continuation capture costs, affine handlers, FFI memory, what can still go wrong |
| [tooling](tooling.md) | The content-addressed codebase, watches, update propagation, projects and merge, Share, transcripts, testing, the MCP server |

There is no verification page: Unison has no contracts, refinements or proofs.
