# TypeScript + effect

> TypeScript is JavaScript with a structural, erased type system whose type language (literal, union, mapped, conditional and template-literal types) is expressive enough to compute types from values. effect v4 is a library that uses that type language to put every program's success, failure and dependencies into one type, `Effect<A, E, R>`, and builds services, resources, concurrency and codecs on top.

TypeScript: Microsoft · first release 2012 · stable 7.0 (Go port, 2026-07-08), 7.1 at RC (2026-12-04); this repo pins `7.1.0-beta` and type-checks with `tsrs` · compiles to JavaScript for Node, Bun, Deno, browsers, Workers · mature, ubiquitous. effect: the Effect maintainers · v4, `effect@4.2.0` installed here · a library, not a language; `effect/workflow` and `effect/cluster` are marked unstable.

Snippets are **(real)** when copied or lightly abridged from the cited source, **(sketch)** when written for this page from documented APIs. Nothing here was compiled or run.

---

## The pitch in one program

```ts
// (sketch) from the effect v4 forms in ai-docs/src/01_effect (Context.Service, Schema.TaggedError, Effect.fn)
import { Context, Effect, Layer, Schema } from "effect"

class UserNotFound extends Schema.TaggedError<UserNotFound>()("UserNotFound", { id: Schema.String }) {}
class Declined extends Schema.TaggedError<Declined>()("Declined", { reason: Schema.String }) {}

class Users extends Context.Service<Users, {
  readonly find: (id: string) => Effect.Effect<{ id: string; plan: "free" | "pro" }, UserNotFound>
}>()("app/Users") {}

class Payments extends Context.Service<Payments, {
  readonly charge: (cents: number) => Effect.Effect<string, Declined>
}>()("app/Payments") {}

const upgrade = Effect.fn("upgrade")(function* (id: string) {
  const users = yield* Users                        // R gains Users
  const user = yield* users.find(id)                // E gains UserNotFound
  if (user.plan === "pro") return "already pro"     // plan: "free" | "pro", narrowed by ===
  return yield* (yield* Payments).charge(900)       // R gains Payments, E gains Declined
})
// upgrade: (id: string) => Effect<string, UserNotFound | Declined, Users | Payments>

const handled = upgrade("u1").pipe(
  Effect.catchTag("Declined", (e) => Effect.succeed(`declined: ${e.reason}`)),
)                                                   // Effect<string, UserNotFound, Users | Payments>

Effect.runPromise(handled)                          // ✗ 2345: R must be never; Users and Payments are missing

const Live = Layer.mergeAll(
  Layer.succeed(Users, { find: (id) => Effect.succeed({ id, plan: "free" as const }) }),
  Layer.succeed(Payments, { charge: (c) => Effect.succeed(`receipt-${c}`) }),
)
Effect.runPromise(handled.pipe(Effect.provide(Live)))   // ✓ Promise<string>, can reject with UserNotFound
```

No annotation in `upgrade` mentions an error or a dependency, yet its type lists exactly the two failures it can produce and the two services it needs, inferred from the `yield*`s. `catchTag` removes one error by its literal `_tag`; `provide` removes the services; running before both are gone is a compile error. The language underneath contributed literal types (`"free" | "pro"`), narrowing and generic inference; the library contributed the three channels. Doing this elsewhere needs an effect system in the compiler (Koka, Flix) or a ZIO-style library in a language with higher-kinded types.

---

## What makes it different

### A value can be its own type

A literal like `"GET"` is a type with one value; `as const`, `const` type parameters and `satisfies` keep those literals instead of widening them to `string`.

```ts
// (real) TypeScript handbook, Everyday Types; 4.9 and 5.0 release notes
let a = "GET"                                   // string
const b = "GET"                                 // "GET"
const point = [3, 4] as const                   // readonly [3, 4]

declare function names<const T extends { names: readonly string[] }>(x: T): T["names"]
const n = names({ names: ["Alice", "Bob"] })    // readonly ["Alice", "Bob"]

const palette = {
  red: [255, 0, 0],
  green: "#00ff00",
  bleu: [0, 0, 255],                            // ✗ caught: "bleu" not in "red" | "green" | "blue"
} satisfies Record<"red" | "green" | "blue", string | [number, number, number]>
palette.green.toUpperCase()                     // ✓ still string, not string | RGB
```

The checker kept the precise type and still checked it against the wider contract.

### Unions are algebraic data types, and control flow narrows them

A union whose members share a literal field (a *discriminant*) is a sum type; `if`, `switch`, `in`, `typeof` and stored conditions refine a variable's type at each point.

```ts
// (real) TypeScript handbook, Narrowing (abridged)
type Shape =
  | { kind: "circle"; radius: number }
  | { kind: "square"; side: number }

function area(s: Shape): number {
  switch (s.kind) {
    case "circle": return Math.PI * s.radius ** 2     // s: { kind: "circle"; radius: number }
    case "square": return s.side ** 2
    default: {
      const never_: never = s                         // adding a member makes this line an error
      return never_
    }
  }
}
```

