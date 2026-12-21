# TypeScript + effect: effects, errors, concurrency

Alchemy is written on effect v4 (`effect@4.2.0`). effect adds typed errors, typed requirements, fibers, scopes, services, Layers, schedules, streams and durable workflows on top of TypeScript. It is the closest existing model of our effect rows and Layers ([§7](../../design.md#7-effects-errors-handlers-layers)), and the hardest thing our verifier has had to interpret. The type-level side (variance, the `R` channel as a set, error unions) is on [type-system.md](type-system.md#effects-type-level-layer); Schema, `pipe`, generators and optics are on [metaprogramming.md](metaprogramming.md#7-effects-metaprogramming); fiber and scheduler internals are on [runtime.md](runtime.md#effects-runtime).

Snippets are copied from the effect v4 docs or the installed source unless marked **(sketch)**. Imports are omitted.

---

## 1. The model

### `Effect<A, E, R>` is a lazy value

An effect describes a computation with success `A`, typed failure `E`, and required services `R`. All three are covariant (`out`), so errors and requirements accumulate as unions. Nothing runs until a `run*` function interprets it.

```ts
// effect/src/Effect.ts
export interface Effect<out A, out E = never, out R = never> extends Pipeable, Inspectable {
  readonly [TypeId]: Variance<A, E, R>
  [Symbol.iterator](): EffectIterator<Effect<A, E, R>>
}

declare const getUser: (id: string) => Effect.Effect<User, NotFound, Db>
declare const charge: (u: User) => Effect.Effect<Receipt, Declined, Payments>
// Effect<Receipt, NotFound | Declined, Db | Payments>
```

The docs give the mental model as a function from a context to a result, then add that effects "are not actually functions":

```ts
type Effect<Success, Error, Requirements> = (context: Context<Requirements>) => Error | Success
```

### Constructors

Thunks delay side effects; anything thrown inside a thunk that is not declared becomes a **defect**, not a typed error.

| API | Given | Result |
| --- | --- | --- |
| `succeed` / `fail` | `A` / `E` | `Effect<A>` / `Effect<never, E>` |
| `sync` | `() => A` | `Effect<A>` (a throw is a defect) |
| `try` | `() => A` (+ `catch`) | `Effect<A, UnknownError>` or `Effect<A, E>` |
| `promise` / `tryPromise` | `() => Promise<A>` | `Effect<A>` / `Effect<A, UnknownError>` |
| `callback` | `(resume, signal) => void \| Effect` | `Effect<A, E>`; returned effect runs on interrupt |
| `suspend` | `() => Effect<A, E, R>` | `Effect<A, E, R>`: re-evaluated per run |

```ts
let i = 0
const bad = Effect.succeed(i++)                       // evaluated once, at construction
const good = Effect.suspend(() => Effect.succeed(i++)) // evaluated on every run

const readFile = (filename: string) =>
  Effect.callback<Buffer, Error>((resume) => {
    NodeFS.readFile(filename, (error, data) =>
      error ? resume(Effect.fail(error)) : resume(Effect.succeed(data)))
  })                                                   // extra resume calls are ignored
```

### Running at the edge

| API | Result | On async work |
| --- | --- | --- |
| `runSync` | `A`, throws on failure | throws `AsyncFiberError`; the fiber keeps running |
| `runSyncExit` | `Exit<A, E>` | `Exit` with a `Die` cause; fiber keeps running |
| `runPromise` / `runPromiseExit` | `Promise<A>` / `Promise<Exit>` | waits |
| `runFork` | `Fiber<A, E>` | the base of all the others |
| `runSyncWith(ctx)` etc. | same, with an explicit `Context<R>` | |

"There is no built-in way to determine in advance whether an effect will execute synchronously or asynchronously" (docs, Running Effects): sync vs async is not in the type.

### `Effect.gen` and `Effect.fn`

Generators give do-notation: `yield*` runs an effect and returns its value. `Effect.fn` is the named, traced function form this repo requires (never `(x) => Effect.gen(...)`); `Effect.fnUntraced` skips the span for hot library paths.

```ts
const checkout = Effect.fn("checkout")(function* (id: string) {
  const user = yield* getUser(id)
  if (user.frozen) return yield* new Frozen()     // a yieldable tagged error fails the effect
  return yield* charge(user)
})

// effect ai-docs: return type annotation, and trailing pipeline arguments instead of .pipe
export const effectFunction = Effect.fn("effectFunction")(
  function* (n: number): Effect.fn.Return<string, SomeError> {
    yield* Effect.logInfo("Received number:", n)
    return yield* new SomeError({ message: "Failed to read the file" })
  },
  Effect.catch((error) => Effect.logError(`An error occurred: ${error}`)),
)
```

Without the `return` before `yield* Effect.fail(...)`, TypeScript keeps narrowing as if the code below were reachable (docs: "Even though execution never reaches code after a failure, TypeScript may still assume that the code below the error is reachable"). How `gen` infers `E` and `R` is on [type-system.md](type-system.md#inference-through-effectgen).

---

## 2. Errors

### Two kinds of failure

Expected errors live in `E`; defects (bugs, broken invariants, throws inside `sync`) do not appear in the type but are kept in the runtime `Cause`.

```ts
const divide = (a: number, b: number) =>
  b === 0 ? Effect.die(new Error("Cannot divide by zero")) : Effect.succeed(a / b)
// Effect<number, never, never>: the failure is invisible to callers

Effect.fail(new Error("Invalid startup configuration")).pipe(Effect.orDie)   // E → defect
```

### Tagged errors and selective handling

`Data.TaggedError` (or `Schema.TaggedError`) classes are yieldable and discriminated by `_tag`. `catchTag` removes the handled member from `E`.

```ts
class NetworkError extends Data.TaggedError("NetworkError")<{ readonly status: number }> {}
class ValidationError extends Data.TaggedError("ValidationError")<{ readonly field: string }> {}

declare const request: Effect.Effect<string, NetworkError | ValidationError>
const recovered = request.pipe(                              // Effect<string, ValidationError>
  Effect.catchTag("NetworkError", (e) => Effect.succeed(`cached after ${e.status}`)),
)
// nested reasons: Effect.catchReason("ApiError", "RateLimitError", (r) => ...)
```

"Nothing stops two classes from passing the same tag string to `Data.TaggedError`. When that happens the two errors are indistinguishable, `Effect.catchTag` and `Effect.catchTags` catch both, and neither the compiler nor the runtime warns about it" (docs, Yieldable Errors).

### Error operators

| Want | Operator |
| --- | --- |
| Recover from every typed error | `catch`, `orElseSucceed`, `firstSuccessOf` |
| Recover from one tag / predicate / `Filter` | `catchTag`, `catchTags`, `catchIf`, `catchFilter`, `catchReason` |
| Recover from defects / whole cause | `catchDefect`, `catchCause` |
| Observe without handling | `tapError`, `tapErrorTag`, `tapCause`, `tapDefect` |
| Move failure into success | `result` (`Result<A, E>`), `exit` (`Exit<A, E>`), `option` |
| Expose the cause as `E` | `sandbox` (`Effect<A, Cause<E>, R>`) |
| Accumulate instead of fail fast | `validate`, `partition`, `all(…, { mode: "result" })` |
| Bound time | `timeout` (`TimeoutError`), `timeoutOption`, `timeoutOrElse` |
| Retry typed failures | `retry({ times, while, until, schedule })`, `retryOrElse` |

### `Cause` and `Exit`

v4 flattens a cause to a list of reasons; sequential and parallel failures share one representation. `Exit` is a subtype of `Effect` (a constant computation).

```ts
// effect/src/Cause.ts
export interface Cause<out E> extends Pipeable, Inspectable, Equal {
  readonly reasons: ReadonlyArray<Reason<E>>
}
export type Reason<E> = Fail<E> | Die | Interrupt     // Interrupt carries fiberId: number | undefined

// effect/src/Exit.ts
export type Exit<A, E = never> = Success<A, E> | Failure<A, E>   // Failure.cause: Cause<E>

Cause.combine(Cause.fail("request failed"), Cause.die(new Error("finalizer failed")))
  .reasons.map((r) => r._tag)                                     // ["Fail", "Die"]
```

---

## 3. Fibers and structured concurrency

### Fibers

Every effect runs on a fiber, a virtual thread with an id, local state and a status. `Fiber<A, E>` has no `R`: requirements are provided before forking.

```ts
const fiber = yield* Effect.forkChild(fib(10))     // Fiber<number, never>
const n     = yield* Fiber.join(fiber)             // fails if the fiber failed
const exit  = yield* Fiber.await(fiber)            // Exit<number, never>
yield* Fiber.interrupt(fiber)                      // waits for finalizers ("back-pressuring")
fiber.interruptUnsafe()                            // fire-and-forget
```

### Four lifetimes

| Fork | Lifetime |
| --- | --- |
| `Effect.forkChild` | Supervised by the parent; interrupted when the parent ends (structured concurrency) |
| `Effect.forkDetach` | Daemon in the global scope; outlives the parent |
| `Effect.forkScoped` | Lives until the enclosing `Scope` closes |
| `Effect.forkIn(scope)` | Lives until a chosen scope closes |

`FiberSet`, `FiberMap` and `FiberHandle` track groups of fibers and interrupt the rest when their scope closes.

### Concurrency options

Most combinators run sequentially unless asked; `concurrency` is a number or `"unbounded"`.

```ts
Effect.all([task1, task2, task3, task4, task5], { concurrency: 2 })
Effect.forEach(todos, notifyOwner, { concurrency: "unbounded" })
Effect.zip(task1, task2, { concurrent: true })
```

### Interruption is asynchronous, regions opt out

The docs reject polling: "a fiber is allowed to terminate another fiber… during critical sections, the target fiber disables the interruptibility of those regions." `acquireRelease`'s acquire, `onExit`/`onError` handlers and finalizers run uninterruptibly; a timeout over an uninterruptible region "may wait longer than the configured duration."

```ts
const handler = Effect.onInterrupt(() => Console.log("Cleanup completed"))
Effect.forEach([1, 2, 3], (n) => /* … */, { concurrency: "unbounded" })
// one child interrupts → all siblings are interrupted; the Cause lists each
```

### Racing

| API | Winner | Loser |
| --- | --- | --- |
| `race(a, b)` | first success; fails with both causes if neither succeeds | interrupted |
| `raceAll([…])` | first success; else the last error | interrupted |
| `raceFirst(a, b)` | first to complete, success or failure | interrupted |

### When fibers start

"Forked fibers begin execution after the current fiber completes or yields" and "the timing of fiber execution is not deterministic" (docs, Fibers).

```ts
const ref = yield* SubscriptionRef.make(0)
yield* SubscriptionRef.changes(ref).pipe(Stream.tap(log), Stream.runDrain, Effect.forkChild)
yield* SubscriptionRef.set(ref, 1)
yield* SubscriptionRef.set(ref, 2)       // the forked stream sees only 2
```

---

## 4. Scopes and resources

### `Scope` and finalizers

A scope is a lifetime; finalizers run in reverse order when it closes, receiving the `Exit`. `Effect.scoped` creates and closes one and removes `Scope` from `R`.

```ts
const program = Effect.gen(function* () {          // Effect<string, never, Scope>
  yield* Effect.addFinalizer((exit) => Console.log(`Exit status: ${exit._tag}`))
  return "some result"
})
const runnable = Effect.scoped(program)             // Effect<string, never, never>
```

### `acquireRelease` and `acquireUseRelease`

Acquisition is uninterruptible; release always runs once acquisition succeeded. The release receives the exit, which makes rollback a two-line pattern.

```ts
const createBucket = Effect.gen(function* () {
  const { createBucket, deleteBucket } = yield* S3
  return yield* Effect.acquireRelease(createBucket, (bucket, exit) =>
    Exit.isFailure(exit) ? deleteBucket(bucket) : Effect.void)
})
const make = Effect.scoped(Effect.gen(function* () {
  const bucket = yield* createBucket
  const index = yield* createIndex
  return yield* createEntry(bucket, index)        // fails → index deleted, then bucket
}))
```

`Scope.provide(scope)` extends a scoped effect into a scope it does not close; closing a scope "doesn't force the task to be interrupted." `ensuring`, `onExit` and `onError` are the `try/finally` forms.

---

## 5. Services

### A service is a key with a shape

A key is itself an `Effect` whose success is the service and whose requirement is the key's identity. Yielding the key adds it to `R`; providing it removes it.

```ts
// effect/src/Context.ts
export interface Key<out Identifier, out Shape> extends Effect<Shape, never, Identifier> {
  readonly Service: Shape
  readonly Identifier: Identifier
  readonly key: string
}

class Random extends Context.Service<Random, { readonly next: Effect.Effect<number> }>()(
  "MyRandomService",
) {}
const program = Effect.gen(function* () {          // Effect<void, never, Random>
  const random = yield* Random
  console.log(yield* random.next)
})
const runnable = Effect.provideService(program, Random, { next: Effect.sync(Math.random) })
```

The key is a global string: "two service keys with the same identifier refer to the same instance" (docs, Managing Services). `Effect.serviceOption(Random)` reads an optional service without adding it to `R`.

### `Context.Reference`: services with defaults

A reference has a default value and **never appears in `R`**: `Reference<Shape> extends Service<never, Shape>`.

```ts
export const FeatureFlag = Context.Reference<boolean>("myapp/FeatureFlag", {
  defaultValue: () => false,
})
```

### Default services

`Clock`, `ConfigProvider`, `Console`, `Random` and `Tracer` are References with live defaults, so using them leaves `R = never`. Overriding is local.

```ts
const program = Effect.gen(function* () {          // Effect<void, never, never>
  const now = yield* Clock.currentTimeMillis
  yield* Console.log(`Application started at ${new Date(now)}`)
})
Random.next.pipe(Random.withSeed("myseed"))         // deterministic: 0.10428056576185751
```

### Keep requirements out of service methods

"Service functions should avoid requiring dependencies directly. In practice, service operations should have the `Requirements` parameter set to `never`" (docs, Managing Layers).

```ts
class Database extends Context.Service<Database, {
  readonly query: (sql: string) => Effect.Effect<unknown, never, Config | Logger>   // ❌ leaks
}>()("Database") {}
```

---

## 6. Layers

### A Layer is a service constructor

`Layer<ROut, E, RIn>` builds `ROut` from `RIn`, so dependencies appear at construction, not in the service's methods.

```ts
// effect/src/Layer.ts
export interface Layer<in ROut, out E = never, out RIn = never> extends Variance<ROut, E, RIn>, Pipeable {
  build(memoMap: MemoMap, scope: Scope.Scope): Effect<Context.Context<ROut>, E, RIn>
}

const LoggerLive = Layer.effect(Logger, Effect.gen(function* () {   // Layer<Logger, never, Config>
  const config = yield* Config
  return { log: (m: string) => Effect.log(`[${config.level}] ${m}`) }
}))
```

### Composition

| Operator | Out | In |
| --- | --- | --- |
| `Layer.merge(a, b)` / `mergeAll` | `OutA \| OutB` | `InA \| InB` |
| `Layer.provide(inner, outer)` | `OutInner` | `InOuter` |
| `Layer.provideMerge(inner, outer)` | `OutInner \| OutOuter` | `InOuter` |
| `Layer.catch(f)`, `tap`, `tapError` | recover / observe construction | |
| `Layer.unwrap(effect)` | a Layer chosen by an effect | |
| `Layer.launch(layer)` | an `Effect` that builds and never ends | |

```ts
const MainLive = DatabaseLive.pipe(Layer.provide(AppConfigLive), Layer.provide(ConfigLive))
Effect.runPromise(app.pipe(Effect.provide(MainLive)))       // R becomes never
```

### Memoization is by reference

Layers provided globally are built once per graph; "Layers are memoized using **reference equality**" (docs, Layer Memoization). Locally provided layers are not memoized; `Layer.fresh` opts out; `MemoMap` memoizes by hand. Each memo entry is also reference counted: the shared build is released when the last scope using it closes (see [memory](memory.md#layers-are-reference-counted)).

```ts
Layer.merge(Layer.provide(BLive, ALive), Layer.provide(CLive, ALive))     // ALive built once
Layer.merge(Layer.provide(BLive, Layer.fresh(ALive)), Layer.provide(CLive, Layer.fresh(ALive))) // twice

const program = Effect.gen(function* () {
  yield* Effect.provide(A, ALive)
  yield* Effect.provide(A, ALive)                            // built twice: local provide
})
```

### Services with a constructor

`Context.Service` can carry its `make` effect; the docs then attach layers as statics (this repo forbids static layers, which defeat tree shaking).

```ts
class Cache extends Context.Service<Cache>()("app/Cache", {
  make: Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    return { lookup: (key: string) => fs.readFileString(`cache/${key}`) } as const
  }),
}) {}
const CacheLive = Layer.effect(Cache, Cache.make)            // Layer<Cache, never, FileSystem>
```

### `ManagedRuntime`

A runtime built from a Layer for integration with frameworks. "If the build fails, the runtime keeps the failure… and the runtime never rebuilds the layer" (docs, Runtime).

```ts
const runtime = ManagedRuntime.make(Notifications.Live)
await runtime.runPromise(Notifications.use((n) => n.notify("Hello, world!")))
await runtime.dispose()
```

---

## 7. Schedules

A `Schedule` decides whether another run may start and how long to wait. `repeat` reruns after success, `schedule` waits before the first run too, `retry` reruns after failure. None of them persist: "They do not persist jobs or recover runs missed during downtime."

```ts
const retryPolicy = Schedule.max([Schedule.exponential("250 millis"), Schedule.spaced("1 second")]).pipe(
  Schedule.upTo({ times: 5 }),          // max: every rule holds, largest delay
)
const reconnect = Schedule.spaced("100 millis").pipe(Schedule.upTo({ times: 3 }),
  Schedule.concat(Schedule.spaced("5 seconds").pipe(Schedule.upTo({ times: 10 }))))

const followRetryAfter = Schedule.exponential("1 second").pipe(
  Schedule.setInputType<RateLimited>(),                 // the schedule sees the error
  Schedule.modifyDelay(({ duration, input }) => Effect.succeed(Duration.max(duration, input.retryAfter))),
  Schedule.upTo({ times: 4 }),
)
Effect.schedule(generateReport, Schedule.cron(yield* Effect.fromResult(Cron.parse("30 6 * * 1-5", "America/New_York"))))
```

| Constructor / combinator | Meaning |
| --- | --- |
| `recurs(n)`, `spaced(d)`, `fixed(d)`, `exponential(d)`, `cron(expr, zone)` | starting rules |
| `upTo({ times, duration })`, `while`, `modifyDelay`, `jittered`, `tap` | adjust one schedule |
| `max([...])` / `min([...])` / `concat` | all rules / any rule / phases |

---

## 8. Streams and sinks

`Stream<A, E, R>` emits zero or more `A`, pull-based and chunked (in v4 the chunks are plain `NonEmptyReadonlyArray<A>` arrays, `DefaultChunkSize` 4096, not `Chunk` values, and `Stream.fromArray` emits the caller's array without copying; see [memory](memory.md#effects-immutable-apis-alias-their-inputs)); `Sink<A, In, L, E, R>` consumes `In`, produces `A`, may leave leftovers `L`.

```ts
const stream = Stream.paginate(0, (cursor) =>
  fetchUsers(cursor).pipe(Effect.map((p) => [p.items, Option.fromUndefinedOr(p.nextCursor)] as const)))

Stream.make(1, 2, 3).pipe(Stream.mapEffect(fetchUrl, { concurrency: 2 }))   // order kept
Stream.fromIterable([1, 2, 3]).pipe(Stream.switchMap(search))               // cancel previous
Stream.run(Stream.make(1, 2, 3, 4, 5), Sink.take<number>(3))               // [1, 2, 3]

const lines = Stream.scoped(Stream.fromEffect(Effect.acquireRelease(open("file.txt"), (f) => f.close)))
  .pipe(Stream.flatMap((file) => Stream.fromIterableEffect(file.getLines)))
```

Operators cover taking, mapping (`mapAccum`, `flattenIterable`), `scan`, `changes`, zipping (`zipLatest`, `zipWithNext`), `cross`, `partition` (scoped), `groupByKey`, `grouped`, `groupedWithin`, `merge` with `haltStrategy`, `interleave`, `broadcastN`, `buffer` (bounded/sliding/dropping), `debounce`, `throttle` (token bucket, "throttling operates on chunks rather than individual elements"), `retry`, `timeoutOrElse`, `toPull`.

---

## 9. State and coordination

| Type | What it is |
| --- | --- |
| `Ref<A>` | Atomic mutable reference; every operation is an effect |
| `SynchronizedRef<A>` | `updateEffect` serializes effectful updates |
| `SubscriptionRef<A>` | `changes: Stream<A>` emits the current value then every update |
| `Deferred<A, E>` | Set-once promise; completing returns `false` if already done |
| `Queue<A>` / `Enqueue` / `Dequeue` | Bounded (back-pressure), dropping, sliding, unbounded; capability-split views |
| `PubSub<A>` | Broadcast; subscriptions are scoped |
| `Semaphore`, `Latch` | Permits / a gate |
| `TxRef` + `Effect.tx` | STM: reads and writes journaled, committed at the outermost transaction |

```ts
const send = (q: Queue.Enqueue<number>, v: number) => Queue.offer(q, v)   // Queue.take(q) is a type error

yield* Effect.tx(Effect.gen(function* () {            // nested tx calls compose into one
  yield* TxRef.set(ref1, 10)
  yield* Effect.tx(TxRef.set(ref2, 20))
}))
```

---

## 10. Configuration

A `Config<T>` is a description and also an `Effect<T, ConfigError>`; a `ConfigProvider` (a Reference, default `fromEnv`) supplies values.

```ts
const AppConfig = Config.all({
  host: Config.NonEmptyString("HOST"),
  port: Config.Port("PORT").pipe(Config.withDefault(8080)),   // default only on absence, not on invalid
})
const apiKey = Config.Redacted("API_KEY")                        // String(x) === "<redacted>"
const server = Config.schema(Schema.Struct({ host: Schema.String, port: Schema.Int }), "server")
// reads SERVER_HOST / SERVER_PORT from env, or { server: { host, port } } from fromUnknown
Effect.provide(program, ConfigProvider.layer(ConfigProvider.fromUnknown({ PORT: 8080 })))
```

This repo reads every environment variable through `Config` (AGENTS.md); `process.env` is a lint error.

---

## 11. Requests, batching and caching

A `Request<A, E>` is data; a `RequestResolver` runs many at once. Requests started in the same synchronous slice of a fiber share a batch ("the batch runs after `Effect.yieldNow`").

```ts
interface GetUserById extends Request.Request<User, GetUserError> { readonly _tag: "GetUserById"; readonly id: number }
const GetUserById = Request.tagged<GetUserById>("GetUserById")
const GetUserByIdResolver = RequestResolver.make((entries: ReadonlyArray<Request.Entry<GetUserById>>) => /* one call */)
const getUserById = (id: number) => Effect.request(GetUserById({ id }), GetUserByIdResolver)
// resolver passed to Effect.request must have R = never; resolve services first
```

`Cache.make({ capacity, timeToLive, lookup })` dedupes concurrent lookups and caches failures; `Effect.cached`, `cachedWithTTL` and `cachedInvalidateWithTTL` memoize one effect; `RequestResolver.withCache` caches by request equality.

---

## 12. Observability

Logs, spans and metrics are runtime features that never change an effect's type.

```ts
Effect.log("message1").pipe(Effect.annotateLogs("key", "value"), Effect.withLogSpan("myspan"))
program.pipe(Effect.provideService(References.MinimumLogLevel, "Debug"))
Effect.void.pipe(Effect.delay("100 millis"), Effect.withSpan("myspan"))   // Effect.fn("name") adds one too
Effect.succeed(1).pipe(Effect.trackSuccesses(Metric.counter("request_count")))
```

Loggers are a Layer (`Logger.layer([...])`, `consoleJson`, `consolePretty`, `Logger.toFile`); tracing exports through `@effect/opentelemetry`; metrics are counters, gauges, histograms (`timer`), summaries and frequencies.

---

## 13. Durable workflows and clusters (`effect/workflow`, `effect/cluster`)

### Workflows and activities

A workflow has schemas for payload, success and failure and an idempotency key; its execution id is a hash of the tag and that key. Activities are durable steps; `DurableClock.sleep` suspends the workflow; `withCompensation` runs on later failure. The module is `@stability unstable`.

```ts
// effect/src/workflow/Workflow.ts
const makeExecutionIdFromPayload = (self, payload) =>
  makeHashDigest(`${self._tag.length}:${self._tag}:${self.idempotencyKey(payload)}`)

// effect/src/workflow/Activity.ts (signature)
export const make: <R, Success extends Schema.Constraint = Schema.Void, Error extends Schema.Constraint = Schema.Never>(options: {
  readonly name: string
  readonly success?: Success
  readonly error?: Error
  readonly execute: Effect.Effect<Success["Type"], Error["Type"], R>
}) => Activity<Success, Error, Exclude<R, WorkflowInstance | WorkflowEngine | Scope>>

// effect/src/workflow/DurableClock.ts
sleep({ name, duration, inMemoryThreshold /* default 60 seconds */ }): Effect<void, never, WorkflowEngine | WorkflowInstance>
```

`WorkflowEngine` is the service an engine implements (`register`, `execute`, `poll`, `interrupt`, `resume`, `activityExecute`, `deferredResult`, `deferredDone`, `scheduleClock`); this repo implements it on Cloudflare Workflows, Durable Objects and Lambda durable functions ([AGENTS.md § Effect workflow engines](../../../../AGENTS.md)).

### Cluster entities

An entity is a set of RPCs addressed by id; handlers run sequentially per entity unless forked, and passivate after `maxIdleTime`.

```ts
export const Counter = Entity.make("Counter", [Increment, GetCount])
export const CounterEntityLayer = Counter.toLayer(Effect.gen(function* () {
  const count = yield* Ref.make(0)
  return Counter.of({
    Increment: ({ payload }) => Ref.updateAndGet(count, (c) => c + payload.amount),
    GetCount: () => Ref.get(count).pipe(Rpc.fork),
  })
}), { maxIdleTime: "5 minutes" })
```

---

## 14. Testing time

`TestClock` advances only when told; fork the effect under test, adjust, then join.

```ts
const test = Effect.gen(function* () {
  const fiber = yield* Effect.sleep("5 minutes").pipe(
    Effect.map(Option.some),
    Effect.timeoutOrElse({ duration: "1 minute", orElse: () => Effect.succeed(Option.none<void>()) }),
    Effect.forkChild)
  yield* TestClock.adjust("1 minute")
  assert.ok(Option.isNone(yield* Fiber.join(fiber)))
}).pipe(Effect.provide(TestClock.layer()))
```

---

## 15. `pipe` and `dual`

Every operator is callable data-first or data-last. The choice is made **at run time**, by counting arguments or by testing the first one.

```ts
Effect.map(eff, f)          // data-first
pipe(eff, Effect.map(f))    // data-last

// effect/src/Function.ts
export const dual = function (arity, body) {
  switch (arity) {
    case 2:
      return function (a, b) {
        if (arguments.length >= 2) return body(a, b)
        return function (self) { return body(self, a) }
      }
    ...
  }
}
// effect/src/Effect.ts: when arity is ambiguous, a predicate inspects the value
dual((args) => isEffect(args[0]), ...)
```

The typed overloads of `pipe` are on [metaprogramming.md](metaprogramming.md#pipe-and-pipeable).

---

## 16. How Alchemy uses it

### A Resource declaration

The resource is an interface whose type parameters carry props, attributes and binding contract; the runtime value is a tag made from a string.

```ts
// packages/aws/src/SQS/Queue.ts
export type QueueArn = `arn:${Partition}:sqs:${RegionID}:${AccountID}:${QueueName}`

export interface Queue extends Resource<
  "AWS.SQS.Queue",
  QueueProps,
  { queueUrl: string; queueName: QueueName; queueArn: QueueArn; attributes?: Record<string, string> }
> {}
export const Queue = Resource<Queue>("AWS.SQS.Queue")
```

Props accept unresolved values through a deep mapped/conditional type:

```ts
// packages/alchemy/src/Input.ts
export type Input<T> =
  | T | Output<T> | Config<T>
  | (T extends S.Schema<any> ? never
      : | Output<T, any>
        | (T extends Primitive ? never
            : T extends any[] ? number extends T["length"] ? Input<T[number]>[] : Inputs<T>
            : ...))
```

### Declaring is an effect over a mutable stack

Constructing a resource reads `StackContext` and `CurrentNamespace` from `R` and registers into a record keyed by a string; a second `yield*` of the same id returns the first registration.

```ts
// packages/alchemy/src/Resource.ts (abridged)
const constructor = (id: string, props: Props | Effect.Effect<Props> | undefined) =>
  Effect.gen(function* () {
    const stack = yield* StackContext
    const namespace = yield* CurrentNamespace
    const fqn = toFqn(namespace, id)
    const existing = stack.resources[fqn]
    if (existing) {
      if (existing.Type !== type) return yield* Effect.die(new DuplicateLogicalIdError({ /* … */ }))
      // TODO(sam): check if props are different and die
      return existing
    }
    /* … */
  })
```

### Providers are services keyed by a type string

```ts
// packages/alchemy/src/Provider.ts
export const Provider = <R extends ResourceLike>(type: R["Type"]): Provider<R> =>
  Context.Service<Provider<R>, ProviderService<R>>()(type) as any

reconcile(input: {
  id: string; fqn: string; instanceId: string
  news: Props<Res>; olds: Props<Res> | undefined; output: Res["Attributes"] | undefined
  session: ScopedPlanStatusSession; bindings: BindingData<Res>; protected?: boolean
}): Effect.Effect<Res["Attributes"], ProviderError, ReconcileReq>

export type ProviderError = { readonly _tag: string; readonly message?: string }
```

### A Binding.Service

A capability is a typed contract plus a Layer that, at deploy time, attaches an IAM statement to the host.

```ts
// packages/aws/src/SQS/SendMessage.ts
export interface SendMessage extends Binding.Service<
  SendMessage,
  "AWS.SQS.SendMessage",
  (queue: Queue) => Effect.Effect<
    (request: SendMessageRequest) => Effect.Effect<sqs.SendMessageResult, sqs.SendMessageError>
  >
> {}
export const SendMessage = Binding.Service<SendMessage>("AWS.SQS.SendMessage")

// packages/aws/src/SQS/BindingHttp.ts (abridged)
if (!globalThis.__ALCHEMY_RUNTIME__) {
  yield* bind`${tag}(${queue})`({
    policyStatements: [{ Effect: "Allow", Action: [...actions],
                         Resource: [Output.interpolate`${queue.queueArn}`] }],
  })
}
return Effect.fn(`${options.tag}(${queue.LogicalId})`)(function* (request?: Omit<I, "QueueUrl">) {
  return yield* op({ ...request, QueueUrl: yield* QueueUrl } as I)
})
```

The policy is built from string literals the author typed (`"sqs:SendMessage"`), scoped to the whole queue ARN, guarded by a runtime global, and the request is re-typed with `as I`. Nothing connects the action list to the operation that runs. This is "good enough" IAM, not the inferred least privilege of [§11.2](../../design.md#112-iam-from-effect-rows).

### A Stack checks its Layers at run time

```ts
// packages/alchemy/src/Stack.ts (abridged)
export const build = (options) =>
  Effect.all([Effect.scope, Effect.serviceOption(StateScope), StartStateEarly]).pipe(
    Effect.flatMap(([scope, stateScope, startStateEarly]) => {
      if (options.state == null) return Effect.die(new Error(`Stack "${options.name}" is missing a state store. …`))
      if (options.providers == null) return Effect.die(new Error(`… missing a providers layer. …`))
      /* … */
    }))
```

### A Domain aggregate restricts `R`

`decide` may be an effect, but its requirements are bounded by what the command's middleware provides: the `R` channel used as a capability bound.

```ts
// packages/domain/src/Aggregate.ts
export type Decision<C extends Command.Any> =
  | ReadonlyArray<InstanceOf<C["events"][number]>>
  | InstanceOf<C["rejects"][number]>
  | Effect.Effect<ReadonlyArray<InstanceOf<C["events"][number]>>, InstanceOf<C["rejects"][number]>, Command.ContextOf<C>>
```

```ts
// examples/cloudflare-domain/packages/domain/src/Account/Account.aggregate.ts (abridged)
export class Account extends Domain.Aggregate("Account", {
  id: AccountId,
  state: AccountState,                                  // a Schema.Union value
  initial: { _tag: "Unopened" },
  invariants: {
    NeverOverdrawn: (a) => a._tag !== "Open" || a.balance >= 0,         // runtime predicate
  },
  transitions: {
    AClosedAccountStaysClosed: ({ before, after }) =>
      before._tag !== "Closed" || after._tag === "Closed",
  },
  commands: [OpenAccount, WithdrawMoney /* ... */],
  keyOf: (command) => command.accountId,
  decide: {
    WithdrawMoney: Effect.fn(function* (account, cmd, { now }) {
      const o = yield* authorized(account)              // reads CurrentActor from context
      if (cmd.amount > o.balance)
        return yield* new InsufficientFunds({ balance: o.balance, requested: cmd.amount })
      return [new MoneyWithdrawn({ amount: cmd.amount, balanceAfter: o.balance - cmd.amount })]
    }),
  },
  evolve: { /* ... */ },
}) {}
```

`balance` is a `number` (IEEE double); `NeverOverdrawn` is a closure the verifier must interpret; `decide` may yield any service its middleware provides. In our language the invariant is a type on `state` and `evolve` cannot compile without preserving it ([§11.3](../../design.md#113-domain)).

---

## 17. The problems, in code

Each item is a row of [design.md §1](../../design.md#1-requirements). Two more live elsewhere: one `number` and refinements-as-values on [type-system.md](type-system.md), and the wire crossing on [runtime.md](runtime.md#wire-crossing-loses-library-types-14).

### Equal values, different shapes ([§1.1](../../design.md#11-javascripts-value-model))

`HashMap` is a HAMT class with mutable fields, an edit counter and memoized sizes. Two equal maps can have different trees; `Equal.equals` hides it, but a verifier deciding "same state?" sees the objects.

```ts
// effect/src/internal/hashMap.ts
class HashMapImpl<K, V> {
  _editable: boolean
  _edit: number
  _root: Node<K, V>          // EmptyNode | LeafNode | IndexedNode | CollisionNode | ArrayNode
  _size: number
  [Hash.symbol]() { return Hash.optimize(hashMapSeed ^ this._root.subtreeHash()) }
}
class IndexedNode<K, V> { private _size: number | undefined  /* cached, reset on edit */ }

export const mutate = dual(2, (self, f) => {
  const mutable = beginMutation(self)   // new HashMapImpl(true, _edit + 1, ...)
  f(mutable)                            // in-place edits on nodes owned by this edit
  return endMutation(mutable)           // _editable = false
})
```

Equality is also configurable at run time, and `byReferenceUnsafe` *permanently marks the object*:

```ts
Equal.equals({ a: 1 }, { a: 1 })                    // true (v4: structural by default)
Equal.equals(Equal.byReference(alice), aliceCopy)   // false
new Set([{ a: 1 }, { a: 1 }]).size                  // 2 — native Set ignores Equal
```

### Arity dispatch ([§1.1](../../design.md#11-javascripts-value-model))

`dual` decides the meaning of a call from `arguments.length`, or from `isEffect(args[0])`. A symbolic evaluator must know the argument count and, for the predicate form, the runtime class of an unknown value, before it knows which function it is evaluating.

```ts
HashMap.set(m, k, v)     // data-first: set m
HashMap.set(k, v)        // returns a function
Effect.annotateLogs(eff, "k", "v") vs Effect.annotateLogs("k", "v")   // isEffect(args[0])
```

### Exceptions from library code ([§1.1](../../design.md#11-javascripts-value-model))

```ts
// effect/src/BigDecimal.ts
export const make = (value: bigint, scale: number): BigDecimal => {
  if (!Number.isSafeInteger(scale)) throw new RangeError(`Scale must be a safe integer, got ${scale}`)
  const o = Object.create(BigDecimalProto); o.value = value; o.scale = scale; return o
}
BigDecimal.fromNumberUnsafe(NaN)          // throws RangeError
Brand.make<Int>((n) => Number.isInteger(n) || `Expected ${n} to be an integer`)(3.14)  // throws BrandError
new Person({ id: 1, name: "" })           // Schema.Class constructor throws
```

### Nondeterminism with `R = never` ([§1.1](../../design.md#11-javascripts-value-model))

Clock, Random and Console are References with defaults, so the type says a program needs nothing even when it reads the time or draws a random number. The lint rules `global-date-in-effect` and `global-random-in-effect` catch only the bypasses.

```ts
// effect/src/Random.ts
export const Random: Context.Reference<Random> = random.Random
export const next: Effect.Effect<number> = randomWith((r) => r.nextDoubleUnsafe())

const roll: Effect.Effect<number> = Random.nextIntBetween(1, 6)   // R = never
```

### Open error unions and run-time layer checks ([§1.2](../../design.md#12-typescripts-types))

The provider contract erases each provider's error tags to `{ _tag: string }`; its doc comment says `catchTag` "does not narrow the handler's error". A Stack built without a providers or state Layer dies at run time (above), not at compile time.

### Identity by string and by reference ([§1.3](../../design.md#13-effect-as-a-moving-implementation))

Service keys, Provider keys and resource FQNs are global strings; Layer memoization is object identity, so a factory call produces a second Layer.

```ts
const makeDb = () => Layer.effect(Db, connect)
Layer.merge(Layer.provide(A, makeDb()), Layer.provide(B, makeDb()))   // two connections (sketch)
```

### Schema transformations with user code ([§1.3](../../design.md#13-effect-as-a-moving-implementation))

Decoding runs arbitrary functions, can be effectful, can need services, and defaults are `Effect`s. A model checker must execute or model each one.

```ts
Schema.decodeTo(Sha256Digest, {
  decode: SchemaGetter.transform((s) => createHash("sha256").update(s).digest("hex")),
  encode: SchemaGetter.forbidden(() => "cannot encode"),
})

SchemaGetter.transformEffect((input) => lookupColor(input))   // Effect<T, Issue, R>

// effect/src/Schema.ts
export function withDecodingDefaultKey<S, R>(defaultValue: Effect.Effect<S["Encoded"], SchemaError, R>, ...)
```

### Concurrency the verifier cannot see ([§1.3](../../design.md#13-effect-as-a-moving-implementation))

Fiber start order, batch membership ("requests started together, in the same synchronous run of the fiber") and interruption points are scheduler facts, not program facts. The verifier models only a sequential subset ([open question 12](../../design.md#open-question-12-concurrency-in-the-verifier)).

---

## What we take

- **The three-channel signature** (`A`, `E`, `R`) as `-> A fails E needs R`; services as keys; Layers as handlers with dependencies, built once per graph; `Effect.fn` naming for traces.
- **Defects vs failures** as two different things, with a flat `Cause` for "what went wrong, all of it."
- **Structured concurrency**: children die with parents, finalizers run in reverse, acquisition is uninterruptible, interruption is asynchronous with explicit uninterruptible regions.
- **Schedules as values** (`max`, `min`, `concat`, `modifyDelay` from the failure) and **typed `Enqueue`/`Dequeue` views** as capability splits.
- **Durable steps keyed by name and idempotency key**, compensation, durable sleep: the shape of our long-running effects.
- **`decide` bounded to its middleware's context**: an `R` that says what a handler may touch.

## What we leave

- `dual`'s run-time dispatch, classes with mutable caches, run-time configurable equality, string-keyed global services, Layer identity by reference.
- Nondeterminism hidden behind References with defaults: Clock, Random and locale are effects in the row ([§1.1](../../design.md#11-javascripts-value-model)).
- Throwing constructors (`BigDecimal.make`, `Brand.make`, `Schema.Class`), `toJSON` wire forms, Schema transformations with arbitrary code, refinements that leave the type unchanged.
- Open error unions, run-time "missing layer" deaths, tag uniqueness left to convention.

## Questions for us

1. **References.** Do services with defaults exist at all, or must every effect name Clock/Random and get a default handler at `main`? ([§7.2](../../design.md#72-services-and-handlers))
2. **Interruption.** Is interruptibility a property of a region (effect) or of a type (an `uninterruptible` effect row)? ([§7.5](../../design.md#75-runtime))
3. **Durable steps.** Are activities, durable sleep and compensation library code on our runtime, or language constructs the verifier understands natively? ([open question 15](../../design.md#open-question-15-native-constructs-or-libraries))
4. **Layer identity.** Memoize Layers by content hash instead of reference? Then `makeDb()` twice is one connection.
5. **STM.** Does `Effect.tx` map to a `Tx` effect the verifier treats as one atomic step? ([open question 12](../../design.md#open-question-12-concurrency-in-the-verifier))

---

## Sources

effect v4 guides at `https://effect.website/docs/v4/`, fetched 2026-12-20 as Markdown (`<page>.md`). Every page in the guides sidebar was read in full (110 pages; the `/guides` index page is navigation only). The pages behind this page:

- Getting started: [Onboarding](https://effect.website/docs/v4/onboarding), [Getting Started](https://effect.website/docs/v4/getting-started), [Why Effect](https://effect.website/docs/v4/getting-started/why-effect), [The Effect Type](https://effect.website/docs/v4/getting-started/the-effect-type), [Creating Effects](https://effect.website/docs/v4/getting-started/creating-effects), [Running Effects](https://effect.website/docs/v4/getting-started/running-effects), [Using Generators](https://effect.website/docs/v4/getting-started/using-generators), [Building Pipelines](https://effect.website/docs/v4/getting-started/building-pipelines)
- Errors: [Two Types of Errors](https://effect.website/docs/v4/error-management/two-error-types), [Expected Errors](https://effect.website/docs/v4/error-management/expected-errors), [Unexpected Errors](https://effect.website/docs/v4/error-management/unexpected-errors), [Fallback](https://effect.website/docs/v4/error-management/fallback), [Matching](https://effect.website/docs/v4/error-management/matching), [Retrying](https://effect.website/docs/v4/error-management/retrying), [Timing Out](https://effect.website/docs/v4/error-management/timing-out), [Sandboxing](https://effect.website/docs/v4/error-management/sandboxing), [Error Accumulation](https://effect.website/docs/v4/error-management/error-accumulation), [Error Channel Operations](https://effect.website/docs/v4/error-management/error-channel-operations), [Parallel and Sequential Errors](https://effect.website/docs/v4/error-management/parallel-and-sequential-errors), [Yieldable Errors](https://effect.website/docs/v4/error-management/yieldable-errors)
- Requirements: [Managing Services](https://effect.website/docs/v4/requirements-management/services), [Default Services](https://effect.website/docs/v4/requirements-management/default-services), [Managing Layers](https://effect.website/docs/v4/requirements-management/layers), [Layer Memoization](https://effect.website/docs/v4/requirements-management/layer-memoization)
- Resources: [Introduction](https://effect.website/docs/v4/resource-management/introduction), [Scope](https://effect.website/docs/v4/resource-management/scope)
- Concurrency: [Basic Concurrency](https://effect.website/docs/v4/concurrency/basic-concurrency), [Fibers](https://effect.website/docs/v4/concurrency/fibers), [Deferred](https://effect.website/docs/v4/concurrency/deferred), [Queue](https://effect.website/docs/v4/concurrency/queue), [PubSub](https://effect.website/docs/v4/concurrency/pubsub), [Semaphore](https://effect.website/docs/v4/concurrency/semaphore), [Latch](https://effect.website/docs/v4/concurrency/latch)
- State: [Ref](https://effect.website/docs/v4/state-management/ref), [SynchronizedRef](https://effect.website/docs/v4/state-management/synchronizedref), [SubscriptionRef](https://effect.website/docs/v4/state-management/subscriptionref)
- Scheduling: [Using schedules](https://effect.website/docs/v4/scheduling/using-schedules), [Choosing and combining](https://effect.website/docs/v4/scheduling/choosing-and-combining-schedules), [Cookbook](https://effect.website/docs/v4/scheduling/cookbook), [Cron](https://effect.website/docs/v4/scheduling/cron)
- Streams: [Introduction](https://effect.website/docs/v4/stream/introduction), [Creating](https://effect.website/docs/v4/stream/creating), [Consuming](https://effect.website/docs/v4/stream/consuming-streams), [Operations](https://effect.website/docs/v4/stream/operations), [Error Handling](https://effect.website/docs/v4/stream/error-handling), [Resourceful Streams](https://effect.website/docs/v4/stream/resourceful-streams); Sinks: [Introduction](https://effect.website/docs/v4/sink/introduction), [Creating](https://effect.website/docs/v4/sink/creating), [Operations](https://effect.website/docs/v4/sink/operations), [Leftovers](https://effect.website/docs/v4/sink/leftovers)
- [Configuration](https://effect.website/docs/v4/configuration), [Batching](https://effect.website/docs/v4/batching), [Cache](https://effect.website/docs/v4/caching/cache), [Caching Effects](https://effect.website/docs/v4/caching/caching-effects), [Runtime](https://effect.website/docs/v4/runtime), [TestClock](https://effect.website/docs/v4/testing/testclock)
- Observability: [Logging](https://effect.website/docs/v4/observability/logging), [Metrics](https://effect.website/docs/v4/observability/metrics), [Tracing](https://effect.website/docs/v4/observability/tracing), [Tracking Fibers](https://effect.website/docs/v4/observability/tracking-fibers)
- Platform: [Introduction](https://effect.website/docs/v4/platform/introduction), [FileSystem](https://effect.website/docs/v4/platform/file-system), [Path](https://effect.website/docs/v4/platform/path), [PlatformLogger](https://effect.website/docs/v4/platform/platformlogger), [Runtime](https://effect.website/docs/v4/platform/runtime), [Terminal](https://effect.website/docs/v4/platform/terminal)
- Code style: [Dual APIs](https://effect.website/docs/v4/code-style/dual), [Guidelines](https://effect.website/docs/v4/code-style/guidelines), [Control Flow](https://effect.website/docs/v4/code-style/control-flow), [Do simulation](https://effect.website/docs/v4/code-style/do)
- Data types: [Cause](https://effect.website/docs/v4/data-types/cause), [Exit](https://effect.website/docs/v4/data-types/exit), [BigDecimal](https://effect.website/docs/v4/data-types/bigdecimal), [Duration](https://effect.website/docs/v4/data-types/duration), [Redacted](https://effect.website/docs/v4/data-types/redacted); trait [Equal](https://effect.website/docs/v4/trait/equal)

Installed source, `node_modules/.pnpm/effect@4.2.0/node_modules/effect/` (package.json `"version": "4.2.0"`):

- `src/Effect.ts` (interface, `Variance`, `EffectTypeLambda`, `gen` overloads, `tx`), `src/Context.ts` (`Key`, `Service`, `Reference`, `Context`), `src/Layer.ts` (`Layer`, `MemoMap`), `src/Cause.ts` (`Cause`, `Reason`, `Interrupt`, `YieldableError`), `src/Exit.ts`, `src/Clock.ts`, `src/Random.ts`, `src/Function.ts` (`dual`), `src/internal/hashMap.ts`, `src/BigDecimal.ts`, `src/Brand.ts`, `src/Schema.ts` (`decodeTo`, `withDecodingDefaultKey`), `src/SchemaTransformation.ts`, `src/TxRef.ts`
- `src/workflow/Workflow.ts` (`make`, execution ids, `withCompensation`, `SuspendOnFailure`), `src/workflow/Activity.ts` (`make`, `retry`), `src/workflow/DurableClock.ts` (`sleep`), `src/workflow/WorkflowEngine.ts` (service shape)
- `ai-docs/src/01_effect/01_basics/02_effect-fn.ts`, `ai-docs/src/01_effect/03_services/10_reference.ts`, `ai-docs/src/80_cluster/10_entities.ts`

This repo:

- `packages/aws/src/SQS/Queue.ts`, `SendMessage.ts`, `SendMessageHttp.ts`, `BindingHttp.ts`
- `packages/alchemy/src/Input.ts`, `Binding.ts` (`Service`), `Resource.ts` (constructor, registration), `Provider.ts` (`Provider`, `reconcile`, `ProviderError`), `Stack.ts` (`build`)
- `packages/domain/src/Aggregate.ts` (`Decision`, `decide`), `examples/cloudflare-domain/packages/domain/src/Account/Account.aggregate.ts`, `WithdrawMoney.command.ts`, `Money.ts`
- `pnpm-workspace.yaml` (versions); `AGENTS.md` (Effect workflow engines, `Config` rule)

Not verified: the `makeDb()` double-connection block is a sketch derived from the memoization docs, not run.
