# Unison: effects

Abilities, handlers, continuations, and the `Remote`/Cloud distribution model. Back to [overview](overview.md). Ability rows on arrows and indexed abilities are on [type-system](type-system.md#5-abilities-in-types); how Cloud serializes what it ships is on [runtime](runtime.md#cloud-deploy-artifact) and [metaprogramming](metaprogramming.md#3-code-as-data-at-runtime).

Effects are **abilities**: algebraic effects with resumable handlers, from Frank.

---

## 1. Abilities and handlers

### Declaring an ability

An ability is a set of request constructors. The ability can be left out of an operation's own row, because it is implied.

```unison
structural ability Store a where
  get : {Store a} a
  put : a ->{Store a} ()

ability KVStore k v where
  get : k ->{KVStore k v} Optional v
  put : k -> v ->{KVStore k v} ()
```

### Handlers: `handle … with cases`, `resume`

A handler receives `Request A r`. The `{ r }` case (completion with a value) is required, and each operation case binds a continuation. Handler state is threaded by recursing with new arguments.

```unison
inMemory : '{g, KVStore k v} r ->{g} r
inMemory prog =
  impl : Map k v -> Request {KVStore k v} r -> r
  impl m = cases
    { pure }                    -> pure
    { KVStore.get k -> resume } -> handle resume (Map.get k m) with impl m
    { KVStore.put k v -> resume } ->
      handle resume () with impl (Map.insert k v m)
  handle prog() with impl Map.empty

-- abort: drop the continuation
toOptional! : '{g, Abort} a ->{g} Optional a
toOptional! f = handle f() with cases
  { r }                     -> Some r
  { Abort.abort -> _ }      -> None
```

The handler's result type can differ from the program's: `inMemoryWithMap : '{g, KVStore k v} r ->{g} (r, Map k v)` returns the final store too.

### Continuations are multi-shot

A handler may call the continuation zero times, once, or several times. The 2.0 JIT runs **affine** handlers natively (those that resume once, in tail position). Everything else exits to the interpreter ([runtime](runtime.md#native-code-three-attempts)). The no-capture fast path is not JIT-only: the interpreter also runs affine handlers without capturing a continuation (an `AMark` prompt plus a mutable handler cell), while no non-affine handler is installed above them ([memory](memory.md#affine-handlers-avoid-capture-entirely)).

### Built-in abilities and their handlers

`IO` and `Exception` are the only abilities UCM's `run` handles. Everything else has to be eliminated by library handlers first.

```unison
divBy : Nat -> Nat ->{Abort} Nat              -- toOptional!, toDefault!, Abort.toBug
divThrow : Nat -> Nat ->{Throw Text} Nat      -- toEither
divExn : Nat -> Nat ->{Exception} Nat         -- catch : '{g, Exception} a ->{g} Either Failure a
divExn a b = if b == 0 then Exception.raise (Generic.failure "div by zero" b) else a / b

catch do divExn 1 0
-- Left (Failure (typeLink Generic) "div by zero" (Any 0))

main : '{IO, Exception} ()                    -- run main
main = do withInitialValue "empty" do         -- Store handler from base
  Store.put "x"
  printLine Store.get
```

`Failure` carries a `typeLink` (a type turned into a value), a message, and `Any` ([metaprogramming](metaprogramming.md#typelink-as-a-runtime-type-tag)). `bug` aborts and is not caught by `catch`, only by `IO.catchAll`. Other base abilities include `Random` (handled by `splitmix 42`), `Each`, `Stream`, `Ask` (`provide`), `STM`/`TVar`, and `Threads`.

### Limits worth knowing

```unison
ability Cache k v where
  get : k ->{Cache k v, IO} v        -- ✗ an operation cannot require another ability

f : '{Store Nat, Store Text} Nat     -- ✗ one ability twice, even at different types
msg = printLine "hi"                 -- ✗ top level must be pure; write do printLine "hi"
```

The docs also admit that abilities give up some referential transparency. `emptyRef = IO.ref "e"` bound once and used twice is a single ref, and fixing it means writing `do IO.ref "e"`. They also cannot express applicative, static control flow.

---

## 2. Distributed computing: the `Remote` ability

### Forking computations to locations

`Remote` is "the I/O of the cloud". `fork` ships a thunk to a `Location` and returns a `Task`, and `await` blocks on it. A location's missing hashes are synced on demand: the sender sends the bytecode tree, and the receiver asks for the hashes it lacks and caches them.

```unison
forkedTasks : '{Remote} Nat
forkedTasks = do
  t1 = Remote.fork here! do 1 + 1
  t2 = Remote.fork here! do 2 + 2
  Remote.await t1 + Remote.await t2

-- fork  : Location g -> '{g, Remote, Exception} t ->{Remote} Task t
-- await : Task a ->{Remote} a          (tryAwait, Remote.try for errors)
```

`Location g` carries the abilities available at that location as a phantom, so `forkAt` cannot ship code needing abilities the target lacks. `Remote.pure.run` is an in-memory handler for tests, and another handler renders a run as a flowchart Doc.

### Distributed data: `Remote.Value`

Any immutable structure becomes distributed once its internal references are wrapped in lazy remote values. Then the function moves to the data, not the data to the function. The docs build Spark-like datasets this way in under 100 lines.

```unison
structural type Tree a
  = One (Remote.Value a)
  | Two (Remote.Value (Tree a)) (Remote.Value (Tree a))
  | Empty

Tree.map : (a ->{Remote} b) -> Tree a -> Tree b
Tree.map f = cases
  One a   -> One (Value.map f a)               -- lazy, runs where `a` lives
  Two l r -> Two (Value.map (Tree.map f) l) (Value.map (Tree.map f) r)
  Empty   -> Empty

-- laws: Value.get (Value.at loc a) === a
--       f (Value.get v) === Value.get (Value.map f v)
```

---

## 3. Unison Cloud

### `Cloud.main` and deploying by function call

Infrastructure is a typed program. `deploy` and `deployHttp` take an ordinary function and return a `ServiceHash`, which is content-addressed: the same code gives the same hash. `ServiceName` is the stable, human-facing pointer to "the latest hash".

```unison
helloWorld : HttpRequest ->{Exception, Log} HttpResponse
helloWorld = Route.run do
  name = Route.route GET Parser.text
  info "greeting" [("name", name)]
  ok.text ("👋 hello " ++ name)

deploy : '{IO, Exception} URI
deploy = Cloud.main do                        -- Cloud.main.local / .local.serve to run locally
  h = deployHttp Environment.default() helloWorld
  ServiceName.assign (ServiceName.named "hello-world") h
-- hello-world/main> run deploy
```

### Same code, swapped interpreter

`Cloud.main` and `Cloud.main.local.serve` are two handlers for the same `Cloud` program, so moving between local and production means swapping the outermost handler. The deployment code itself does not change. Code-as-data is what makes "local" honest: the local handler runs the same hashes.

### Typed native service calls

There is no HTTP or JSON between services. The call is typechecked, and arguments are serialized by hash.

```unison
squareService : ServiceHash Nat Nat
squareService = Cloud.deploy env (n -> Nat.pow n 2)

job = Cloud.main do
  h = squareService
  Cloud.submit env do Services.call h 5       -- callName : ServiceName a b -> a ->{Services, Remote} b
```

### The deployment's ability row is the capability set

Every `deploy`/`submit` fixes the set of abilities the shipped code may use. Arbitrary `IO` and `Debug.trace` are not available in production. Time and randomness come from `Remote`. The `Cloud` ability is the control plane (`deploy.impl`, `exposeHttp.impl`, `Database.assign.impl`, …) and its handler is the only thing that touches IO.

```unison
Cloud.submit : Environment
  -> '{Config, Exception, Http, Blobs, Services, Storage, Remote,
       HttpWebSocket, WebSockets, Random, Log, Scratch} a
  ->{Exception, Cloud} a

Cloud.deploy : Environment -> (a ->{Config, Exception, Http, Blobs, Services,
                                    Storage, Remote, Random, Log, Scratch} b)
            ->{Exception, Cloud} ServiceHash a b
type ServiceHash a b = ServiceHash Text       -- a phantom-typed wrapper around Text

Remote.fork : Location g -> '{g, Exception, Remote} t ->{Remote} Task t
deploy.impl : Environment -> (a ->{Remote} b) ->{Cloud} Either Failure (ServiceHash a b)
```

### Typed durable storage

Tables are created by name, idempotently. Keys and values are any Unison types and need no codec (keys compare with `Universal.ordering`, see [metaprogramming](metaprogramming.md#cloud-storage-leans-on-the-universals)). `Transaction` operations (`.tx`) run atomically under `Storage.transact`.

```unison
writePost : AppStorage -> Author -> OffsetDateTime -> Post ->{Storage, Remote, Exception, Random} ()
writePost s author t post =
  Storage.transact s.database do               -- keep two indexes in sync
    OrderedTable.write.tx s.postsByAuthor (author, t) post
    OrderedTable.write.tx s.postsByTimestamp (t, author) post

createStorage : '{Exception, Cloud} AppStorage
createStorage = do
  db = Database.named "posts"
  Database.assign db Environment.default()
  AppStorage db
    (OrderedTable.named db "postsByTimestamp" Universal.ordering)
    (OrderedTable.named db "postsByAuthor" Universal.ordering)

recent = rangeClosed.prefix postsByAuthor prefixOrdering author author |> Stream.take 10
```

| Storage type | What it is |
| --- | --- |
| `OrderedTable` | Sorted; range and prefix queries; tuple keys |
| `Cell` | A single value |
| `Blobs` | Blob storage |
| `Batch` | fork/await reads in one round trip |
| `Table` | No key enumeration |
| `Scratch` | In-memory and location-bound |

The backing store is DynamoDB. Transactions are limited to 100 records, 400 KB per record and 4 MB total, and record size includes serialized dependencies. Secrets go in `Environment.Config`, scoped by `Environment`, never in tables.

### The schema-evolution problem

This is the important lesson for us. A stored value's type is a hash, so after `type User` changes, old rows decode against the *old* hash, and there is no reflection that can try both (stored bytes have no type to check against: [metaprogramming](metaprogramming.md#the-value-is-untyped)). The docs advise baking a version into the name.

```unison
type db.v1.User = User Text          -- "version in the namespace or type name"
type db.v2.User = User Text Text     -- new table, offline copy via OrderedTable.toStream
userTable = OrderedTable.named db "users-v2" Universal.ordering   -- or bump the table name
```

Zero-downtime migration is unsupported. Mixing two versions in one table is described as "can't easily recover", and the compiler will not stop you from writing it. Workflow engines that store continuations hit the same wall: "a stored value of a type won't update when your codebase's version of the type updates."

### Also in Cloud

Daemons (paid) run long-lived processes. Custom domains are set with `createDomainMapping`. Auth comes from the `@unison/auth` `Auth session` ability over OAuth2. Volturno does stream processing, and Cloud's whole orchestration layer is itself written in Unison. **BYOC** runs the cluster as a container you launch in your own VPC, with only a control plane run by Unison. One cluster runs arbitrary services with no redeploys and no dependency conflicts, and service calls take about 100 µs.

---

## What we take

- **Abilities with resumable handlers.** The handler-as-recursive-function shape is close to our `handler` ([§7.2](../../design.md#72-services-and-handlers)).
- **Swapping the outermost handler between local and production** (`Cloud.main` vs `Cloud.main.local`). This is our `run(app) with { S3Live }` vs `{ S3Model }` ([§7.4](../../design.md#74-dispatch)), shown working at product scale.
- **A deployment's ability row is its capability set.** Cloud fixes one row for every service, and we refine the row per resource to derive IAM ([§11.2](../../design.md#112-iam-from-effect-rows)).

## What we leave

- **Unrestricted multi-shot continuations by default.** They block the native fast path and complicate reasoning. We lean toward one-shot by default.
- **One fixed Cloud row.** It is too coarse for least privilege, because every service gets `Storage`, `Http` and the rest.
- **Durable data typed by hash with no migration story.** The Cloud schema FAQ is a list of workarounds: version suffixes, offline copies, "can't easily recover". Our stores need versioned types by `@id` with derived, provable upgrade functions, especially for Domain events and Alchemy state.

## Questions for us

1. Do we keep continuations serializable like Unison does, for durable workflows and sagas, given that it freezes the types they capture ([§8.2](../../design.md#82-closure-serialization))?

## Sources

- Unison docs (`https://www.unison-lang.org/docs/…`): fundamentals/abilities (mental model), abilities/{using-abilities-pt1, using-abilities-pt2, error-handling, writing-abilities, indexed-abilities, for-monadically-inclined, faqs}; fundamentals/control-flow/{exception-handling, exception-handling/bug, exception-handling/failure}; language-reference/{ability-declaration, abilities-and-ability-handlers, user-defined-abilities, ability-handlers, pattern-matching-on-ability-constructors, ability-patterns}
- Unison Cloud: https://www.unison.cloud/docs/ {core-concepts, local-development, local-development-faqs, storage-solutions, storage-schema-management, general-storage-faqs, custom-domain-support, example-apps, resources, tutorials/http-service-tutorial, tutorials/schema-modeling, tutorials/slackbot-tutorial}; https://www.unison.cloud/learn/ {index, http-hello-world, native-services, microblogging (+ part-1…3), auth (+ part-1…4)}; https://www.unison.cloud/our-approach/; https://www.unison.cloud/byoc/
- Unison Share API, `@unison/cloud` 27.3.1: `Cloud.deploy`, `Cloud.deploy.remote`, `Cloud.submit`, the `Cloud` ability (via `Cloud.deploy.impl`), `ServiceHash`, `ServiceHash.tag`, `Remote.fork`, `Remote.Location`
- https://www.unison-lang.org/blog/visualizing-remote/; https://www.unison-lang.org/articles/distributed-datasets/ and …/core-idea/
- Full list: [overview](assessment.md#sources)