Add `| { kind: "triangle"; base: number }` and the `never` assignment fails with "Type '{ kind: "triangle"; … }' is not assignable to type 'never'" (2322).

### The type language is a programming language

Mapped types iterate keys, conditional types branch on assignability (`infer` binds pattern variables), template-literal types build and parse strings. Together they run programs during type-checking.

```ts
// (sketch) metaprogramming.md, "Type-level programming: a route parser"
type ParamNames<S extends string> =
  S extends `${string}:${infer P}/${infer Rest}` ? P | ParamNames<`/${Rest}`>
  : S extends `${string}:${infer P}` ? P
  : never
type Params<S extends string> = { [K in ParamNames<S>]: string }

declare function route<const S extends string>(path: S, handler: (p: Params<S>) => Response): void

route("/users/:id/posts/:postId", (p) => new Response(p.postId))   // p: { id: string; postId: string }
route("/users/:id", (p) => new Response(p.name))                    // ✗ Property 'name' does not exist
```

Hono types its router this way, Kysely parses `"p.first_name as name"`, ArkType runs a shift-reduce parser in the checker ([metaprogramming](metaprogramming.md#1-type-level-computation)). The budget is a heuristic: 100 levels of instantiation, 1,000 tail-recursive steps.

### Structural, unsound by design, and erased

Assignability is by shape; `any`, casts and `!` switch the checker off; types vanish at run time. This is what surprises newcomers from ML-family languages.

```ts
// (real) type-system.md, "Soundness and holes"
class Dog { name = "Rex"; owner = "Sam" }
const p: { name: string } = new Dog()                    // ✓ structural
const u = { id: 1 } as unknown as { id: string }         // ✓ compiles
const xs: number[] = []; xs[0].toFixed()                 // ✓ compiles; TypeError at run time
type UserId = string & { readonly __brand: "UserId" }    // nominality is simulated
const id = "u1" as UserId                                // …and proved by a cast
```

The handbook says it outright: the type system "is said to not be 'sound'", and "type annotations never change the runtime behavior of your program". 14 holes are catalogued on [type-system](type-system.md#soundness-and-holes).

### JSX is a typed tree literal

`.tsx` files accept XML-like expressions that lower to calls to a factory the library chooses (`jsxImportSource`); the checker looks up lowercase tags in `JSX.IntrinsicElements` and uppercase tags as components whose first parameter is the props type.

```tsx
// (real) TypeScript handbook, JSX (abridged)
declare namespace JSX {
  interface IntrinsicElements { foo: { required: string; opt?: number } }
  interface Element {}
}
<foo required="x" />            // ✓
<foo required={0} />            // ✗ Type 'number' is not assignable to type 'string'

const card = <ul className="list"><li>{name}</li></ul>   // React: card is JSX.Element
const wrong = <ul><div /></ul>                            // ✓ compiles: children is ReactNode
```

Attributes are checked; the resulting tree is not. Every element has the single type `JSX.Element`, which the handbook calls "a black box" ([metaprogramming](metaprogramming.md#jsx-typing)).

### `Effect<A, E, R>`: failures and dependencies in the type, generators for control flow

An `Effect` is a lazy description of a computation that succeeds with `A`, fails with `E` or needs services `R`. All three are covariant, so sequencing unions them and handlers subtract. `Effect.gen` and `Effect.fn` turn JavaScript generators into do-notation: `yield*` runs an effect and returns its value.

```ts
// (real) effect v4 docs, The Effect Type / Expected Errors (abridged)
declare const getUser: (id: string) => Effect.Effect<User, NotFound, Db>
declare const charge: (u: User) => Effect.Effect<Receipt, Declined, Payments>

const checkout = Effect.fn("checkout")(function* (id: string) {
  const user = yield* getUser(id)
  if (user.frozen) return yield* new Frozen()     // a tagged error is itself a failing effect
  return yield* charge(user)
})   // (id: string) => Effect<Receipt, NotFound | Frozen | Declined, Db | Payments>

checkout("u1").pipe(Effect.catchTags({ NotFound: () => Effect.succeed(guestReceipt) }))
// E is now Frozen | Declined
```

Defects (bugs, thrown exceptions) are tracked at run time in a `Cause` but kept out of `E`. `Effect.fn("checkout")` also opens a tracing span named `checkout`.

### Services are typed keys; Layers build them

A service is a class whose instances are never made: the class is a key, and `yield*` on it adds it to `R`. A `Layer<ROut, E, RIn>` is a constructor for services, so a service's own dependencies appear where it is built, not in its methods. Layers are memoized once per dependency graph.

```ts
// (real) effect v4 docs, Managing Layers (abridged)
class Config extends Context.Service<Config, { readonly level: string }>()("app/Config") {}
class Logger extends Context.Service<Logger, { readonly log: (m: string) => Effect.Effect<void> }>()("app/Logger") {}

const LoggerLive = Layer.effect(Logger, Effect.gen(function* () {   // Layer<Logger, never, Config>
  const config = yield* Config
  return { log: (m: string) => Effect.log(`[${config.level}] ${m}`) }
}))
const MainLive = LoggerLive.pipe(Layer.provide(Layer.succeed(Config, { level: "info" })))  // Layer<Logger>
```

The compiler checks that the graph is complete when it reaches `Effect.provide`. What it does not see: Clock, Random and Console are *References* (services with defaults) and never appear in `R` ([effects](effects.md#default-services)).

### Resources have scopes, and fibers are structured

Every effect runs on a *fiber* (a lightweight thread inside the runtime). Children are interrupted when their parent ends; finalizers run in reverse order when a `Scope` closes, receiving the `Exit` so they can roll back.

```ts
// (real) effect v4 docs, Scope (abridged)
const createBucket = Effect.gen(function* () {
  const { createBucket, deleteBucket } = yield* S3
  return yield* Effect.acquireRelease(createBucket, (bucket, exit) =>
    Exit.isFailure(exit) ? deleteBucket(bucket) : Effect.void)      // Effect<Bucket, S3Error, S3 | Scope>
})
const make = Effect.scoped(Effect.gen(function* () {               // Scope removed from R
  const bucket = yield* createBucket
  const index = yield* createIndex
  return yield* createEntry(bucket, index)       // fails → index deleted, then bucket
}))

Effect.forEach(todos, notifyOwner, { concurrency: 4 })   // one failure interrupts the siblings
```

Acquisition is uninterruptible, release always runs once acquisition succeeded, and `Scope` in `R` stops the program from running without a scope. It does not stop the bucket from escaping it ([memory](memory.md#effect-r-is-a-capability-set-not-a-linear-one)).

### One Schema, many interpreters

A `Schema` is a value carrying a static type (`Type`), a wire type (`Encoded`) and a reflected AST. Decoders, encoders, guards, JSON Schema, property-test generators and equivalences are all derived from it.

```ts
// (real) effect v4 docs, Schema Getting Started / JSON Schema (abridged)
const Person = Schema.Struct({ name: Schema.String, since: Schema.DateFromString })
type Person  = typeof Person.Type        // { readonly name: string; readonly since: Date }
type Wire    = typeof Person.Encoded     // { readonly name: string; readonly since: string }

Schema.decodeUnknownSync(Person)({ name: "Ada", since: "2020-01-01" })   // since: Date

const Username = Schema.String.check(Schema.isMinLength(3), Schema.isMaxLength(20))
Schema.toJsonSchemaDocument(Username).schema   // { type: "string", minLength: 2, maxLength: 20 }
```

The check runs at decode time; it does not change the static type (`typeof Username.Type` is `string`), and the JSON Schema says `minLength: 2` because JavaScript and JSON Schema count string length differently ([metaprogramming](metaprogramming.md#one-declaration-many-interpreters)).

---

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| Precise types with almost no annotations | Literal types, contextual typing, generic inference, inferred predicates | Inference can widen or fail silently to `unknown`/`any`; error messages become instantiation traces |
| Types computed from your data, routes, SQL and schemas | Mapped, conditional, template-literal and recursive types | A second, value-less language with depth budgets instead of termination; slow checks |
| Every npm package and every JavaScript host | Types are erased; output is plain ESM | No run-time types; 14 soundness holes; one IEEE `number` |
| Failures and dependencies visible in every signature | `Effect<A, E, R>` with variance encoded in phantom fields | Everything is wrapped in an `Effect`; library-sized learning curve; `R` hides Clock/Random |
| Dependency injection checked at compile time | Services as keys, Layers as constructors | Service identity is a string; Layer memoization is by object reference |
| Leak-free resource handling and cancellation | Scopes, finalizers with `Exit`, structured fibers | An interpreter loop per fiber; `try/finally` inside `Effect.gen` does not run on failure |
| Codecs, validators and JSON Schema from one declaration | Schema's reflected AST | Refinements leave the static type unchanged; opaque types need an annotation per interpreter |

## Where it falls short

- Unsound by design: `any`, casts, `!`, unchecked type guards and array covariance all compile ([type-system](type-system.md#soundness-and-holes)).
- Refinements are run-time values, not types: `Schema.Int.check(isGreaterThan(0))` still types as `number` ([type-system](type-system.md#refinements-are-values-not-types-12)).
- Type-level programs have no values, no tests and a budget of 100 levels / 1,000 tail steps ([metaprogramming](metaprogramming.md#limits-from-the-checker-source)).
- `R = never` can still read the clock or a random number, because those are References with defaults ([effects](effects.md#nondeterminism-with-r--never-11)).
- `finally` and `using` inside `Effect.gen` are skipped when a yielded effect fails (read from source) ([memory](memory.md#a-trap-tryfinally-and-using-inside-effectgen)).
- Effect discipline is partly enforced by a hundred lint rules, with hundreds of suppressions in this repo ([tooling](tooling.md#lint-rules-as-a-second-effect-system)).
- Services and Layers are identified by strings and object references, so two keys with one name are one service and a factory call is a second Layer ([effects](effects.md#identity-by-string-and-by-reference-13)).

---

## Try reading this

A small service in the shape this repo writes: a typed client over `fetch`, decoded with Schema, retried on transient errors, and tested with a fake Layer.

```ts
// (sketch) from documented effect v4 APIs (Context.Service, Layer.effect, Schema, Schedule, @effect/vitest)
import { Config, Context, Effect, Layer, Schedule, Schema } from "effect"
import { assert, it } from "@effect/vitest"

export class Forecast extends Schema.Class<Forecast>("weather/Forecast")({
  city: Schema.NonEmptyString,
  celsius: Schema.Finite,
  conditions: Schema.Literals(["sun", "cloud", "rain"]),
}) {}

export class WeatherUnavailable extends Schema.TaggedError<WeatherUnavailable>()("WeatherUnavailable", {
  status: Schema.Int,
}) {}

export class Weather extends Context.Service<Weather, {
  readonly today: (city: string) => Effect.Effect<Forecast, WeatherUnavailable | Schema.SchemaError>
}>()("weather/Weather") {}

const decodeForecast = Schema.decodeUnknownEffect(Forecast)

export const WeatherLive = Layer.effect(Weather, Effect.gen(function* () {
  const baseUrl = yield* Config.String("WEATHER_URL")          // read once, at Layer build
  const today = Effect.fn("Weather.today")(function* (city: string) {
    const res = yield* Effect.tryPromise({
      try: () => fetch(`${baseUrl}/today?city=${encodeURIComponent(city)}`),
      catch: () => new WeatherUnavailable({ status: 0 }),
    })
    if (!res.ok) return yield* new WeatherUnavailable({ status: res.status })
    const body = yield* Effect.tryPromise({ try: () => res.json(), catch: () => new WeatherUnavailable({ status: res.status }) })
    return yield* decodeForecast(body)
  }, Effect.retry({
    schedule: Schedule.exponential("200 millis"),
    times: 3,
    while: (e) => e._tag === "WeatherUnavailable" && e.status >= 500,
  }))
  return { today }
}))                                                             // Layer<Weather, ConfigError>

export const umbrella = Effect.fn("umbrella")(function* (city: string) {
  const weather = yield* Weather
  const f = yield* weather.today(city)
  return f.conditions === "rain" ? `Take one in ${f.city}` : "No umbrella"
})

const WeatherTest = Layer.succeed(Weather, {
  today: (city) => Effect.succeed(new Forecast({ city, celsius: 9, conditions: "rain" })),
})

it.effect("suggests an umbrella when it rains", () =>
  Effect.gen(function* () {
    assert.strictEqual(yield* umbrella("Oslo"), "Take one in Oslo")
  }).pipe(Effect.provide(WeatherTest)))
```

---

## Where to go next

| Page | Answers |
| --- | --- |
| [syntax](syntax.md) | Every construct of TypeScript's syntax, value-level and type-level, and effect's idioms, with code |
| [assessment](assessment.md) | The research verdict: status, core ideas, what to take and leave, open questions, all sources |
| [type-system](type-system.md) | Structural typing, literals, unions and narrowing, inference, variance, the soundness holes; effect's variance encoding, `R` as capabilities, brands, `Data`, Schema's `Type`/`Encoded`, HKTs |
| [metaprogramming](metaprogramming.md) | Mapped/conditional/template-literal types as a language, derived types, decorators, transformers and macros, reflection, JSX and DSLs; Schema's AST and interpreters, `pipe`, generators, optics, `Match` |
| [effects](effects.md) | `Effect<A, E, R>`, errors and `Cause`, fibers, scopes, services, Layers, schedules, streams, state and STM, config, batching, observability, workflows; how Alchemy uses them |
| [runtime](runtime.md) | TypeScript 6/7 and `tsrs`, type ordering; effect's fiber loop and scheduler, HAMTs and cached hashes, tree shaking, what crosses a wire |
| [memory](memory.md) | V8/JSC heaps and GC, aliasing and `readonly`, the absence of linearity, closures, `using` vs `Scope`, reference-counted Layers, concurrency |
| [tooling](tooling.md) | `tsc`/`tsgo`/`tsrs`, the effect language service and lint rules, debugger, this repo's own tools |
