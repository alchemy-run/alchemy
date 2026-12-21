# TypeScript + effect: metaprogramming

TypeScript has the richest *practical* type-level language of any mainstream language, and almost no metaprogramming of values: the compiler never runs user code, and types are erased before run time. The ecosystem fills the gap from three sides: libraries that compute types from values (zod, Drizzle, tRPC), build tools that run code or rewrite the AST (decorators, ts-patch transformers, Bun macros), and transformers that reify types into run-time data (typia, Deepkit). effect is the library side taken furthest: `Schema` is a run-time type representation with a dozen interpreters, generators are its do-notation, and optics and `Match` are derived from types ([§7](#7-effects-metaprogramming)). Basic type features and soundness holes are on [type-system.md](type-system.md).

Versions: `typescript@6.0.3` (limits read from its checker source), `typescript@7.1.0-beta` (Go), and the libraries as installed in this repo (`hono@4.13.27`, `kysely@0.29.6`, `drizzle-orm@1.0.0-rc.5`, `arktype@2.2.8`, `type-fest@5.8.0`, `zod@4.5.4`, `effect@4.2.0`). Code copied from a library's `.d.ts` or docs says so; code marked **(sketch)** was written for this page and not compiled (no `tsc` was run).

| Stage | What runs | Who provides it |
| --- | --- | --- |
| Type-check | Type-level functions (conditional, mapped, template-literal types) | The checker; no user code |
| Build | Decorator *syntax* lowering, AST transformers, bundle-time macros, codegen | ts-patch / ttsc, Babel, Bun, unplugin, generators |
| Run | Decorators, `Proxy`, `Reflect`, `Function.prototype.toString`, reified schemas | JavaScript; libraries |

The three never share one definition: a type-level parser, the run-time parser, and the macro that would connect them are three programs.

---

## 1. Type-level computation

### Mapped types, modifiers, key remapping

A mapped type iterates a key union. `+`/`-` add or remove `readonly` and `?`. `as` (4.1) renames keys; mapping a key to `never` drops it. Mapping over `keyof T` is *homomorphic*: it copies modifiers.

```ts
type Mutable<T>  = { -readonly [K in keyof T]: T[K] }
type Concrete<T> = { [K in keyof T]-?: T[K] }
type Getters<T>  = { [K in keyof T as `get${Capitalize<K & string>}`]: () => T[K] }
type DropKind<T> = { [K in keyof T as Exclude<K, "kind">]: T[K] }

// mapping over a union of objects, keyed by a field of each: one handler per variant
type Handlers<E extends { kind: string }> = { [X in E as X["kind"]]: (e: X) => void }
type H = Handlers<{ kind: "sq"; x: number } | { kind: "circ"; r: number }>
// { sq: (e: { kind: "sq"; x: number }) => void; circ: (e: ...) => void }
```

### Key remapping as a row function

`as` renames, filters (map to `never`) and groups keys. Drizzle derives an insert type by computing which columns are required (copied from `drizzle-orm/table.d.ts` and `operations.d.ts`, abridged):

```ts
type RequiredKeyOnly<TKey extends string, T extends Column> =
  T['_']['notNull'] extends true ? (T['_']['hasDefault'] extends false ? TKey : never) : never

type InferModelFromColumns<TColumns extends Columns, TInferMode extends 'select' | 'insert'> =
  Simplify<TInferMode extends 'insert'
    ? { [Key in keyof TColumns & string as RequiredKeyOnly<Key, TColumns[Key]>]: GetColumnData<TColumns[Key], 'query'> }
    & { [Key in keyof TColumns & string as OptionalKeyOnly<Key, TColumns[Key]>]?: GetColumnData<TColumns[Key], 'query'> | undefined }
    : { [Key in keyof TColumns & string]: GetColumnData<TColumns[Key], 'query'> }>
```

Two mapped types intersected and then flattened by `Simplify` is the standard idiom for "some keys required, some optional", because one mapped type can't vary `?` per key.

### Filtering by value type (sketch)

```ts
type KeysOfType<T, V> = { [K in keyof T]-?: T[K] extends V ? K : never }[keyof T]
type PickByValue<T, V> = Pick<T, KeysOfType<T, V>>

type Model = { id: string; age: number; name: string; tags?: string[] }
type Strs = PickByValue<Model, string>            // { id: string; name: string }
```

### Conditional types: `if`, `match`, `infer`, and accidental `map`

`T extends U ? X : Y` is a type-level `if` on assignability. `infer` binds a pattern variable; since 4.7 it can carry a constraint.

```ts
type ElementOf<T>  = T extends readonly (infer A)[] ? A : never
type Ret<F>        = F extends (...a: never[]) => infer R ? R : never
type FirstStr<T>   = T extends [infer S extends string, ...unknown[]] ? S : never

type R = Ret<typeof overloaded>             // last overload only; no overload resolution
```

A conditional on a naked type parameter distributes over a union, so `T extends X ? A : B` doubles as `filter`/`map` over union members; `[T]` turns that off. The same rule causes the classic surprises:

```ts
type ToArray<T>    = T extends any ? T[] : never
type A1 = ToArray<string | number>          // string[] | number[]
type ToArrayN<T>   = [T] extends [any] ? T[] : never
type A2 = ToArrayN<string | number>         // (string | number)[]

type NonNull<T>  = T extends null | undefined ? never : T      // filter: distributes
type IsString<T> = T extends string ? true : false
type A = IsString<string | number>     // boolean — distributed, not false
type B = IsString<never>               // never  — empty union, zero iterations
type C = IsString<any>                 // boolean — any takes both branches
type IsStringStrict<T> = [T] extends [string] ? true : false   // the standard fix
```

### Template literal types and intrinsic string types (4.1)

String types computed by concatenation; unions in a hole are cross-multiplied; `infer` in a template deconstructs strings. `Uppercase`/`Lowercase`/`Capitalize`/`Uncapitalize` are compiler intrinsics that call JavaScript's `toUpperCase` etc. — **not locale-aware**, and splitting is by UTF-16 code unit before 7.0 and by code point in 7.0.

```ts
type Lang = "en" | "ja"
type Id = `${Lang}_${"title" | "body"}_id`    // 4 literals

type QueueArn = `arn:${Partition}:sqs:${RegionID}:${AccountID}:${QueueName}`  // packages/aws/src/SQS/Queue.ts

type Watch<T> = {
  on<K extends string & keyof T>(ev: `${K}Changed`, cb: (v: T[K]) => void): void
}
declare const p: { name: string; age: number } & Watch<{ name: string; age: number }>
p.on("ageChanged", (v) => v + 1)              // v: number
p.on("agee", () => {})                        // ✗
```

### Template literal types as a parser

`infer` inside a template literal type splits a string at a literal delimiter, so string grammars can be parsed during type-checking. Hono's router types each route's params this way (copied from `hono/dist/types/types.d.ts`):

```ts
type ParamKey<Component> = Component extends `:${infer NameWithPattern}`
  ? NameWithPattern extends `${infer Name}{${infer Rest}`
    ? Rest extends `${infer _Pattern}?` ? `${Name}?` : Name
    : NameWithPattern
  : never
export type ParamKeys<Path> = Path extends `${infer Component}/${infer Rest}`
  ? ParamKey<Component> | ParamKeys<Rest>
  : ParamKey<Path>
export type ParamKeyToRecord<T extends string> = T extends `${infer R}?`
  ? Record<R, string | undefined>
  : { [K in T]: string }

// app.get("/posts/:id{[0-9]+}/comments/:cid?", (c) => c.req.param())
//   → { id: string } & { cid: string | undefined }
```

The `{[0-9]+}` regex is parsed out and discarded: the type says `string`, not "digits".

### Type-level programming: a route parser

Together, template literals, `infer`, recursion and key remapping give a parser that runs in the checker.

```ts
type ParamNames<S extends string> =
  S extends `${string}:${infer P}/${infer Rest}` ? P | ParamNames<`/${Rest}`>
  : S extends `${string}:${infer P}` ? P
  : never

type Params<S extends string> = { [K in ParamNames<S>]: string }

declare function route<const S extends string>(
  path: S,
  handler: (params: Params<S>) => Response,
): void

route("/users/:id/posts/:postId", (p) => new Response(p.postId))   // p: { id: string; postId: string }
route("/users/:id", (p) => new Response(p.name))                    // ✗ no "name"
```

It works, but it is a second language: no values, no tests, no termination guarantee, errors read as instantiation traces, and the result is erased before run time. Our requirement is the same computation as an ordinary total function ([§6.2](../../design.md#62-type-level-computation)):

```
fn params(path: Text) -> Row = path.split("/").filter(startsWith(":")).map(drop(1)).toRow(Text)
fn route<const p: Text>(path: p, handler: Record(params(p)) -> Response)
```

### `infer … extends` parses literals back to numbers (4.8)

A constrained `infer` in a template converts the matched text to a number, bigint or boolean literal, but only when printing it back gives the same text (the release notes' round-trip rule).

```ts
type SomeNum   = "100"  extends `${infer U extends number}` ? U : never   // 100
type JustNum   = "1.0"  extends `${infer T extends number}` ? T : never   // number: String(1.0) is "1"
type Port<S>   = S extends `${string}:${infer P extends number}` ? P : never
type P = Port<"localhost:8080">                                           // 8080
```

### Recursive types

Type aliases can recurse through object members, and since 4.1 directly in conditional branches. Deep recursion fails with *"Type instantiation is excessively deep and possibly infinite"*. 4.5 eliminates tail calls in conditional branches, so an accumulator style goes much further.

```ts
type Json = string | number | boolean | null | Json[] | { [k: string]: Json }

type TrimLeft<S extends string> = S extends ` ${infer R}` ? TrimLeft<R> : S   // tail-recursive

type Chars<S>         = S extends `${infer C}${infer R}` ? C | Chars<R> : never     // not tail
type CharsAcc<S, Acc> = S extends `${infer C}${infer R}` ? CharsAcc<R, C | Acc> : Acc  // tail

type InfiniteBox<T> = { item: InfiniteBox<T> }
type Unpack<T> = T extends { item: infer U } ? Unpack<U> : T
type X = Unpack<InfiniteBox<number>>   // ✗ excessively deep
```

Recursion walks nested structures. A `Paths<T>` that yields dotted paths and a `Get<T, P>` that follows one (sketch):

```ts
type Paths<T, D extends unknown[] = []> =
  D["length"] extends 5 ? never :
  T extends readonly (infer E)[] ? `${number}` | `${number}.${Paths<E, [...D, 0]>}` :
  T extends object ? { [K in keyof T & string]: K | `${K}.${Paths<T[K], [...D, 0]>}` }[keyof T & string] :
  never

type Get<T, P> =
  P extends `${infer H}.${infer R}` ? (H extends keyof T ? Get<T[H], R> : T extends readonly (infer E)[] ? Get<E, R> : never)
  : P extends keyof T ? T[P] : T extends readonly (infer E)[] ? E : never

type Cfg = { db: { host: string; ports: number[] } }
type P = Paths<Cfg>                 // "db" | "db.host" | "db.ports" | `db.ports.${number}`
type H = Get<Cfg, "db.ports.0">     // number
```

The depth counter is a tuple because the type system has no numbers to decrement. type-fest's `Paths` takes the same approach with `maxRecursionDepth`, defaulting to **5** (`type-fest/source/paths.d.ts`).

### Variadic tuples (4.0)

Generic spreads anywhere in a tuple type let one signature cover every arity. Typed `pipe`, `curry` and argument-list surgery follow (the release notes' `tail`, then a sketch):

```ts
function tail<T extends any[]>(arr: readonly [any, ...T]) { const [_, ...rest] = arr; return rest }
tail([1, 2, 3] as const)                          // [2, 3]

type Curry<A extends unknown[], R> =
  A extends [infer H, ...infer T] ? (h: H) => Curry<T, R> : R      // (sketch)
declare function curry<A extends unknown[], R>(f: (...a: A) => R): Curry<A, R>
const add3 = curry((a: number, b: string, c: boolean) => 0)        // (a: number) => (b: string) => (c: boolean) => number
```

### `keyof`, `typeof`, indexed access: types from positions

`T[K]` indexes by any key type, including `number` for element types and unions for several fields at once; `typeof` lifts a value's inferred type into type position.

```ts
const regions = ["us-east-1", "eu-west-1"] as const
type Region = (typeof regions)[number]                    // "us-east-1" | "eu-west-1"
type Fields = Model["id" | "age"]                         // string | number
type Ret = ReturnType<typeof JSON.parse>                  // any
type Ctor = ConstructorParameters<typeof Map<string, number>>
```

### Arithmetic by tuple length

There is no type-level `+`. Libraries build tuples and read `["length"]`. type-fest's `Sum` (copied from `type-fest/source/sum.d.ts`, abridged) documents its own range:

```ts
/** Returns the sum of two numbers. Note: A or B can only support `-999` ~ `999`. */
type SumPositives<A extends number, B extends number> =
  [...TupleOf<A>, ...TupleOf<B>]['length'] extends infer Result extends number ? Result : never

type A = Sum<111, 222>     // 333
type T = TupleOf<10001>    // ✗ tuple limit (below)
```

The ceiling comes from the 10,000-element tuple limit. Every operation is a separate encoding (`Subtract` uses tuple pattern-matching, `GreaterThan` compares digit strings), each with its own range.

### A string DSL parsed at type level: Kysely

Kysely types `select("p.first_name as name")` by parsing the string against the database type (copied from `kysely/dist/parser/select-parser.d.ts`, abridged):

```ts
type ExtractAliasFromStringSelectExpression<SE extends string> =
  SE extends `${string}.${string}.${string} as ${infer A}` ? A :
  SE extends `${string}.${string} as ${infer A}` ? A :
  SE extends `${string} as ${infer A}` ? A :
  SE extends `${string}.${string}.${infer C}` ? C :
  SE extends `${string}.${infer C}` ? C : SE

type ExtractTypeFromStringSelectExpression<DB, TB extends keyof DB, SE extends string> =
  SE extends `${infer T}.${infer C} as ${string}`
    ? T extends TB ? C extends keyof DB[T] ? DB[T][C] : never : never
    : /* five more cases */ never

db.selectFrom("person as p").select(["p.id", "p.first_name as name"])
// → { id: number; name: string }
```

There is no tokenizer: each grammar case is a separate pattern, tried in order. A full SELECT parser grows by one pattern per syntactic shape (sketch):

```ts
type Trim<S> = S extends ` ${infer R}` ? Trim<R> : S extends `${infer R} ` ? Trim<R> : S
type Cols<S> = S extends `${infer C},${infer R}` ? Trim<C> | Cols<R> : Trim<S>
type Select<Q, DB> =
  Q extends `SELECT ${infer C} FROM ${infer T}`
    ? Trim<T> extends keyof DB
      ? Cols<C> extends "*" ? DB[Trim<T>] : Pick<DB[Trim<T>], Cols<C> & keyof DB[Trim<T>]>
      : { error: `unknown table ${Trim<T>}` }
    : { error: "expected SELECT … FROM …" }

type R = Select<"SELECT id, name FROM users", { users: { id: number; name: string; age: number } }>
// { id: number; name: string }
```

### A parser written twice: ArkType

ArkType parses `"string | number[]"` with a **real shift-reduce parser at the type level** whose state is a record type, and a separate run-time parser with the same names (copied from `arktype/out/parser/string.d.ts` and `reduce/static.d.ts`):

```ts
export declare const parseUntilFinalizer: (s: RuntimeState) => RootedRuntimeState
export type parseUntilFinalizer<s extends StaticState, $, args> =
  s["finalizer"] extends undefined ? parseUntilFinalizer<next<s, $, args>, $, args> : s

type next<s extends StaticState, $, args> =
  s["root"] extends undefined ? parseOperand<s, $, args> : parseOperator<s, $, args>

export type StaticState = {
  root: unknown; branches: BranchState; groups: BranchState[]
  finalizer: FinalizingLookahead | ErrorMessage | undefined
  scanned: string; unscanned: string
}
```

`parseUntilFinalizer` is tail-recursive (4.5's elimination keeps it under the limits) and errors are carried as `ErrorMessage<"…">` values in the state, which surface as `'strng' is unresolvable` in the editor. The value-level and type-level parsers must agree, and nothing checks that they do.

### Higher-kinded types by encoding

TypeScript has no type constructors as parameters. effect encodes them as an interface whose `type` field reads other fields, which `Kind` fills in by intersection (copied from `effect/src/HKT.ts`):

```ts
export interface TypeLambda { readonly In: unknown; readonly Out2: unknown; readonly Out1: unknown; readonly Target: unknown }
export type Kind<F extends TypeLambda, In, Out2, Out1, Target> =
  F extends { readonly type: unknown }
    ? (F & { readonly In: In; readonly Out2: Out2; readonly Out1: Out1; readonly Target: Target })["type"]
    : { readonly F: F; /* variance markers */ }

interface OptionTypeLambda extends TypeLambda { readonly type: Option<this["Target"]> }   // (sketch)
```

`EffectTypeLambda` and how effect's variance is encoded are on [type-system.md](type-system.md#higher-kinded-types-typelambda).

---

## 2. Derived structural types

### From a value: `as const` + `satisfies` + `typeof`

The single-source pattern: write the data once, check it against a contract without widening, then derive every type from it.

```ts
const Routes = {
  getUser:    { method: "GET",  path: "/users/:id" },
  createUser: { method: "POST", path: "/users" },
} as const satisfies Record<string, { method: "GET" | "POST"; path: string }>

type RouteName = keyof typeof Routes                                // "getUser" | "createUser"
type PathOf<N extends RouteName> = (typeof Routes)[N]["path"]
type Params<N extends RouteName> = ParamKeyToRecord<ParamKeys<PathOf<N>>>   // Hono's types, reused
```

### From a schema value: zod, ArkType, effect

The schema is a run-time value; its static type is a phantom computed from the builder calls. Each library exposes the decoded and encoded sides separately.

```ts
const User = z.object({ name: z.string(), age: z.coerce.number().int() })
type User   = z.infer<typeof User>       // { name: string; age: number }
type UserIn = z.input<typeof User>       // { name: string; age: unknown }

const Device = type({ platform: "'android' | 'ios'", "versions?": "(number | string)[]" })
type Device = typeof Device.infer        // { platform: "android" | "ios"; versions?: (string | number)[] }

const Person = Schema.Struct({ name: Schema.String, since: Schema.DateFromString })
type P = typeof Person.Type              // { readonly name: string; readonly since: Date }
type E = typeof Person.Encoded           // { readonly name: string; readonly since: string }
```

Recursive schemas need a hand-written annotation, because inference cannot see through the self-reference (zod docs: "recursive type inference can be finicky"; the fix is `get children(): z.ZodArray<typeof Category>`).

### From a table definition: Drizzle

The table builder records each column's data type, `notNull`, `hasDefault`, `generated` and `identity` as phantom fields; `$inferSelect`/`$inferInsert` (above) read them back.

```ts
const users = pgTable("users", {
  id: serial("id").primaryKey(),
  email: text("email").notNull(),
  bio: text("bio"),
})
type User    = typeof users.$inferSelect   // { id: number; email: string; bio: string | null }
type NewUser = typeof users.$inferInsert   // { email: string; id?: number; bio?: string | null }
```

### From a query shape: Prisma

Prisma generates model types with `prisma generate`, then computes result types from the *literal shape* of each query's arguments, so `satisfies` is how a user names one:

```ts
const userWithPosts = { include: { posts: true } } satisfies Prisma.UserDefaultArgs
type UserWithPosts = Prisma.UserGetPayload<typeof userWithPosts>   // User & { posts: Post[] }
```

### Across a process boundary: tRPC

The client imports only the server router's *type*; `import type` is erased, so no server code ships and no codegen runs. Types are derived from the server's implementation.

```ts
// server
export const appRouter = router({ userById: publicProcedure.input(z.string()).query(({ input }) => getUser(input)) })
export type AppRouter = typeof appRouter
// client
import type { AppRouter } from "../server/appRouter"
const trpc = createTRPCClient({ router: routerType<AppRouter>(), links: [httpBatchLink({ url })] })
const user = await trpc.userById.query("1")       // User
```

### From other types: the utility algebra

`Pick`, `Omit`, `Partial`, `Required`, `Readonly`, `Record`, `Exclude`, `Extract`, `ReturnType`, `Parameters`, `Awaited`, `NoInfer` are all library aliases over mapped and conditional types. Mapping over `keyof T` is homomorphic: it keeps `?` and `readonly`, and maps arrays to arrays.

```ts
type DeepPartial<T> =                                         // (sketch)
  T extends (...a: any[]) => any ? T :
  T extends readonly (infer E)[] ? readonly DeepPartial<E>[] :
  T extends object ? { [K in keyof T]?: DeepPartial<T[K]> } : T

type Patch = DeepPartial<{ db: { host: string; ports: number[] } }>
// { db?: { host?: string; ports?: readonly number[] } }
```

### Brands and refinements as phantom fields

Libraries that attach meaning to a type do it with an intersection that carries no run-time value. Only the matching run-time check makes it true.

```ts
const Cat = z.object({ name: z.string() }).brand<"Cat">()
type Cat = z.infer<typeof Cat>                    // { name: string } & z.$brand<"Cat">

type Port = number & tags.Type<"uint32"> & tags.Maximum<65535>   // typia: { "typia.tag"?: {...} }
```

---

## 3. Compile-time code execution

TypeScript never executes user code during checking. Everything in this section runs in a build tool, outside the type checker, and can only see types through the compiler API (if at all).

| Mechanism | When it runs | Sees types? | Can change types? | TS 7 (Go) |
| --- | --- | --- | --- | --- |
| TC39 decorators | Class definition, at run time | No | No | Supported |
| Legacy decorators + `emitDecoratorMetadata` | Run time, with compiler-emitted type hints | Names of constructors only | No | Supported |
| ts-patch source/program transformers | `tsc` emit | Yes (`Program`, checker) | Emit only; diagnostics yes | Not supported (JS API) |
| ttsc native plugins (typia) | ttsc build | Yes | Emit only | Go plugins |
| Bun macros / unplugin-macros | Bundle | No | No | Independent of tsc |
| babel-plugin-macros | Babel | No (AST only) | No | Independent |
| Codegen (Prisma, distilled) | Separate step | Reads its own schema | Writes `.ts` | Independent |

### TC39 decorators (stage 3, TypeScript 5.0)

A decorator is a function called with the decorated value and a context object; it may return a replacement of the *same kind*. It can't see or change the class shape, and the TypeScript type of the decorated member is unchanged (`ClassMethodDecoratorContext`'s decorator returns `Value | void`).

```ts
function logged<This, Args extends any[], R>(
  target: (this: This, ...args: Args) => R,
  ctx: ClassMethodDecoratorContext<This, (this: This, ...args: Args) => R>,
) {
  const name = String(ctx.name)
  return function (this: This, ...args: Args): R {
    console.log(`enter ${name}`)
    try { return target.call(this, ...args) } finally { console.log(`exit ${name}`) }
  }
}

class Person {
  @logged greet(n: number) { return "hi".repeat(n) }
  @bound @logged run() {}            // applied bottom-up: logged first, then bound
  @reactive accessor clicked = false // auto-accessor: the only way a field gets get/set to wrap
}
```

The proposal limits decorators to classes and class elements so engines can optimize; parameter, function and object decorators are left to future extensions.

### Decorator metadata (stage 3, TypeScript 5.2)

Every decorator on a class receives the same `context.metadata` object, which ends up on `Class[Symbol.metadata]` and inherits through the class's prototype chain. It is the only standard way for decorators to leave data for code outside the class.

```ts
const columns = new WeakMap<object, string[]>()
const column = (_: undefined, ctx: ClassFieldDecoratorContext) => {
  const list = columns.get(ctx.metadata) ?? []
  columns.set(ctx.metadata, [...list, String(ctx.name)])
}
class User { @column id = 0; @column email = "" }
columns.get(User[Symbol.metadata]!)        // ["id", "email"]  — names only, no types
```

### Legacy decorators and `emitDecoratorMetadata`

The older `experimentalDecorators` model gets the prototype and property descriptor and allows parameter decorators. With `emitDecoratorMetadata` the compiler writes `design:type`, `design:paramtypes` and `design:returntype` (via `reflect-metadata`), the only place `tsc` itself puts type information into emitted JS. It records the constructor (`String`, `Object`, `Point`), so interfaces, unions and generics become `Object`.

```ts
class Line {
  @validate set start(p: Point) { this._start = p }
}
// emitted: __metadata("design:type", Point)
Reflect.getMetadata("design:type", Line.prototype, "start")   // Point (the class)
```

NestJS, TypeORM and Angular's DI rely on this; the stage-3 model has neither parameter decorators nor this emit.

### AST transformers through ts-patch

`tsc` has transformer hooks in its API but not in `tsconfig.json`; ts-patch adds them. A *source* transformer rewrites each file's AST at emit and gets the `Program` (and so the checker); a *program* transformer can replace the `Program`, for example to add generated files that are then type-checked.

```ts
// tsconfig: "plugins": [{ "transform": "./inline-env.ts" }]
export default function (program: ts.Program, _cfg: PluginConfig, { ts: tsi }: TransformerExtras) {
  const checker = program.getTypeChecker()
  return (ctx: ts.TransformationContext) => (sf: ts.SourceFile) => {
    const visit = (n: ts.Node): ts.Node =>
      tsi.isCallExpression(n) && n.expression.getText() === "typeName" && n.typeArguments
        ? ctx.factory.createStringLiteral(checker.typeToString(checker.getTypeFromTypeNode(n.typeArguments[0])))
        : tsi.visitEachChild(n, visit, ctx)
    return tsi.visitNode(sf, visit) as ts.SourceFile
  }
}
// typeName<Record<"a", 1>>()  →  "Record<\"a\", 1>"            (sketch)
```

Diagnostics a transformer adds appear only at emit; the editor needs a separate language-service plugin. ts-patch v4 supports TypeScript 6 only and says the Go compiler is "a separate compatibility track". typia's current setup uses `ttsc`, which builds typia's plugin from Go source and requires TypeScript 7.1+.

### Bun macros

A function imported `with { type: "macro" }` runs in the bundler, and its JSON-serializable result is inlined as an AST literal; dead-code elimination then runs over the result. Arguments must be statically known, and `node_modules` code can't invoke macros.

```ts
// git.ts
export function commit() {
  return Bun.spawnSync({ cmd: ["git", "rev-parse", "HEAD"], stdout: "pipe" }).stdout.toString()
}
// app.ts
import { commit } from "./git.ts" with { type: "macro" }
console.log(`built from ${commit()}`)      // → console.log(`built from 3ee3259…`)
```

Macros run on a separate thread that shares no globals with the importing code; functions and most class instances can't be returned, though `Response` and `Blob` are serialized by content type.

### unplugin-macros

The same import-attribute convention for Vite, Rollup, esbuild and webpack. Each macro gets a `MacroContext` as `this`, with the call's AST node, the file's AST and source, so a macro can read its call site.

```ts
export function $callsite(this: MacroContext): string {
  const before = this.source.slice(0, this.ast.call.start)
  return `${path.basename(this.id)}:${before.split("\n").length}`
}
// console.log($callsite())  →  console.log("main.ts:3")
```

Function arguments are allowed only when "isolated (no references to outside identifiers)", the same rule as a closure that can be shipped.

### babel-plugin-macros

A module whose path matches `/[./]macro(\.c?js)?$/` exports `createMacro(fn)`; Babel calls `fn` with the `references` to each imported name as Babel `NodePath`s and removes the import afterwards. This is the most general form (arbitrary AST rewriting, scoped to the call sites) and the least typed.

```js
module.exports = createMacro(({ references, babel: { types: t } }) => {
  for (const path of references.default ?? [])
    path.parentPath.replaceWith(t.stringLiteral(require("fs").readFileSync("VERSION", "utf8")))
})
// import version from "./version.macro"; version()   →   "1.4.2"
```

### Codegen

When none of the above fit, a separate generator writes `.ts`: Prisma generates its client from `schema.prisma`; this repo's distilled SDKs are generated from Smithy models with JSON Patch overlays. Generated code is ordinary TypeScript, so it is fully typed, but it is out of date as soon as its input changes, until the generator runs again.

---

## 4. Runtime type reflection

### What survives to run time

| Survives | Erased |
| --- | --- |
| `typeof` (8 tags), `instanceof`, `Array.isArray`, `Object.getPrototypeOf` | Every type annotation, interface and type alias |
| Own keys and descriptors (`Reflect.ownKeys`, `Object.getOwnPropertyDescriptors`) | Generic type arguments (`f<User>()` and `f<Order>()` emit the same call) |
| `Function.prototype.name`, `.length` (parameters before the first default) | Literal and union types, brands, refinements, `readonly` |
| `Function.prototype.toString()`: source text | Optional vs required, overloads |
| `Class[Symbol.metadata]` (decorator metadata) | `enum` is emitted (an object); `const enum` is inlined |
| `design:*` metadata (legacy, constructors only) | `declare`, `import type`, `satisfies`, `as` |

### Reified types through a transformer: typia

`typia.is<T>()` is replaced at build time by a checker generated from `T`. No schema is written and no type data ships: only the generated code.

```ts
interface User {
  id: string & tags.Format<"uuid">
  age: number & tags.Type<"uint32"> & tags.Minimum<19>
}
export const isUser = typia.createIs<User>()
// emitted (abridged):
// (input) => "object" === typeof input && null !== input
//   && "string" === typeof input.id && /^[0-9a-f]{8}-…$/i.test(input.id)
//   && "number" === typeof input.age && Math.floor(input.age) === input.age && 0 <= input.age && 19 <= input.age
```

Tags are phantom intersections, `{ "typia.tag"?: Props }`, so `number & tags.Minimum<19>` accepts any number during type-checking; only the generated validator enforces it. A custom tag supplies its check as a **string of JavaScript** spliced into the output:

```ts
type IsEven = tags.TagBase<{ kind: "isEven"; target: "number"; value: undefined; validate: `$input % 2 === 0` }>
```

The same reification generates JSON Schema, protobuf, LLM function schemas and `typia.random<T>()`. Without the transform, a call fails at run time with "no transform has been configured".

### Reified types as run-time data: Deepkit

Deepkit's compiler emits each exported type as a bytecode string, and functions and classes carry a `__type` property; a small VM turns it into a type object at run time. Generic functions receive their type argument through a defaulted parameter the compiler fills in.

```ts
typeOf<{ id: number }>()          // { kind: ReflectionKind.objectLiteral, types: [{ kind: propertySignature, name: "id", type: { kind: number } }] }

function validate<T>(data: unknown, type?: ReceiveType<T>) {
  const t = resolveReceiveType(type)        // throws if the compiler didn't fill it
  /* walk t */
}
validate<User>(input)                       // compiled to validate(input, [() => __ΩUser])

// emitted (from the bytecode docs)
export const __ΩtypeA = ['&F']              // string[]
log.__type = ['message', 'log', 'P&2!$/"']
```

This is the closest TypeScript gets to total reflection: arbitrary types, including generics, become data at run time. It depends on patching `node_modules/typescript`, which the Go compiler doesn't allow.

### Marker types: ts-runtime-checks

Validation is requested by wrapping a type in a marker (`Assert<T>`), and checks are expression strings with `$self`, as in typia.

```ts
type StartsWith<T extends string> = Check<`$self.startsWith("${T}")`, `to start with "${T}"`>
function test(a: Assert<string & StartsWith<"a"> & MaxLen<36>>) {}
// → if (typeof a !== "string" || !a.startsWith("a") || a.length > 36) throw new Error(...)
```

### Schemas as reflected types: effect `SchemaAST` and `SchemaRepresentation`

A schema value *is* a reflected type: `schema.ast` is a tagged union (`Declaration | Literal | TemplateLiteral | Arrays | Objects | Union | Suspend | …`) carrying checks, annotations and encodings, which libraries walk to derive JSON Schema, arbitraries and equivalences. `SchemaRepresentation` lowers it to JSON and back.

```ts
const doc = SchemaRepresentation.toRepresentation(Schema.Struct({ name: Schema.String }).ast)
const json = SchemaRepresentation.toJson(doc)                          // persist anywhere
const back = SchemaRepresentation.fromRepresentation(SchemaRepresentation.fromJson(json), { revivers: [] })
const Person = Schema.make<Schema.Codec<{ readonly name: string }>>(back.ast)   // static type re-asserted by hand
```

Reflect-then-reify works at run time, but the static type can't come back: `Schema.make<…>` is a cast, and the docs note that "TypeScript-only distinctions such as those added by `Schema.brand` are absent from the AST and cannot be reconstructed". Opaque checks and declarations need *revivers*, registered by `id`.

---

## 5. Runtime code and syntax reflection

### `Reflect` and `Proxy`

`Proxy` intercepts the 13 internal methods (`get`, `set`, `has`, `deleteProperty`, `ownKeys`, `getOwnPropertyDescriptor`, `defineProperty`, `getPrototypeOf`, `setPrototypeOf`, `isExtensible`, `preventExtensions`, `apply`, `construct`), and `Reflect` exposes the default behaviour of each. The engine enforces invariants only for non-configurable properties and non-extensible targets; everything else is up to the handler.

```ts
const record: string[] = []
const spy = <T extends object>(t: T) => new Proxy(t, {
  get(target, key, receiver) { record.push(String(key)); return Reflect.get(target, key, receiver) },
})
const cfg = spy({ host: "x", port: 1 })
cfg.host; record                                  // ["host"]

new Proxy(new Map(), {}).size                     // TypeError: internal slot [[MapData]] not forwarded
```

A proxy has a different identity from its target and can't reach the target's `#private` fields or internal slots.

### Code as data: `Function.prototype.toString`

Since ES2018 the spec requires `toString` of a user-defined function to return the exact source text (comments and whitespace included); built-ins and bound functions return `function name() { [native code] }`. Libraries parse it to recover parameter names or ship closures.

```ts
const handler = (req: Request, env: Env) => env.KV.get(new URL(req.url).pathname)
handler.toString()          // "(req, env) => env.KV.get(new URL(req.url).pathname)"  — types already stripped
handler.bind(null).toString()  // "function () { [native code] }"

// what it can't show: captured variables and their values
let prefix = "a/"
const f = (k: string) => prefix + k
f.toString()                // "(k) => prefix + k"   — `prefix` is a free name, not a value
```

The text is post-transpilation and post-minification, carries no captures, and may be unavailable. Alchemy doesn't serialize closures this way: Workers and Lambdas name a module with `main: import.meta.url` and the bundler re-bundles it.

### Code as data at build time

Where the source is available, tools parse it with the TypeScript or Babel AST instead of `toString`. This repo's docs generator and provider linter read source with `tsrs/ast` (`scripts/generate-api-reference.ts`, `scripts/lint-providers.ts`) to extract JSDoc tags and check layout. ts-patch transformers and Babel macros (above) are the same idea run during emit.

---

## 6. DSL embedding

### Tagged templates

A tag receives the literal parts and the interpolated values. The values are typed; **the literal parts are not**: `TemplateStringsArray` is a non-generic `ReadonlyArray<string>` ([#33304](https://github.com/microsoft/TypeScript/issues/33304), open; the attempted fix [#45310](https://github.com/microsoft/TypeScript/pull/45310) was not merged, partly out of concern that people would write slow type-level parsers on long template strings).

```ts
declare function sql<V extends unknown[]>(parts: TemplateStringsArray, ...values: V): Query
sql`SELECT * FROM users WHERE id = ${id}`      // the text is `string` to the checker

// Alchemy: the values carry the meaning, the text is opaque
yield* host.bind`${tag}(${queue})`({ policyStatements: [...] })
Output.interpolate`${queue.queueArn}`
```

So every type-level string DSL (ArkType, Kysely, Hono) takes an ordinary string argument with a `const` type parameter instead of a template.

### Builders that accumulate types

A fluent builder threads its result type through type parameters; each method returns a builder with a refined parameter. Kysely and Drizzle query builders, effect's `pipe`, and zod's `.extend` all work this way.

```ts
const rows = await db
  .selectFrom("person")                                   // SelectQueryBuilder<DB, "person", {}>
  .innerJoin("pet", "pet.owner_id", "person.id")          // …<DB, "person" | "pet", {}>
  .select(["person.first_name", "pet.name as pet"])       // …<…, { first_name: string; pet: string }>
  .where("pet.species", "=", "dog")
  .execute()
```

The cost is checker time: zod's docs warn that chained `.extend()` is "quadratically more expensive for tsc" and suggest spreading `.shape` into one object instead.

### JSX typing

JSX lowers to calls to a factory the library picks (`jsxImportSource`), so it is a general tree-literal DSL (React, Solid, Hono's `jsx`, email templates). The compiler looks up lowercase tags in `JSX.IntrinsicElements` and uppercase tags as values whose first parameter is the props type. Children are a prop named by `JSX.ElementChildrenAttribute`.

```ts
declare namespace JSX {
  interface IntrinsicElements { foo: { required: string; opt?: number } }
  interface ElementChildrenAttribute { children: {} }
  interface Element {}                     // result of every JSX expression
}
<foo required="x" />                       // ✓
<foo required={0} />                       // ✗ attribute type
<foo required="x" data-anything />         // ✓ non-identifier attributes unchecked
```

React's definitions (from `@types/react@19.2`):

```ts
interface ReactElement<P = unknown, T extends string | JSXElementConstructor<any> = ...> {
  type: T; props: P; key: string | null
}
namespace JSX {
  interface Element extends React.ReactElement<any, any> {}
}
type ReactNode = ReactElement | string | number | bigint | Iterable<ReactNode>
  | ReactPortal | boolean | null | undefined | Promise<AwaitedReactNode> | ...
```

The handbook states the limit directly: *"it is not possible to retrieve type information about the element, attributes or children of the JSX from this interface. It is a black box."*

```tsx
const card = <ul className="list"><li>{name}</li></ul>     // card: JSX.Element
const wrong = <ul><div /></ul>                              // ✓ compiles — children: ReactNode
type Tag = typeof card["type"]                              // any
```

There is no way to make `card`'s type `Html<"ul", { className: "list" }, [Html<"li">]>`, because every JSX expression is assigned the single `JSX.Element` type regardless of what the factory returns. This is the opposite of [§11.4](../../design.md#114-typed-dom).

### Proxy-based DSLs

A proxy turns property access into a description of the access, so a lambda over a "row" can be recorded as an expression tree instead of executed (sketch):

```ts
type Col<T> = { gt(v: T): Expr; eq(v: T): Expr; name: string }
type Cols<R> = { [K in keyof R]: Col<R[K]> }

const cols = <R>(): Cols<R> =>
  new Proxy({} as Cols<R>, { get: (_, k) => ({
    name: String(k),
    gt: (v: unknown) => ({ op: ">", col: String(k), v }),
    eq: (v: unknown) => ({ op: "=", col: String(k), v }),
  }) })

const where = <R>(f: (r: Cols<R>) => Expr) => f(cols<R>())
where<{ age: number }>((r) => r.age.gt(18))     // { op: ">", col: "age", v: 18 } — typed, and data
where<{ age: number }>((r) => r.agee.gt(18))    // ✗ no "agee"
```

The lambda body can only be recorded if it does nothing but call the proxy: `r.age > 18` or an `if` inside it is executed, not recorded.

---

## 7. effect's metaprogramming

effect does at run time, in library code, what a language with reflection would do in the compiler. Its runtime semantics are on [effects.md](effects.md); its type encodings on [type-system.md](type-system.md#effects-type-level-layer).

### Schema is a run-time type

A schema value carries a static type (`.Type`, `.Encoded`) and a reflected one (`.ast`), a closed tagged union of 21 node kinds. Each node holds `annotations`, `checks`, an `encoding` chain and a `context`.

```ts
// effect/src/SchemaAST.ts
export type AST =
  | Declaration | Null | Undefined | Void | Never | Unknown | Any
  | String | Number | Boolean | BigInt | Symbol | Literal | UniqueSymbol | ObjectKeyword
  | Enum | TemplateLiteral | Arrays | Objects | Union | Suspend

// every node (abridged)
readonly annotations: Schema.Annotations.Annotations | undefined
readonly checks: Checks | undefined
readonly encoding: Encoding | undefined
readonly context: Context | undefined
```

### One declaration, many interpreters

Everything else is an interpreter walking the AST. Built-in checks carry enough structure to drive generators and JSON Schema, not just to reject values.

| Interpreter | Produces |
| --- | --- |
| `decodeUnknown{Sync,Exit,Option,Result,Promise,Effect}` / `encode*` | Parsers in each direction; `Effect` versions keep `RD`/`RE` |
| `Schema.is`, `Schema.asserts`, `schema.make` / `makeOption` / `makeEffect` | Guards (never decode), assertions, validated constructors |
| `Schema.toJsonSchemaDocument` | Draft 2020-12, from the canonical JSON codec's encoded side |
| `Schema.toCodecJson` / `toCodecStringTree` / `toCodecIso` | Canonical codecs: JSON, string trees for forms and env, plain-object isos for optics |
| `Arbitrary.schema` + `sampleEffect` / `checkEffect` | Native property testing with shrinking and replay tokens (unstable) |
| `Schema.toEquivalence`, `Schema.toFormatter`, `toStandardSchemaV1` | Equality, pretty-printing, Standard Schema V1 |
| `Config.schema` | Config readers from `SERVER_HOST`/`SERVER_PORT` or nested objects |
| `SchemaRepresentation.toRepresentation` / `fromRepresentation` | The AST as JSON and back (§4 above) |
| `SchemaJITCompiler` / `SchemaAOTCompilerBuild` | Generated JavaScript fast paths |

```ts
const Username = Schema.String.check(Schema.isMinLength(3), Schema.isMaxLength(20), Schema.isPattern(/^[a-z0-9_]+$/u))
Schema.toJsonSchemaDocument(Username).schema   // { type: "string", minLength: 2, maxLength: 20, pattern: "^[a-z0-9_]+$" }
await Effect.runPromise(Arbitrary.sampleEffect(Arbitrary.schema(Username), { count: 20, seed: 1 }))   // all valid

const JsonEvent = Schema.toCodecJson(Schema.Struct({ createdAt: Schema.Date, links: Schema.Array(Schema.URL) }))
Schema.encodeSync(JsonEvent)({ createdAt: new Date("2025-01-01T00:00:00.000Z"), links: [new URL("https://effect.website/docs/")] })
// { createdAt: "2025-01-01T00:00:00.000Z", links: ["https://effect.website/docs/"] }
```

`isMinLength(3)` becomes `minLength: 2` because "JavaScript counts UTF-16 code units while JSON Schema counts Unicode code points" (docs, JSON Schema): one constraint, two string models, a conservative translation.

### Annotations drive the interpreters

Opaque declarations (`Schema.declare`, `instanceOf`) are holes in every interpreter until annotations fill them, one per interpreter.

```ts
const FileSchema = Schema.declare((input: unknown): input is File => input instanceof File, {
  identifier: "File",
  toCodecArbitrary: () => Schema.link<File>()(Schema.String, {
    decode: SchemaGetter.transform((name) => new File([], name)),
    encode: SchemaGetter.transform((file) => file.name),
  }),
})
Arbitrary.schema(Schema.declare((u: unknown): u is File => u instanceof File))
// throws: Error: Unable to derive an arbitrary for an unsupported Declaration
```

| Annotation | Interpreter |
| --- | --- |
| `toCodec`, `toCodecJson`, `toCodecStringTree`, `toCodecIso` | canonical codecs |
| `toCodecArbitrary`, `arbitraryConstraint` (on checks) | Arbitrary |
| `toJsonSchema` (on checks) | JSON Schema |
| `toEquivalence`, `toFormatter` | Equivalence, Formatter |
| `identifier`, `title`, `description`, `examples`, `message`, `expected` | errors, docs, `$ref`s |

Custom annotations are typed by module augmentation of `effect/Schema`'s `Annotations` interface and read back with `Schema.resolveAnnotations`.

### Transformations and their direction

`Schema.decodeTo(target, { decode, encode })` composes two codecs; getters can be pure, fallible, effectful (with services) or forbidden. Composition order matters, and some transformations normalize, so round-tripping is "not guaranteed" (docs, Introduction).

```ts
const BooleanFromString = Schema.Literals(["on", "off"]).pipe(
  Schema.decodeTo(Schema.Boolean, SchemaTransformation.transform({
    decode: (literal) => literal === "on",
    encode: (bool) => (bool ? "on" : "off"),
  })),
)
const ComposedSchema = split(",").pipe(Schema.decodeTo(Schema.Array(Schema.FiniteFromString)))
Schema.decodeUnknownSync(ComposedSchema)("1,2,3")   // [1, 2, 3]
```

Unions decode in declaration order, so a narrower member placed second silently loses fields:

```ts
const Bad = Schema.Union([Schema.Struct({ a: Schema.String }), Schema.Struct({ a: Schema.String, b: Schema.Finite })])
Schema.decodeUnknownSync(Bad)({ a: "a", b: 12 })    // { a: "a" }
```

### Schema classes are declarations plus constructors

`Schema.Class` is a class, a schema and a validating constructor at once; its `identifier` also marks instances across hot reloads.

```ts
class Person extends Schema.Class<Person>("Person")({ id: Schema.Finite, name: Schema.NonEmptyString }) {
  get upperName() { return this.name.toUpperCase() }
}
new Person({ id: 1, name: "" })                    // throws: Expected a value with a length of at least 1
Schema.decodeUnknownSync(Person)({ id: 1, name: "John" })   // Person { id: 1, name: 'John' }
Schema.encodeUnknownSync(Person)(person)                    // { id: 1, name: 'John' }
class HttpError extends Schema.TaggedError<HttpError>()("HttpError", { status: Schema.Finite }) {}
```

This repo's `Domain.Event` is a `Schema.TaggedClass` re-typed with a cast so subclasses keep their members:

```ts
// packages/domain/src/Event.ts (abridged)
const Base: new (...args: any[]) => object = Schema.TaggedClass<Instance<Tag, F>>(tag)(tag, fields, schemaAnnotations) as any
return class extends Base {
  static readonly kind = "Event" as const
  static readonly tag: Tag = tag
} as unknown as EventClass<Tag, F>
```

### Schema compilers: `new Function` at run time

The interpreter is the semantics; JIT and AOT compilers install generated fast paths into a registry keyed by AST identity. A failed fast path falls back to the interpreter, so "checks and property getters may run twice for invalid input" (docs, Schema Compilers).

```ts
import "effect/schema/SchemaJITCompiler/enable"      // side-effect import, before any parser is built
SchemaJITCompiler.enable(User.ast)                    // or per schema (from "effect/schema")

SchemaAOTCompilerBuild.build({                       // build step: writes a self-installing module
  modules: { "./schemas/User.js": () => import("./schemas/User.js") },
  baseUrl: import.meta.url,
  outFile: "./generated/schema-aot.js",
  operations: ["decode", "encode", "is", "make"],
})
```

"JIT compilation uses `new Function`. If the runtime's Content Security Policy or JavaScript engine blocks dynamic function construction, Effect keeps the interpreted parser." The AOT module "must be installed with the same schema definitions used during the build."

### `pipe` and `Pipeable`

`pipe` is typed by overloads, one per arity, up to twenty functions; at run time it is a loop.

```ts
// effect/src/Pipeable.ts (shape of the last overload)
pipe<A, B = never, C = never, /* … */ U = never>(this: A, ab: (_: A) => B, bc: (_: B) => C, /* … */): U
export const pipeArguments = <A>(self: A, args: IArguments): unknown => {
  let ret: unknown = self
  for (let i = 0; i < args.length; i++) ret = args[i](ret)
  return ret
}
```

`dual`'s run-time arity dispatch, which makes the same operator usable in and out of `pipe`, is shown on [effects.md](effects.md#15-pipe-and-dual).

### Generators as do-notation

`Effect.gen`, `Option.gen` and `Result.gen` reuse JavaScript generators as monadic do-notation; `yield*` is bind. Before generators, effect simulated do-notation with a record that grows a field per step.

```ts
const elapsed = <R, E, A>(self: Effect.Effect<A, E, R>) =>
  Effect.Do.pipe(
    Effect.bind("startMillis", () => now),
    Effect.bind("result", () => self),
    Effect.bind("endMillis", () => now),
    Effect.let("elapsed", ({ startMillis, endMillis }) => endMillis - startMillis),
    Effect.tap(({ elapsed }) => Console.log(`Elapsed: ${elapsed}`)),
    Effect.map(({ result }) => result),
  )

const person = Option.gen(function* () {
  const name = (yield* maybeName).toUpperCase()   // a None stops here
  return { name, age: yield* maybeAge }
})
```

Generators are one-shot: a generator cannot be resumed twice, so these encodings cannot express multi-shot continuations ([open question 11](../../design.md#open-question-11-continuations)). When a yielded effect fails or is interrupted, `Effect.gen` abandons the generator without calling `return()`, so `finally`/`using` inside it do not run (read from source, not run; see [memory](memory.md#a-trap-tryfinally-and-using-inside-effectgen)). Ordinary `if`, `for` and `while` work inside, which is what made `decide` handlers readable and what the verifier must now lower ([runtime.md](runtime.md#effects-runtime)).

### Optics derived from types and schemas

`Optic` has `Iso`, `Lens`, `Prism`, `Optional` and `Traversal`; composing two gives the weaker. Focusing helpers read types (`key`, `tag`, `at`), and `fromChecks` makes a prism from Schema checks, so failures are `SchemaIssue`s.

```ts
const _name = Optic.id<Person>().key("name")
_name.get({ name: "Alice", age: 30 })                                  // "Alice"
const _circle = Optic.id<Shape>().tag("Circle")                        // Prism
const posInt = Optic.fromChecks<number>(Schema.isGreaterThan(0), Schema.isInt())
const _positive = Optic.id<S>().key("items").forEach((n) => n.check(Schema.isGreaterThan(0)))
Optic.getAll(_positive)({ items: [1, -2, 3] })                         // [1, 3]

// effect/src/Optic.ts
export interface Optional<in out S, in out A> {
  readonly getResult: (s: S) => Result.Result<A, SchemaIssue.Issue>
  readonly replace: (a: A, s: S) => S     // returns s unchanged when it cannot focus
  readonly replaceResult: (a: A, s: S) => Result.Result<S, SchemaIssue.Issue>
}
```

Optics update plain objects and arrays; for classes, `Schema.toCodecIso` converts to a plain shape first and back after. The verifier reimplemented this module as a list of steps in Rust (`crates/symbolic/src/optic.rs`, 800 lines; [design.md §1.3](../../design.md#13-effect-as-a-moving-implementation)).

### `Match`: patterns compiled to predicates

A pattern is a value, an object of patterns or a predicate; `makePredicate` turns it into a function at run time while the `Matcher` type tracks the remaining cases.

```ts
const match = Match.type<{ age: number }>().pipe(
  Match.when({ age: (age) => age > 18 }, (user) => `Age: ${user.age}`),
  Match.when({ age: 18 }, () => "You can vote"),
  Match.orElse((user) => `${user.age} is too young`),
)

// effect/src/internal/matcher.ts (abridged)
const makePredicate = (pattern: unknown): Predicate.Predicate<unknown> => {
  if (typeof pattern === "function") return pattern as Predicate.Predicate<unknown>
  if (Array.isArray(pattern)) { /* element-wise */ }
  if (pattern !== null && typeof pattern === "object") { /* key-wise, ownEnumerableKeys */ }
  /* … */
}
```

`Match.withReturnType<T>()` "must be the first instruction in the pipeline. If placed later, TypeScript will not properly enforce return type consistency" (docs, Pattern Matching): type checking depends on pipeline position.

### `Data`: structural classes without a schema

`Data.Class`, `TaggedClass`, `TaggedError` and `taggedEnum` give equality, hashing and tags without validation or codecs; v4 made plain objects structurally equal by default, so plain factories now do the same.

```ts
const Person = (args: Omit<Person, "_tag">): Person => ({ ...args, _tag: "Person" })
Equal.equals(Person({ name: "Alice" }), Person({ name: "Alice" }))   // true
class NotFound extends Data.Error<{ message: string; file: string }> {}
yield* new NotFound({ message: "Cannot find this file", file: "foo.txt" })   // fails the effect
```

---

## 8. Limits

### Limits, from the checker source

The limits are heuristics in the checker (instantiation depth and count, a tail-recursion cap), not part of any specification; the handbook only says "don't ship that in `.d.ts` files on npm". These are hard-coded in `typescript@6.0.3/lib/typescript.js` (the Go port reproduces them, unverified here):

| Limit | Value | Error |
| --- | --- | --- |
| Nested instantiation depth | 100 | 2589 "Type instantiation is excessively deep and possibly infinite" |
| Instantiations per expression | 5,000,000 | same |
| Tail-recursive conditional steps | 1,000 | same |
| Tuple length after spreading | 10,000 | 2799 "tuple type that is too large to represent" |
| Union cross product (template literals, spreads) | 100,000 | 2590 "union type that is too complex to represent" |
| Relation depth / complexity | heuristic | 2321 "Excessive stack depth comparing types" |

```ts
// from the checker
if (instantiationDepth === 100 || instantiationCount >= 5e6) { error(... excessively_deep ...) }
if (tailCount === 1e3) { error(... excessively_deep ...) }
if (size >= 1e5) { error(... union_type_that_is_too_complex ...) }
```

A tail-recursive parser therefore handles inputs of about 1,000 steps; a non-tail one about 100 levels deep.

### Soundness and limits

| Problem | Example | Consequence for us |
| --- | --- | --- |
| Type-level functions have no values | `Paths<T>` can't be called, tested or reused at run time | Every DSL is written twice (ArkType), or the run-time half is generated (typia) |
| Distributivity is implicit | `IsString<string \| number>` is `boolean`; `IsString<never>` is `never` | Union-mapping should be an explicit operation |
| `any` takes both branches | `IsString<any>` is `boolean` | No `any` |
| Phantom tags are lies to the checker | `number & tags.Minimum<19>` accepts `-5` | Refinements must be checked types, not intersections |
| Transformers re-derive types outside the checker | typia's `random` "may generate values the validator rejects"; tags inside template placeholders are left out of JSON Schema | One semantics for check, codec and generator |
| Decorators can't change types | `@memoize` can't add `.clear()` to the method's type | Metaprograms must produce typed definitions |
| Reflect→reify loses static types | `Schema.make<…>(ast)` is a cast | Reify should produce a checked type |
| Errors are traces or smuggled strings | ArkType's `ErrorMessage<"…">` in parser state; otherwise "excessively deep" | Type-level code needs `fail` with a message and a location |
| Budget, not termination | 100 depth / 1,000 tail steps / 10,000 tuple / 100,000 union | Totality, plus an explicit fuel parameter where unbounded |
| Cost is invisible | `.extend()` chains quadratic; deep `Paths` blows up on wide types | Type-level evaluation needs caching and profiling |
| Tool fragmentation | ts-patch: TS 6 only; Deepkit patches `node_modules`; typia needs ttsc 7.1 | Metaprogramming belongs in the compiler, not a plugin |

### Error messages

A failed type-level computation usually reports where it gave up, not why. The best libraries return a message as a value and make it the expected type, so the user's argument fails to match it:

```ts
type Validate<S extends string> = Select<S, DB> extends { error: infer E extends string } ? E : S   // (sketch)
declare function query<const S extends string>(q: S & Validate<S>): Select<S, DB>
query("SELECT id FROM userz")
// ✗ Argument of type '"SELECT id FROM userz"' is not assignable to parameter of type '"unknown table userz"'
```

### Compile-time cost

The checker caches instantiations by type identity, but a type-level parser is re-run for every distinct literal, and editors re-check on each keystroke. Libraries trade precision for speed: type-fest caps `Paths` at depth 5, `Sum` at ±999, and Prisma moved inference to generated code. TypeScript 7's speed (about 10×) came from porting the checker to Go, not from making type-level evaluation cheaper.

---

## 9. Scorecard

| Goal | Rating | Why |
| --- | --- | --- |
| Dependent types | **None** | Types depend on literal *types* (via `const` parameters), never on run-time values; `Sum<111, 222>` is a type-level encoding, not a function lifted to types |
| Mapped types | **Strong** | Key remapping, filtering, homomorphic modifiers, distribution over unions; the best in any mainstream language |
| Runtime type reflection | **Partial** | Erased by design; recovered only through schemas-as-values (zod, effect), transformers (typia, Deepkit) or constructor-only `design:type` |
| Runtime code/syntax reflection | **Partial** | `Function.prototype.toString` returns source text, but untyped, without captures, and after minification; ASTs only at build time |
| Literal types | **Strong** | String, number, bigint, boolean literals; template-literal types with `infer` and literal parsing (4.8); `as const` and `const` parameters |
| Derived structural types | **Strong** | `typeof`/`as const`/`satisfies`, `z.infer`, `$inferSelect`, `GetPayload<typeof args>`, `typeof appRouter` across processes |
| Reified types as data (effect) | **Strong** | `SchemaAST` is a closed union with annotations, checks and encodings; ~12 interpreters derive codecs, JSON Schema, arbitraries, equivalence |
| Derivation from one declaration (effect) | **Good** | Codecs, guards, constructors, optics and config readers from one schema; opaque declarations need an annotation per interpreter |
| Do-notation (effect) | **Good** | Generators with ordinary control flow; one-shot only, and type narrowing needs `return yield*` |

---

## What we take

- **Type-level functions as row and text operations**: mapped, conditional and template-literal types — key remapping, filter-by-value, union mapping, template patterns with `infer`. In our language they are ordinary total functions over `Row` and `Text` ([§6.2](../../design.md#62-type-level-computation)), so the route parser above, Hono's `ParamKeys`, Kysely's select parser and Drizzle's insert model are each one function you can test and prove, callable at `comptime` *and* at run time.
- **Literal parsing with a round-trip check** (4.8's `infer U extends number`): a literal decoded at compile time must re-encode to the same text. That is our codec law (decode∘encode = id) applied to literals ([§6.4](../../design.md#64-derivation)).
- **Single-source derivation**: data written once, checked with `satisfies`, everything else derived. Resource props and attributes, Domain commands, table schemas and router types are all derived from one definition ([§6.4](../../design.md#64-derivation)).
- **Types across a boundary without codegen** (tRPC's `typeof appRouter`): a client depends on a server's *type*, by hash, and ships none of its code ([§8.2](../../design.md#82-closure-serialization)).
- **Reified types as plain data** (Deepkit's type objects, effect's `SchemaAST` and `SchemaRepresentation`): reflection returns a closed tagged union, persisted as JSON, with a reify that rebuilds the type. We add what effect can't: reify returns a *checked* type, and reflect∘reify = id is a law ([§8.3](../../design.md#83-reflection)).
- **Type arguments passed as values on request** (`ReceiveType<T>`): a function that needs `T` at run time asks for it explicitly, so reflection is visible in the signature. This is the `Reflect` effect of [§8.3](../../design.md#83-reflection) in miniature.
- **Bundle-time macros with explicit opt-in, serializable results, and static-only arguments** (Bun): this maps onto our `comptime` stage ([§8.1](../../design.md#81-three-stages)), and `node_modules` code can't invoke them, a supply-chain rule worth keeping.
- **Macros that see their call site** (unplugin's `ast.call`): the syntax extension of [open question 15](../../design.md#open-question-15-native-constructs-or-libraries) gets source spans for errors.
- **Isolated closures** (unplugin-macros' "no references to outside identifiers"): the same rule our `code` kind enforces through captures ([§5.1](../../design.md#51-three-kinds-of-runtime-thing)).
- **Proxy-recorded lambdas** as the user experience for query and policy DSLs (`r => r.age.gt(18)`); in our language the lambda is quoted code, so `r.age > 18` and `if` are recorded too ([§11.5](../../design.md#115-dataframes-and-other-dsls)).
- **Errors as values in type-level code** (ArkType's `ErrorMessage`): a `comptime` function fails with a message the compiler shows at the user's call site.
- **One declaration, many interpreters** (effect `Schema`): decoder, encoder, guard, constructor, JSON Schema, generator, equivalence and formatter all derived from one reflected type, with checks that carry structure (`minLength`, `pattern`) rather than opaque predicates ([§6.4](../../design.md#64-derivation)).
- **Canonical codecs per format** (`toCodecJson`, `toCodecStringTree`, `toCodecIso`): the wire form is derived, not written.
- **Constructive constraints for generators** (`arbitraryConstraint`): a refinement tells the generator how to build values, not just how to reject them.
- **Generators-as-do-notation ergonomics**: `if`/`for`/`while` inside effectful code.
- **Optics from types, failing with structured issues**, composing to the weakest kind.

## What we leave

- Type-level computation as a second, value-less, non-terminating, untestable sub-language, with depth and count budgets (heuristics) instead of termination.
- Writing a parser twice (ArkType's static and run-time `parseUntilFinalizer`) or splicing check code as strings (typia's `validate`, ts-runtime-checks' `Check`).
- Phantom intersections as refinements (`number & Minimum<19>`, `z.$brand`): ours are `where` types with obligations ([§6.1](../../design.md#61-refinements-and-dependent-types)).
- Implicit distribution of conditionals over unions, and `any` taking both branches.
- Metaprogramming as compiler patches (ts-patch, Deepkit) or as a separate toolchain per library (ttsc): the compiler hosts `comptime` itself.
- Decorators that run at class-definition time and can't change types. Derivation runs at `comptime` and produces typed definitions.
- `Function.prototype.toString` as code-as-data: untyped, captures missing, minifier-dependent. Ours is the content-addressed syntax tree ([§8.2](../../design.md#82-closure-serialization)).
- Untyped template parts (`TemplateStringsArray`): our tagged literals pass the literal text as a `Text` literal type.
- `JSX.Element`'s black box.
- Reify that can only cast (`Schema.make<…>(ast)`).
- Interpreters that each need their own annotation for an opaque type, and holes that throw at derivation time.
- Union decoding by declaration order, round trips that are "not guaranteed", one constraint translated between two string models.
- Performance by `new Function` and a registry keyed by object identity (Schema JIT); semantics that run checks twice on the slow path.
- Type checking that depends on pipeline position (`Match.withReturnType` first), and `pipe` typed by twenty overloads.

## Questions for us

1. **One evaluator or two?** Type-level functions run at `comptime`, and the same functions run at run time. Do we guarantee they agree by running the *same* code through one evaluator (kernel reduction), or compile `comptime` to native for speed and accept a second implementation? ([§8.1](../../design.md#81-three-stages))
2. **Fuel.** Totality covers termination, not cost. Does a `comptime` call get a step budget, and is exceeding it an error with a trace? TypeScript's 100 / 1,000 / 5,000,000 numbers are the only working precedent. ([open question 3](../../design.md#open-question-3-non-termination))
3. **Distribution over unions.** Should applying a type function to a union map over its members (TypeScript), apply to the whole union, or be an error unless written `U.map(F)`? This depends on [open question 6](../../design.md#open-question-6-unions-in-a-dependent-language).
4. **`ReceiveType` vs `Reflect` effect.** Is "this function needs `T` at run time" a parameter (`<T: reflect>`, Deepkit), an effect (`needs { Reflect }`), or both? ([§8.3](../../design.md#83-reflection), [open question 2](../../design.md#open-question-2-reflection))
5. **Reflection data shape.** Do we adopt a closed tagged union like effect's `SchemaAST` (stable, persistable as `data`), and what is the equivalent of revivers for opaque `extern` types? ([§6.4](../../design.md#64-derivation))
6. **Macro hygiene and sandboxing.** Bun bans macros from dependencies and runs them in a separate thread. Our `comptime` is hermetic by design; can it ever do IO (fetch an HTML spec, read a Smithy model) and if so, is that IO a `comptime` effect cached by content hash? ([§11.4](../../design.md#114-typed-dom))
7. **Error messages from type functions.** ArkType's `ErrorMessage` trick says the right primitive is `fail "unknown table userz"` at `comptime`, attributed to the user's argument. How do we attribute the span when the failure happens three calls deep? ([overview, question 4](assessment.md#questions-for-us))
8. **Cross-boundary types.** tRPC's `typeof appRouter` works because types and values share one module graph. When our server and client compile to different targets (LLVM, JS), does the client depend on the server's type by hash, and does that make the server's implementation part of the client's build input? ([§14](../../design.md#14-compilation-and-interop))
9. **Interop.** When we emit `.d.ts` for TypeScript consumers, do refined types become typia-style phantom tags, effect `Schema` values, or both? ([§14](../../design.md#14-compilation-and-interop), [overview, question 6](assessment.md#questions-for-us))
10. **Interpreter extension.** effect adds an interpreter by adding an annotation key every declaration may need. Is a derivation in our language a type-directed function (`derive Codec for T`) whose missing cases are compile errors instead? ([§6.4](../../design.md#64-derivation))
11. **Multi-shot.** Generators cannot resume twice. Do our handlers allow multi-shot continuations for search (the verifier) while the runtime uses one-shot? ([open question 11](../../design.md#open-question-11-continuations))

---

## Sources

Read in full:

- TypeScript handbook (from `microsoft/TypeScript-Website`, branch `v2`, `packages/documentation/copy/en/`, fetched 2026-12-20): [Creating Types from Types](https://www.typescriptlang.org/docs/handbook/2/types-from-types.html), [Keyof](https://www.typescriptlang.org/docs/handbook/2/keyof-types.html), [Typeof](https://www.typescriptlang.org/docs/handbook/2/typeof-types.html), [Indexed Access](https://www.typescriptlang.org/docs/handbook/2/indexed-access-types.html), [Conditional Types](https://www.typescriptlang.org/docs/handbook/2/conditional-types.html), [Mapped Types](https://www.typescriptlang.org/docs/handbook/2/mapped-types.html), [Template Literal Types](https://www.typescriptlang.org/docs/handbook/2/template-literal-types.html); reference [JSX](https://www.typescriptlang.org/docs/handbook/jsx.html)
- TypeScript release notes: [4.0](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-0.html) Variadic Tuple Types; [4.1](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-1.html) Recursive Conditional Types; [4.5](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-5.html) Tail-Recursion Elimination on Conditional Types; [4.7](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-7.html) `infer extends`; [4.8](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-8.html) improved `infer` in template string types; [5.0](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-5-0.html) Decorators (incl. differences with legacy, well-typed decorators); [5.2](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-5-2.html) Decorator Metadata
- TypeScript reference: [Decorators](https://www.typescriptlang.org/docs/handbook/decorators.html) (legacy model, Metadata section)
- TC39: [proposal-decorators README](https://github.com/tc39/proposal-decorators) (Introduction, Detailed Design, Class Methods, Access and Metadata Sidechanneling, FAQ); [proposal-decorator-metadata README](https://github.com/tc39/proposal-decorator-metadata) (Overview, Detailed Design, Inheritance)
- [ts-patch README](https://github.com/nonara/ts-patch) (v4: configuration, source and program transformers, diagnostics, compatibility direction)
- [Bun: Macros](https://bun.sh/docs/bundler/macros) (from `oven-sh/bun` `docs/bundler/macros.mdx`)
- [unplugin-macros README](https://github.com/unplugin/unplugin-macros) (usage, function arguments, `MacroContext`, runners)
- [babel-plugin-macros author docs](https://github.com/kentcdodds/babel-plugin-macros/blob/main/other/docs/author.md) (filename rule, function API, config, errors)
- [typia README](https://github.com/samchon/typia); [ts-runtime-checks README](https://github.com/GoogleFeud/ts-runtime-checks) (through markers, `Assert`, `Check`); [Deepkit README](https://github.com/deepkit/deepkit-framework)

Read via page summaries (WebFetch):

- typia: [Special Tags](https://typia.io/docs/validators/tags/), [Setup](https://typia.io/docs/setup/)
- Deepkit: [Reflection](https://deepkit.io/documentation/runtime-types/reflection), [Bytecode](https://deepkit.io/documentation/runtime-types/bytecode)
- [zod API](https://zod.dev/api) (inference, recursion, pick/omit/extend, template literals, brands)
- [ArkType: Your first type](https://arktype.io/docs/intro/your-first-type)
- [tRPC quickstart](https://trpc.io/docs/quickstart)
- [Prisma: operating against partial structures of model types](https://www.prisma.io/docs/orm/prisma-client/type-safety/operating-against-partial-structures-of-model-types)
- MDN: [Function.prototype.toString](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Function/toString), [Proxy](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Proxy)
- GitHub search results only (pages not opened): [TypeScript #33304](https://github.com/microsoft/TypeScript/issues/33304), [PR #45310](https://github.com/microsoft/TypeScript/pull/45310)

Library source in this repo's `node_modules/.pnpm/`:

- `typescript@6.0.3/lib/typescript.js` (limit sites: `instantiationDepth === 100`, `instantiationCount >= 5e6`, `tailCount === 1e3`, `checkCrossProductUnion` `1e5`, tuple `1e4`; diagnostics 2321, 2589, 2590, 2799), `lib.es5.d.ts` (`TemplateStringsArray`), `lib.decorators.d.ts` (`ClassMethodDecoratorContext`)
- `hono@4.13.27/dist/types/types.d.ts` (`ParamKey`, `ParamKeys`, `ParamKeyToRecord`)
- `kysely@0.29.6/dist/parser/select-parser.d.ts`
- `drizzle-orm@1.0.0-rc.5/table.d.ts`, `column.d.ts`, `operations.d.ts`
- `arktype@2.2.8/out/parser/string.d.ts`, `reduce/static.d.ts`
- `type-fest@5.8.0/source/sum.d.ts`, `paths.d.ts`
- `effect@4.2.0/src/SchemaAST.ts` (module doc, `AST` union), `SchemaRepresentation.ts` (`toRepresentation`, `fromRepresentation` and their docs), `HKT.ts`
- `@types+react@19.2.18/node_modules/@types/react/index.d.ts`

This repo: `scripts/generate-api-reference.ts`, `scripts/lint-providers.ts` (`tsrs/ast` imports); `packages/alchemy/src/Output.ts` (`interpolate`); `packages/aws/src/SQS/Queue.ts` (`QueueArn`); [effects.md](effects.md#a-bindingservice) for the `bind` and `Output.interpolate` call sites; `packages/domain/src/Event.ts` (`make`); `crates/symbolic/src/optic.rs` (line count).

effect v4 guides (all 110 pages read; section list on [overview.md](assessment.md#sources)). Behind §7: Schema [Introduction](https://effect.website/docs/v4/schema/introduction), [Getting Started](https://effect.website/docs/v4/schema/getting-started), [Basic Usage](https://effect.website/docs/v4/schema/basic-usage), [Advanced Usage](https://effect.website/docs/v4/schema/advanced-usage), [Annotations](https://effect.website/docs/v4/schema/annotations), [Transformations](https://effect.website/docs/v4/schema/transformations), [Filters](https://effect.website/docs/v4/schema/filters), [Classes](https://effect.website/docs/v4/schema/classes), [Default Constructors](https://effect.website/docs/v4/schema/default-constructors), [Projections](https://effect.website/docs/v4/schema/projections), [Canonical Codecs](https://effect.website/docs/v4/schema/canonical-codecs), [Effect Data Types](https://effect.website/docs/v4/schema/effect-data-types), [JSON Schema](https://effect.website/docs/v4/schema/json-schema), [Arbitrary](https://effect.website/docs/v4/schema/arbitrary), [Equivalence](https://effect.website/docs/v4/schema/equivalence), [Formatter](https://effect.website/docs/v4/schema/formatter), [Standard Schema](https://effect.website/docs/v4/schema/standard-schema), [Error Messages](https://effect.website/docs/v4/schema/error-messages), [Error Formatters](https://effect.website/docs/v4/schema/error-formatters), [Compilers](https://effect.website/docs/v4/schema/compilers); [Pattern Matching](https://effect.website/docs/v4/code-style/pattern-matching), [Do simulation](https://effect.website/docs/v4/code-style/do), [Using Generators](https://effect.website/docs/v4/getting-started/using-generators), [Building Pipelines](https://effect.website/docs/v4/getting-started/building-pipelines), [Data](https://effect.website/docs/v4/data-types/data), [Option](https://effect.website/docs/v4/data-types/option), [Result](https://effect.website/docs/v4/data-types/result), [Equivalence](https://effect.website/docs/v4/behaviour/equivalence), [Order](https://effect.website/docs/v4/behaviour/order).

effect source, `effect@4.2.0/src/`: `SchemaAST.ts` (`AST` union, node fields), `Schema.ts`, `Optic.ts` (`Iso`, `Lens`, `Prism`, `Optional`, `Traversal`, `fromChecks`, examples), `Match.ts`, `internal/matcher.ts` (`makePredicate`), `Pipeable.ts` (overloads, `pipeArguments`).

Not verified:

- Every block marked **(sketch)** (`Paths`/`Get`, `KeysOfType`, `Curry`, the SQL `Select` parser, `DeepPartial`, the ts-patch `typeName` transformer, the proxy DSL, the `Validate` error trick, `OptionTypeLambda`) was not compiled.
- The emitted code shown for typia and Deepkit's `validate(input, [() => __ΩUser])` call are abridged or paraphrased from their docs, not produced by running the tools.
- That the Go compiler (TypeScript 7) keeps the same limit numbers as 6.0.3.
- The hover results shown in comments for Hono, Kysely, Drizzle and Prisma follow from the type definitions read, but were not observed in an editor.
- Not read: the TC39 decorators `EXTENSIONS.md`, ttsc's own docs, TypeScript's `isolatedDeclarations` notes, the TC39 type-annotations proposal, and the docs for Valibot, GraphQL Codegen and ts-morph.
