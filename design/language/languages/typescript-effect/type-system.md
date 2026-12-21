# TypeScript + effect: type system

Literal types, unions, narrowing and inference are the part of TypeScript we want; the holes and the erasure are the part we must avoid. On top of them effect builds a second type-level layer: `Effect<A, E, R>` with checked variance, `R` as a set of capabilities, error unions, brands, tagged data and `Schema`'s `Type`/`Encoded` pair ([effect's type-level layer](#effects-type-level-layer)). Type-level computation (mapped, conditional, template-literal and recursive types) is on [metaprogramming.md](metaprogramming.md).

Every TypeScript snippet below is written for `strict: true` (the default since 6.0). Where a behaviour depends on a flag or a version, the heading says so. effect snippets are copied from the v4 docs or `effect@4.2.0` source unless marked **(sketch)**.

---

## Values and data

### Structural typing and excess property checks

Assignability is by shape. The one exception is a *fresh* object literal, which is checked for extra properties. Bind it to a variable first and the check disappears.

```ts
interface Pet { name: string }
class Dog { name = "Rex"; owner = "Sam" }
const p1: Pet = new Dog()                           // ✓ structural

interface Square { color?: string; width?: number }
const s1: Square = { colour: "red", width: 1 }      // ✗ excess property
const opts = { colour: "red", width: 1 }
const s2: Square = opts                              // ✓ typo accepted

const e: {} = 42                                     // ✓ {} = any non-nullish value
```

### Branded and nominal patterns

Type aliases are transparent. Nominality is simulated with a phantom intersection, a `unique symbol`, or a class with a `private`/`#private` member. The brand is a cast at the constructor.

```ts
type UserId = string & { readonly __brand: "UserId" }
const UserId = (s: string): UserId => s as UserId         // the only "proof"

declare const OrderIdBrand: unique symbol
type OrderId = string & { readonly [OrderIdBrand]: true }

class Meters { #m = 0 }                                    // nominal via #private
class Feet   { #m = 0 }
const m: Meters = new Feet()                               // ✗
```

Library brands (`z.$brand`, typia tags) work the same way: see [metaprogramming.md](metaprogramming.md#brands-and-refinements-as-phantom-fields).

---

## Numbers and text

### One `number` ([§1.1](../../design.md#11-javascripts-value-model))

```ts
0.1 + 0.2 === 0.3                 // false
Object.is(-0, 0)                  // false, yet -0 === 0
JSON.stringify(-0)                // "0"
2 ** 53 + 1 === 2 ** 53           // true
1n + 1                            // TypeError: cannot mix BigInt and other types
NaN === NaN                       // false (4.9 made the literal comparison an error)
```

Text is `string` (UTF-16). String *types* are computed with template literal types and the `Uppercase`/`Capitalize` intrinsics; see [metaprogramming.md](metaprogramming.md#template-literal-types-and-intrinsic-string-types-41).

---

## Functions

### Function overloads

Overload signatures are checked in order at call sites. The implementation signature is invisible and only loosely checked against the overloads; inside it, the parameters are the union.

```ts
function len(x: string): number
function len(x: unknown[]): number
function len(x: string | unknown[]) { return x.length }

len(Math.random() > 0.5 ? "a" : [1])   // ✗ no single overload accepts the union
```

### User type guards and assertion functions

A predicate `x is T` narrows both branches ("if and only if"). Nothing checks the body: a wrong predicate is a silent lie.

```ts
function isFish(p: Fish | Bird): p is Fish {
  return (p as Fish).swim !== undefined
}

function assertString(x: unknown): asserts x is string {
  if (typeof x !== "string") throw new TypeError("not a string")
}

function liar(x: unknown): x is number { return true }   // compiles
```

### Inferred predicates (5.5) and aliased conditions (4.4)

Since 5.5 a single-`return` boolean function over a parameter infers its own predicate. Since 4.4 a condition stored in a `const` (or a destructured discriminant) still narrows.

```ts
const birds = countries.map((c) => national.get(c)).filter((b) => b !== undefined)  // Bird[]
const isNumber = (x: unknown) => typeof x === "number"   // (x: unknown) => x is number

function area2(s: Shape) {
  const { kind } = s
  const isCircle = kind === "circle"
  return isCircle ? Math.PI * s.radius ** 2 : s.side ** 2   // both narrow
}
```

### Inference

TypeScript infers locals, return types, generic arguments, contextual parameter types, literal types and (5.5) predicates. Where it fails it falls back to the constraint or to `unknown`, and since 5.4 `NoInfer<T>` blocks a parameter from being an inference site.

```ts
const names = ["a", "b"]
names.forEach((s) => s.toUpperCase())          // s: string (contextual)

declare function pick<C extends string>(all: C[], d: NoInfer<C>): C
pick(["red", "blue"], "green")                 // ✗ without NoInfer, C would widen to include "green"
```

---

## Polymorphism

### `const` type parameters (5.0)

The same inference as `as const` without asking the caller to write it. It only affects literals written at the call site, and a mutable constraint silently disables it.

```ts
declare function names<const T extends { names: readonly string[] }>(x: T): T["names"]
const n = names({ names: ["Alice", "Bob"] })        // readonly ["Alice", "Bob"]

declare function bad<const T extends string[]>(x: T): T
bad(["a", "b"])                                      // string[]: readonly tuple ∉ string[]

const arr = ["a", "b"]
names({ names: arr })                                // string[]: not written in the call
```

### Variance and `in`/`out` annotations (4.7)

Variance is inferred from structure and used as a shortcut when comparing two instantiations of the same generic. Annotations are checked for consistency but do not change structural comparisons — and the 4.7 notes show inference being wrong on circular types.

```ts
interface Producer<out T> { make(): T }
interface Consumer<in T>  { consume(x: T): void }
interface State<in out T> { get(): T; set(x: T): void }

interface Bad<out T> { consume(x: T): void }    // ✗ annotation checked

type Foo<T> = { x: T; f: Bar<T> }
type Bar<U> = (x: Baz<U[]>) => void
type Baz<V> = { value: Foo<V[]> }
declare let f1: Foo<unknown>, f2: Foo<string>
f1 = f2   // "Should be an error but isn't" (4.7 release notes) — fixed by `in out T`
```

There are no type constructors as parameters; effect encodes higher-kinded types by hand ([below](#higher-kinded-types-typelambda), and [metaprogramming.md](metaprogramming.md#higher-kinded-types-by-encoding)).

---

## Unions and literal types

### Literal types

A literal is a type with one value. `const` bindings keep the literal; `let` widens it.

```ts
let a = "GET"            // string
const b = "GET"          // "GET"
type Method = "GET" | "POST"
type Bit = 0 | 1
type Flag = true         // boolean is literally `true | false`

function compare(x: string, y: string): -1 | 0 | 1 {
  return x === y ? 0 : x > y ? 1 : -1
}
```

### `as const`

Object properties widen because they are mutable. `as const` makes every property `readonly` and literal, and arrays become readonly tuples.

```ts
declare function handle(url: string, method: "GET" | "POST"): void

const req = { url: "https://x", method: "GET" }
handle(req.url, req.method)            // ✗ method: string

const req2 = { url: "https://x", method: "GET" } as const
handle(req2.url, req2.method)          // ✓ method: "GET"

const point = [3, 4] as const          // readonly [3, 4]
```

### `satisfies` (4.9)

Checks an expression against a type without widening it to that type. An annotation would lose `green: string`.

```ts
type RGB = [r: number, g: number, b: number]
const palette = {
  red: [255, 0, 0],
  green: "#00ff00",
  bleu: [0, 0, 255],          // ✗ caught: "bleu" not in Colors
} satisfies Record<"red" | "green" | "blue", string | RGB>

palette.green.toUpperCase()   // ✓ still string
```

### Unions, intersections, discriminated unions (ADTs)

A union value supports only what every member supports. A shared literal-typed field makes the union *discriminated*, and checking it narrows the whole object. This is TypeScript's algebraic data type.

```ts
type Shape =
  | { kind: "circle"; radius: number }
  | { kind: "square"; side: number }

function area(s: Shape): number {
  switch (s.kind) {
    case "circle": return Math.PI * s.radius ** 2
    case "square": return s.side ** 2
    default: {
      const never_: never = s        // exhaustiveness: adding a member breaks here
      return never_
    }
  }
}

type Staff = { name: string } & { name: number }   // compiles; Staff["name"] is never
```

### Control-flow narrowing

The checker follows `if`, `switch`, `return`, assignment and loops, and refines each variable's type at each point.

```ts
function pad(p: number | string | null, s: string) {
  if (p === null) return s                    // equality
  if (typeof p === "number") return " ".repeat(p) + s   // typeof
  return p + s                                // p: string (rest of the function)
}

type Fish = { swim(): void }; type Bird = { fly(): void }
const move = (a: Fish | Bird) => ("swim" in a ? a.swim() : a.fly())   // in

const log = (x: Date | string) =>
  x instanceof Date ? x.toUTCString() : x.toUpperCase()                // instanceof

function f(x: string[] | string | null) {
  if (typeof x === "object") x                // string[] | null — typeof null is "object"
}
```

| Narrowing form | Since | Notes |
| --- | --- | --- |
| `typeof`, `===`, `in`, `instanceof`, truthiness | 2.0 | `typeof null === "object"` leaks through |
| `x is T`, `asserts x is T` | 1.6, 3.7 | Unchecked |
| Aliased conditions, destructured discriminants | 4.4, 4.6 | `const` / `readonly` / unmodified params only; bounded depth |
| `in` on unlisted properties | 4.9 | Adds `Record<"k", unknown>` |
| `switch (true)`, `=== true` | 5.3 | |
| Closures after last assignment | 5.4 | |
| Inferred type predicates, `obj[k]` with const `k` | 5.5 | |

---

## Dependent and refinement types

There are none. Types depend on literal *types* (via `const` parameters), never on run-time values. A refinement is a run-time value that leaves the static type unchanged.

### Refinements are values, not types ([§1.2](../../design.md#12-typescripts-types))

```ts
const Amount = Schema.Int.check(Schema.isGreaterThan(0))
type A = typeof Amount.Type     // number — the docs: "the filter does not alter the schema's Type"
const x: A = -5                 // ✓ compiles
```

---

## Ownership and linearity

None. `readonly` is a property modifier, not a capability, and it is not checked across assignment (hole 8 below).

---

## Soundness and holes

The handbook: *"TypeScript's type system allows certain operations that can't be known at compile-time to be safe … it is said to not be 'sound'."* One example each.

```ts
// 1. any — infectious, assignable both ways
const a: any = "x"; const n: number = a; n.toFixed()          // runtime TypeError

// 2. casts — any "more or less specific" target, or through unknown
const u = { id: 1 } as unknown as { id: string }

// 3. non-null assertion
const el = document.getElementById("x")!

// 4. method bivariance (survives strictFunctionTypes for method syntax)
interface Listener { on(e: Event): void }
const l: Listener = { on(e: MouseEvent) { e.clientX } }        // ✓ compiles

// 5. array covariance
const dogs: Dog[] = []; const animals: Animal[] = dogs; animals.push(new Cat())

// 6. index access without noUncheckedIndexedAccess (not in `strict`)
const xs: number[] = []; xs[0].toFixed()                       // runtime TypeError
const rec: Record<string, number> = {}; rec.missing + 1        // NaN

// 7. optional vs undefined (fixed only by exactOptionalPropertyTypes)
type O = { x?: number }; const o: O = { x: undefined }; "x" in o   // true

// 8. readonly is not checked across assignment
const ro: { readonly v: number } = { v: 1 }; const rw: { v: number } = ro; rw.v = 2

// 9. user type guards and assertion functions are unchecked (see above)

// 10. optional/rest parameters interchangeable
const cb: (a: number, b: number) => void = (...xs: number[]) => {}

// 11. void-returning callbacks may return anything
const r: () => void = () => 42

// 12. excess property checks only on fresh literals (see above)

// 13. variance inference can be wrong on circular types (see 4.7 example)

// 14. type ordering affects checking (6.0 notes: "can even cause errors to appear or disappear")
```

| Hole | Flag that closes it | In `strict`? |
| --- | --- | --- |
| implicit `any` | `noImplicitAny` | yes |
| `null`/`undefined` everywhere | `strictNullChecks` | yes |
| function parameter bivariance | `strictFunctionTypes` (not methods) | yes |
| unchecked index access | `noUncheckedIndexedAccess` | no |
| `undefined` as absent | `exactOptionalPropertyTypes` | no |
| `any`, casts, `!`, guards, array covariance, readonly aliasing | none | — |

This repo's own source, counted with `grep`:

| | `as never` | `as any` | `as unknown as` |
| --- | --- | --- | --- |
| `packages/alchemy/src` | 38 | 160 | 51 |
| `packages/domain/src` | 98 | 37 | 153 |

Types are also **erased**: *"Type annotations never change the runtime behavior of your program."* A `Shape` at run time is whatever object arrived; `tsc` emits even when there are type errors unless `noEmitOnError`. Hole 14 (ordering) is covered on [runtime.md](runtime.md#typescript-7-and-the-native-compilers).

---

## effect's type-level layer

effect is written in TypeScript's type language, so everything here is encodings over the features above: phantom fields for variance, conditional types for inference, intersections for brands. Runtime semantics are on [effects.md](effects.md).

### Variance by phantom function types

Each channel is a phantom field typed as a function, which is how TypeScript is told the variance; the `out` annotations on the interface are checked against it.

```ts
// effect/src/Types.ts
export type Covariant<A> = (_: never) => A
export type Contravariant<A> = (_: A) => void
export type Invariant<A> = (_: A) => A

// effect/src/Effect.ts
export interface Effect<out A, out E = never, out R = never> extends Pipeable, Inspectable {
  readonly [TypeId]: Variance<A, E, R>
}
export interface Variance<A, E, R> { _A: Covariant<A>; _E: Covariant<E>; _R: Covariant<R> }
```

| Type | Parameters |
| --- | --- |
| `Effect<A, E, R>`, `Stream<A, E, R>`, `Exit<A, E>`, `Cause<E>` | all `out` |
| `Layer<ROut, E, RIn>` | `in ROut`, `out E`, `out RIn` |
| `Context<Services>` | `in Services` |
| `Context.Service<Id, Shape>`, `Brand<Keys>`, `Optic.Lens<S, A>` | `in out` |
| `TypeMatcher<Input, …>` | `in Input`, `out` filters and result |

Covariance in `E` and `R` is what makes `Effect<A, never, never>` assignable to `Effect<A, NotFound, Db>`: an effect that needs less and fails less fits anywhere.

### Errors and requirements are unions

Sequencing unions `E` and `R`; handling subtracts with `Exclude`.

```ts
declare const validate: Effect.Effect<string, InvalidInput>
declare const loadUser: (id: string) => Effect.Effect<string, UserNotFound>
const program = Effect.gen(function* () {           // Effect<string, InvalidInput | UserNotFound>
  return yield* loadUser(yield* validate)
})

type A = Effect.Success<typeof program>
type E = Effect.Error<typeof program>
type R = Effect.Services<typeof program>
```

### Inference through `Effect.gen`

The generator yields a union of effects; `gen` reads `E` and `R` out of that union with a conditional type. `never` is guarded so an effect that yields nothing has `E = never`.

```ts
// effect/src/Effect.ts
export const gen: {
  <Eff extends Effect<any, any, any>, AEff>(f: () => Generator<Eff, AEff, never>): Effect<
    AEff,
    [Eff] extends [never] ? never : [Eff] extends [Effect<infer _A, infer E, infer _R>] ? E : never,
    [Eff] extends [never] ? never : [Eff] extends [Effect<infer _A, infer _E, infer R>] ? R : never
  >
}
export declare namespace gen { export type Return<A, E = never, R = never> = Generator<Effect<any, E, R>, A, any> }
```

Branches that return different effect types infer a union of effects, not one effect; `Effect.suspend` or the `Unify` machinery collapses them.

```ts
const withoutSuspend = (a: number, b: number) =>       // Effect<never, Error, never> | Effect<number, never, never>
  b === 0 ? Effect.fail(new Error("Cannot divide by zero")) : Effect.succeed(a / b)
const withSuspend = (a: number, b: number) =>          // Effect<number, Error, never>
  Effect.suspend(() => b === 0 ? Effect.fail(new Error("Cannot divide by zero")) : Effect.succeed(a / b))

// effect/src/Effect.ts
export interface EffectUnify<A extends { [Unify.typeSymbol]?: any }> {
  Effect?: () => A[Unify.typeSymbol] extends Effect<infer A0, infer E0, infer R0> | infer _ ? Effect<A0, E0, R0> : never
}
```

The docs also warn that point-free calls lose generics: write `Effect.map((x) => fn(x))`, not `Effect.map(fn)`, because "if a function has overloads, writing it in a tacit style may erase all generics."

### `R` is a capability set

A service key *is* an effect that needs itself; `Context` is contravariant in what it holds, so a context with more services fits a program that needs fewer.

```ts
// effect/src/Context.ts
export interface Key<out Identifier, out Shape> extends Effect<Shape, never, Identifier> { readonly key: string }
export interface Service<in out Identifier, in out Shape> extends Key<Identifier, Shape> {}
export interface Reference<in out Shape> extends Service<never, Shape> { readonly defaultValue: () => Shape }
export interface Context<in Services> { readonly mapUnsafe: ReadonlyMap<string, any> }
```

```ts
const program = Effect.gen(function* () {               // Effect<void, never, Random | Logger>
  const random = yield* Random
  const logger = yield* Logger
  yield* logger.log(String(yield* random.next))
})
program.pipe(Effect.provideService(Random, { next: Effect.succeed(7) }))   // Effect<void, never, Logger>
Effect.runSync(program)                                 // ✗ error 2345: R is not never
```

Three facts follow from the encoding:

| Fact | Consequence |
| --- | --- |
| `Reference<Shape> extends Service<never, Shape>` | Clock, Random, Console, ConfigProvider, log level never appear in `R` |
| The runtime context is `ReadonlyMap<string, any>` | Identity is the key string; two classes with one key are one service |
| `Layer<in ROut, out E, out RIn>` | A Layer that provides more fits where less is needed; missing inputs are type errors only when the Layer reaches `Effect.provide` |

This repo uses `R` as an upper bound on what code may touch: a Domain `decide` handler's effect may require only `Command.ContextOf<C>`, the services its command's middleware provides.

```ts
// packages/domain/src/Aggregate.ts
| Effect.Effect<ReadonlyArray<InstanceOf<C["events"][number]>>, InstanceOf<C["rejects"][number]>, Command.ContextOf<C>>
```

### Tagged errors

`Data.TaggedError` returns a class whose instances are `YieldableError`s: an `Error` that is also an `Effect<never, Self, never>`. `catchTag` narrows by the `_tag` literal and removes it from `E`.

```ts
// effect/src/Data.ts
export const TaggedError: <Tag extends string>(tag: Tag) => new<A extends Record<string, any> = {}>(
  args: Types.VoidIfEmpty<{ readonly [P in keyof A as P extends "_tag" ? never : P]: A[P] }>
) => Cause.YieldableError & { readonly _tag: Tag } & Readonly<A>

// effect/src/Cause.ts
export interface YieldableError extends Error, Pipeable, Inspectable {
  readonly [Effect.TypeId]: Effect.Variance<never, this, never>
}
```

Tag uniqueness is a convention; `Schema.TaggedError` adds a schema so the error can cross a wire.

### Brands

A brand is a phantom record keyed by a unique symbol; `nominal` casts, `make` checks and **throws** `BrandError` (with `option`, `result` and `is` as non-throwing forms).

```ts
// effect/src/Brand.ts
export interface Brand<in out Keys extends string> { readonly [TypeId]: { readonly [K in Keys]: Keys } }
export type Branded<A, Key extends string> = A & Brand<Key>

type UserId = number & Brand.Brand<"UserId">
const UserId = Brand.nominal<UserId>()                  // no runtime check
type Int = number & Brand.Brand<"Int">
const Int = Brand.make<Int>((n) => Number.isInteger(n) || `Expected ${n} to be an integer`)
const PositiveInt = Brand.all(Int, Positive)            // number & Brand<"Int"> & Brand<"Positive">
const bad: Int = 3                                      // ✗ 2322
```

Schema has the same pair: `Schema.String.pipe(Schema.brand("UserId"))` changes the `Type` to `string & Brand<"UserId">`, while a filter (`.check(...)`) leaves the `Type` unchanged ([refinements are values](#refinements-are-values-not-types-12)).

### Tagged data: `Data` classes and `TaggedEnum`

`Data.Class`/`TaggedClass` give classes structural equality and a `_tag`; `Data.TaggedEnum` builds a discriminated union of plain objects with constructors, `$is` and `$match`. Generics need an HKT-style `WithGenerics`.

```ts
class Person extends Data.TaggedClass("Person")<{ name: string }> {}

type RemoteData = Data.TaggedEnum<{
  Loading: {}
  Success: { readonly data: string }
  Failure: { readonly reason: string }
}>
const { $is, $match, Loading, Success } = Data.taggedEnum<RemoteData>()
$match({ Loading: () => "…", Success: ({ data }) => data, Failure: ({ reason }) => reason })

type RemoteDataG<S, F> = Data.TaggedEnum<{ Loading: {}; Success: { data: S }; Failure: { reason: F } }>
interface RemoteDataDefinition extends Data.TaggedEnum.WithGenerics<2> {
  readonly taggedEnum: RemoteDataG<this["A"], this["B"]>
}
```

### `Option`, `Result`, `Exit`

Three tagged unions with the same shape of API. `Option` and `Result` are not `Effect`s but are `Yieldable` inside `Effect.gen`; `Exit` *is* an `Effect`.

| Type | Variants | As an effect |
| --- | --- | --- |
| `Option<A>` | `Some { value }`, `None` | `None` → `Effect<never, NoSuchElementError>` |
| `Result<A, E>` | `Success { success }`, `Failure { failure }` | `Failure<E>` → `Effect<never, E>` |
| `Exit<A, E>` | `Success { value }`, `Failure { cause: Cause<E> }` | a constant effect |

```ts
const program = pipe(fetchNumberValue, Effect.andThen((x) => Effect.fromOption(x > 0 ? Option.some(x) : Option.none())))
// Effect<number, UnknownError | NoSuchElementError, never>   — not Effect<Option<number>, …>
```

### Schema: `Type`, `Encoded` and directional services

A schema is a value with up to four type-level views. A filter never changes `Type`; a brand or a transformation does.

```ts
// effect/src/Schema.ts
export interface Schema<out T> extends Top { readonly "Type": T }
export interface Codec<out T, out E = T, out RD = never, out RE = never> extends Schema<T> {
  readonly "Encoded": E
  readonly "DecodingServices": RD
  readonly "EncodingServices": RE
}

const Person = Schema.Struct({ name: Schema.String, age: Schema.FiniteFromString })
type T = typeof Person.Type                  // { readonly name: string; readonly age: number }
type E = typeof Person.Encoded               // { readonly name: string; readonly age: string }
interface Person extends Schema.Schema.Type<typeof Person> {}   // the docs' faster-to-check form
```

Under the views sits `Bottom`, with fifteen type parameters tracking mutability, optionality and constructor defaults on each side:

```ts
export interface Bottom<out T, out E, out RD, out RE, out Ast extends SchemaAST.AST, out Rebuild extends Top,
  out TypeMakeIn = T, out Iso = T, in out TypeParameters extends ReadonlyArray<Constraint> = readonly [],
  out TypeMake = TypeMakeIn, out TypeMutability extends Mutability = "readonly",
  out TypeOptionality extends Optionality = "required", out TypeConstructorDefault extends ConstructorDefault = "no-default",
  out EncodedMutability extends Mutability = "readonly", out EncodedOptionality extends Optionality = "required"> /* … */
```

Optional keys depend on a compiler flag: with `exactOptionalPropertyTypes` off, `Schema.optionalKey(Schema.String)` types as `name?: string | undefined` but decoding `{ name: undefined }` fails ("there will be a mismatch between the types and the runtime behavior", docs, Introduction). Recursive schemas need a hand-written interface for each side:

```ts
interface Category { readonly name: string; readonly subcategories: ReadonlyArray<Category> }
const Category = Schema.Struct({
  name: Schema.String,
  subcategories: Schema.Array(Schema.suspend((): Schema.Codec<Category> => Category)),
})   // without the annotation: errors 7022, 7024
```

### Higher-kinded types: `TypeLambda`

A type constructor is an interface whose `type` field reads fields that `Kind` fills in by intersection. `Effect` maps its three channels onto `Target`, `Out1` and `Out2`.

```ts
// effect/src/HKT.ts
export interface TypeLambda { readonly In: unknown; readonly Out2: unknown; readonly Out1: unknown; readonly Target: unknown }
export type Kind<F extends TypeLambda, In, Out2, Out1, Target> =
  F extends { readonly type: unknown }
    ? (F & { readonly In: In; readonly Out2: Out2; readonly Out1: Out1; readonly Target: Target })["type"]
    : { readonly F: F; /* variance markers */ }

// effect/src/Effect.ts
export interface EffectTypeLambda extends TypeLambda {
  readonly type: Effect<this["Target"], this["Out1"], this["Out2"]>
}
```

### Structural equality: `Equal` and `Hash`

v4's `Equal.equals` compares plain objects, arrays, `Map`, `Set`, `Date` and `RegExp` structurally by default; classes customize it through two symbols. It is a runtime protocol: the type system does not know which types have it.

```ts
// docs, Equal (abridged)
class Person implements Equal.Equal {
  constructor(readonly id: number, readonly name: string, readonly updatedAt: Date) {}
  [Equal.symbol](that: Equal.Equal) { return that instanceof Person && this.id === that.id && this.name === that.name }
  [Hash.symbol]() { return Hash.hash(this.id) }            // must agree with equality, unchecked
}
Equal.equals({ name: "Alice", age: 30 }, { name: "Alice", age: 30 })   // true
HashSet.make({ a: 1 }, { a: 1 }).pipe(HashSet.size)                    // 1 (sketch)
```

The implementation caches hashes and pairwise results in `WeakMap`s, so "Objects must not be mutated after their first comparison" (source, `Equal.ts`); functions without `Equal` hash randomly and compare by reference. Runtime details are on [runtime.md](runtime.md#hashes-and-equality-are-cached).

### `Match`: exhaustiveness as a type

`Match.type<I>()` threads the remaining cases through a `Matcher` type; `Match.exhaustive` is a type error until the remainder is `never`. The patterns are compiled to runtime predicates.

```ts
const match = Match.type<string | number>().pipe(
  Match.when(Match.number, (n) => `number: ${n}`),
  Match.when(Match.string, (s) => `string: ${s}`),
  Match.exhaustive,                          // removing a branch → error 2345
)
Match.type<Event>().pipe(Match.tag("fetch", "success", () => "Ok!"), /* … */ Match.exhaustive)
```

More on `Match` and the other effect metaprogramming tools is on [metaprogramming.md](metaprogramming.md#7-effects-metaprogramming).

---

## Scorecard

A summary of this page.

| Feature | Rating | Why |
| --- | --- | --- |
| Literal types | **Strong** | String, number, bigint, boolean literals; `as const`, `const` parameters, `satisfies` |
| Unions and narrowing | **Strong** | Discriminated unions, exhaustiveness via `never`, aliased conditions, inferred predicates; narrowing is over shapes and `typeof`, guards are unchecked |
| Inference | **Strong** | Contextual typing, generic arguments, predicates, `NoInfer` |
| Polymorphism | **Good** | Generics, `const` parameters, checked variance annotations; no higher-kinded types |
| Nominal types | **Simulated** | Brands are casts; only `#private` classes are nominal |
| Numbers | **Weak** | One IEEE `number` plus `bigint`, which don't mix |
| Dependent / refinement types | **None** | Refinements are run-time values that leave the type unchanged |
| Ownership / linearity | **None** | `readonly` aliasing is unchecked |
| Soundness | **Unsound by design** | 14 holes above, 6 flags close some of them; types erased |
| Effect signatures (effect) | **Strong** | `A`/`E`/`R` with checked variance, union accumulation, `Exclude` on handling, inference through generators |
| Capabilities in types (effect) | **Partial** | `R` is a set of string-keyed services; References with defaults (Clock, Random) are invisible in it |
| Nominal and refined data (effect) | **Simulated** | `Brand` is a phantom intersection; `make` checks at run time and throws; Schema filters leave `Type` unchanged |
| Higher kinds (effect) | **Encoded** | `TypeLambda` + `Kind` by intersection; works, but every type constructor needs a hand-written lambda |

---

## What we take

- **Literal and union types with flow narrowing**, including aliased conditions and exhaustiveness via `never` — re-specified over canonical runtime tags so narrowing is sound ([§5.5](../../design.md#55-records-rows-unions-literals)).
- **`const` inference by default** for literal-heavy APIs (resource props, routes, IAM actions) — `const` type parameters as the norm, not an opt-in.
- **`satisfies`**: check against a contract without losing the precise type.
- **Variance as an explicit, checked declaration** where structure cannot decide it.
- **TS-grade inference** (contextual typing, generic argument inference, inferred predicates) as the bar for everyday code ([§6.3](../../design.md#63-inference)).
- **effect's channel algebra**: covariant success, failure and requirements; union on sequencing, subtraction on handling; the extractors `Success`/`Error`/`Services` ([§7.1](../../design.md#71-rows)).
- **`R` as an upper bound** on what a handler may touch, as Domain's `decide` uses it.
- **`Type`/`Encoded` as two views of one declaration**, with directional services.
- **Tagged unions with `$match` and `Match.exhaustive`** as the default for data and errors.

## What we leave

- `any`, casts, `!`, unchecked type guards, bivariance, array covariance, `readonly` aliasing, and every hole a flag only partially closes.
- Erasure: in our language types survive to the verifier and refinements survive as proofs.
- Structural-by-default with brands simulated by casts ([open question 8](../../design.md#open-question-8-structural-vs-nominal-types)).
- Variance by phantom function fields, HKTs by intersection, fifteen-parameter `Bottom`: encodings that exist because the host has no kinds or rows.
- Services identified by strings, capabilities hidden behind References, `Equal`/`Hash` as an unchecked runtime protocol.

---

## Sources

TypeScript handbook and reference, read from the source of `https://www.typescriptlang.org/docs/` (repository `microsoft/TypeScript-Website`, branch `v2`, `packages/documentation/copy/en/`), fetched 2026-12-20.

- Read in full: [Everyday Types](https://www.typescriptlang.org/docs/handbook/2/everyday-types.html), [Narrowing](https://www.typescriptlang.org/docs/handbook/2/narrowing.html), [Generics](https://www.typescriptlang.org/docs/handbook/2/generics.html) (incl. variance annotations), [Type Compatibility](https://www.typescriptlang.org/docs/handbook/type-compatibility.html)
- Release notes, sections: [4.4](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-4.html) aliased conditions; [4.7](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-7.html) variance annotations; [4.9](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-9.html) `satisfies`; [5.0](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-5-0.html) `const` type parameters; [5.5](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-5-5.html) inferred type predicates; 4.1 `noUncheckedIndexedAccess`; 6.0 type ordering
- Read as prose only: [The Basics](https://www.typescriptlang.org/docs/handbook/2/basic-types.html), [More on Functions](https://www.typescriptlang.org/docs/handbook/2/functions.html), [Object Types](https://www.typescriptlang.org/docs/handbook/2/objects.html), [Type Inference](https://www.typescriptlang.org/docs/handbook/type-inference.html)
- Release notes 4.0, 4.2, 4.3, 4.6, 4.8, 5.1–5.4, 5.6–5.9: section headings only (used for the narrowing table and `NoInfer`).
- effect v4 guides (all 110 read; section list on [overview.md](assessment.md#sources)). Behind this page: [The Effect Type](https://effect.website/docs/v4/getting-started/the-effect-type), [Creating Effects](https://effect.website/docs/v4/getting-started/creating-effects) (suspend and unification), [Using Generators](https://effect.website/docs/v4/getting-started/using-generators), [Building Pipelines](https://effect.website/docs/v4/getting-started/building-pipelines) (Option/Result as effects), [Guidelines](https://effect.website/docs/v4/code-style/guidelines) (tacit usage), [Managing Services](https://effect.website/docs/v4/requirements-management/services), [Default Services](https://effect.website/docs/v4/requirements-management/default-services), [Expected Errors](https://effect.website/docs/v4/error-management/expected-errors), [Yieldable Errors](https://effect.website/docs/v4/error-management/yieldable-errors), [Branded Types](https://effect.website/docs/v4/code-style/branded-types), [Data](https://effect.website/docs/v4/data-types/data), [Option](https://effect.website/docs/v4/data-types/option), [Result](https://effect.website/docs/v4/data-types/result), [Exit](https://effect.website/docs/v4/data-types/exit), [Equal](https://effect.website/docs/v4/trait/equal), [Hash](https://effect.website/docs/v4/trait/hash), [Pattern Matching](https://effect.website/docs/v4/code-style/pattern-matching), Schema [Introduction](https://effect.website/docs/v4/schema/introduction), [Getting Started](https://effect.website/docs/v4/schema/getting-started), [Filters](https://effect.website/docs/v4/schema/filters), [Advanced Usage](https://effect.website/docs/v4/schema/advanced-usage) (brands, recursion), [Classes](https://effect.website/docs/v4/schema/classes)
- effect source, `effect@4.2.0/src/`: `Types.ts` (`Covariant`, `Contravariant`, `Invariant`), `Effect.ts` (`Effect`, `Variance`, `EffectUnify`, `EffectTypeLambda`, `gen`), `Context.ts` (`Key`, `Service`, `Reference`, `Context`), `Layer.ts`, `Data.ts` (`TaggedError`), `Cause.ts` (`YieldableError`), `Brand.ts`, `Schema.ts` (`Bottom`, `Schema`, `Codec`), `HKT.ts`, `Equal.ts`, `Hash.ts`, `Match.ts` (`Matcher`, `TypeMatcher`)
- This repo: `packages/alchemy/src`, `packages/domain/src` (cast counts via `grep`); `packages/domain/src/Aggregate.ts` (`Decision`)
- Not verified: the `HashSet.make(...).pipe(HashSet.size)` line and the `RemoteDataG` alias are sketches (the docs' version reuses one generic `RemoteData`).
