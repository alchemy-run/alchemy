# TypeScript + effect: assessment

The research assessment: status, what to take and leave, open questions, sources. For the code-first tour see [overview](overview.md); for the syntax see [syntax](syntax.md).

| | |
| --- | --- |
| What it is | One language in practice: TypeScript, a structurally and unsoundly typed superset of JavaScript whose types are erased, plus effect v4, a library that adds typed effects (`Effect<A, E, R>`), fibers, scopes, services, Layers, schedules, streams, Schema codecs and durable workflows. Alchemy is written in both and rarely uses one without the other |
| Version / status read | `typescript@7.1.0-beta` (Go port), `tsrs@7.1.0-beta.tsrs3` (Rust port, this repo's checker), `effect@4.2.0` (`node_modules/.pnpm/effect@4.2.0`, from `pnpm-workspace.yaml`); checker limits read from `typescript@6.0.3`; 7.1 is at RC (2026-12-04); effect's v4 guides fetched 2026-12-20 |
| Who makes it | TypeScript: Microsoft. effect: the Effect (effect-ts) maintainers. Alchemy is written in both |
| Related | [design](../../design.md), [concepts](../../concepts.md) |

TypeScript has the most expressive *practical* type-level language of any mainstream language, over an unsound, erased type system and JavaScript's value model. effect turns that type language into an effect system: success, failure and requirements as three checked channels, services resolved by Layers, structured concurrency, and Schema as a reflected type with a dozen derived interpreters. We want the type-level power and effect's model, made native; we must avoid the erasure, the holes, the string-keyed runtime and the JavaScript values underneath. It is also the hardest thing our verifier has had to interpret ([design.md §1](../../design.md#1-requirements)).

Snippets across these pages are copied from the TypeScript handbook, the effect v4 docs, installed source or this repo unless marked **(sketch)**. Imports are omitted.

---

## Core ideas

### 1. Literal types and `const` inference

A literal is a type with one value; `as const` and `const` type parameters keep literals instead of widening. → [type-system](type-system.md#unions-and-literal-types)

```ts
let a = "GET"            // string
const b = "GET"          // "GET"
const point = [3, 4] as const          // readonly [3, 4]
```

### 2. Discriminated unions with flow narrowing

A shared literal field discriminates a union, and the checker narrows through `if`, `switch` and stored conditions; effect's `_tag` convention, `Match.exhaustive` and `catchTag` are built on it. → [type-system](type-system.md#control-flow-narrowing)

```ts
type Shape = { kind: "circle"; radius: number } | { kind: "square"; side: number }
// switch (s.kind) { case "circle": s.radius … }   default: const never_: never = s
```

### 3. Type-level computation in the checker

Mapped, conditional and template-literal types form a value-less language that runs during checking, with budgets instead of termination. → [metaprogramming](metaprogramming.md#1-type-level-computation)

```ts
type Getters<T> = { [K in keyof T as `get${Capitalize<K & string>}`]: () => T[K] }
type Port<S>    = S extends `${string}:${infer P extends number}` ? P : never
```

### 4. Types derived from values

Write data or a schema once, check it with `satisfies`, derive every type with `typeof`. → [metaprogramming](metaprogramming.md#2-derived-structural-types)

```ts
const User = z.object({ name: z.string() })
type User  = z.infer<typeof User>       // { name: string }
```

### 5. Structural, unsound and erased

Assignability is by shape, `any`/casts/`!` escape the checker, and annotations never change run-time behaviour. → [type-system](type-system.md#soundness-and-holes)

```ts
const u = { id: 1 } as unknown as { id: string }   // compiles
```

### 6. Metaprogramming lives outside the compiler

The checker never runs user code; decorators, transformers, macros and codegen run in other tools and can't change types. → [metaprogramming](metaprogramming.md#3-compile-time-code-execution)

```ts
import { commit } from "./git.ts" with { type: "macro" }   // Bun runs this at bundle time
```

### 7. `Effect<A, E, R>`: three checked channels

Success, typed failure and required services are covariant phantom channels that accumulate as unions on sequencing and shrink on handling; defects stay out of the type. → [effects](effects.md#1-the-model), [type-system](type-system.md#effects-type-level-layer)

```ts
// Effect<Receipt, NotFound | Declined, Db | Payments>
const recovered = request.pipe(Effect.catchTag("NetworkError", () => Effect.succeed("cached")))
// Effect<string, ValidationError>: NetworkError removed from E
```

### 8. `R` is a capability set; Layers build it

A service key is an effect that requires itself; a Layer is a constructor whose own requirements never leak into the service it builds, memoized once per graph. Services with defaults (Clock, Random) never appear in `R`. → [effects](effects.md#5-services), [effects](effects.md#6-layers)

```ts
const LoggerLive = Layer.effect(Logger, Effect.gen(function* () {   // Layer<Logger, never, Config>
  const config = yield* Config
  return { log: (m: string) => Effect.log(`[${config.level}] ${m}`) }
}))
const roll: Effect.Effect<number> = Random.nextIntBetween(1, 6)       // R = never
```

### 9. Fibers, scopes and structured concurrency

Every effect runs on a fiber; children die with parents; finalizers run in reverse when a scope closes; interruption is asynchronous with uninterruptible regions. → [effects](effects.md#3-fibers-and-structured-concurrency), [runtime](runtime.md#effects-runtime)

```ts
Effect.acquireRelease(createBucket, (bucket, exit) => Exit.isFailure(exit) ? deleteBucket(bucket) : Effect.void)
```

### 10. Schema: a run-time type with many interpreters

A schema value has a `Type`, an `Encoded` side and a reflected AST; decoders, encoders, guards, JSON Schema, arbitraries, equivalences and canonical codecs are derived from it. Its checks don't change the type. → [metaprogramming](metaprogramming.md#schema-is-a-run-time-type), [type-system](type-system.md#schema-type-encoded-and-directional-services)

```ts
type P = typeof Person.Type              // { readonly name: string; readonly since: Date }
Schema.toJsonSchemaDocument(Username).schema   // { type: "string", minLength: 2, maxLength: 20, pattern: … }
```

### 11. Generators as do-notation

`Effect.gen`/`Effect.fn` give imperative control flow over effects; `yield*` is bind, and the yielded union is where `E` and `R` are inferred. → [metaprogramming](metaprogramming.md#generators-as-do-notation)

```ts
const checkout = Effect.fn("checkout")(function* (id: string) {
  const user = yield* getUser(id)
  if (user.frozen) return yield* new Frozen()
  return yield* charge(user)
})
```

---

## What we take

One line each; the full list is on each page.

- Literal and union types with sound narrowing over canonical tags, `const` inference by default, `satisfies`, checked variance, TS-grade inference — [type-system.md](type-system.md#what-we-take).
- effect's channel algebra and `R` as an upper bound on what a handler may touch; `Type`/`Encoded` as two views of one declaration — [type-system.md](type-system.md#what-we-take).
- Type-level functions as ordinary total functions over `Row` and `Text`; single-source derivation; reified types as checked data with many interpreters; `comptime` macros — [metaprogramming.md](metaprogramming.md#what-we-take).
- The three-channel signature, services as keys, Layers as handlers, structured concurrency, defects vs failures, schedules as values, durable steps, `Effect.fn` traces — [effects.md](effects.md#what-we-take).
- `.d.ts` + ESM as the interop surface; a fiber runtime with an operation budget; functions over methods for tree shaking — [runtime.md](runtime.md#what-we-take).
- Diagnostics in the build an agent can read — [tooling.md](tooling.md#what-we-take).

## What we leave

- Every soundness hole, erasure, brands simulated by casts, variance and HKTs by encoding — [type-system.md](type-system.md#what-we-leave).
- A second value-less type language with budgets, parsers written twice, phantom refinements, compiler patches, `JSX.Element`'s black box, interpreters extended by annotation — [metaprogramming.md](metaprogramming.md#what-we-leave).
- `dual`'s run-time dispatch, mutable caches, configurable equality, string-keyed services, nondeterminism hidden behind References, `toJSON` wire forms, Schema transformations with arbitrary code — [effects.md](effects.md#what-we-leave).
- Results that depend on processing order, hashes cached by identity — [runtime.md](runtime.md#what-we-leave).
- Effect semantics enforced by lint rules instead of types — [tooling.md](tooling.md#what-we-leave).

## Questions for us

1. **Unions.** TS narrows over structural shapes and `typeof`; ours narrow over canonical tags. Do we keep TS's `in` narrowing over rows, and how do overlapping members behave? ([open question 6](../../design.md#open-question-6-unions-in-a-dependent-language))
2. **Literal default.** Should every binding infer its literal (Zig/TS `const` style) and widen only at an annotation, or should `const` type parameters stay opt-in?
3. **`satisfies` vs refinements.** Is `e satisfies T` just "check `e : T`, keep the principal type", or does it also emit an obligation when `T` is a refinement?
4. **Type-level errors.** TS reports instantiation traces. What does an error inside a type-level function look like when that function is ordinary code? ([§6.2](../../design.md#62-type-level-computation))
5. **JSX.** How much of the literal tree is in the inferred type by default, and how does a component widen it? ([open question 17](../../design.md#open-question-17-typed-dom-ergonomics), [§11.4](../../design.md#114-typed-dom))
6. **Interop codecs.** Our `.d.ts` output must say what crosses: do we emit branded TS types for `Decimal(2)`/`Nat`, effect `Schema`s, or both? ([§14](../../design.md#14-compilation-and-interop))
7. **Calling effect.** Do we wrap effect `Layer`s as `extern` handlers, and which effect types (`Option`, `Result`, `Duration`, `BigDecimal`) get first-class mappings? ([open question 19](../../design.md#open-question-19-trust-boundary))
8. **Pipe vs method syntax.** effect's `dual` exists to support both `f(x, y)` and `x.pipe(f(y))`. Do we want uniform call syntax resolved statically instead? ([open question 5](../../design.md#open-question-5-surface-syntax))
9. **References.** Do services with defaults exist, or must every effect name Clock and Random in its row and get a default handler at `main`? ([§1.1](../../design.md#11-javascripts-value-model), [effects.md](effects.md#questions-for-us))
10. **Structured concurrency in proofs.** effect's fiber start order and batching are scheduler facts. Is concurrency part of the verified semantics or opaque `Par`? ([open question 12](../../design.md#open-question-12-concurrency-in-the-verifier))

Metaprogramming questions (evaluators, fuel, distribution, reflection, macros, cross-boundary types, interpreter extension) are on [metaprogramming.md](metaprogramming.md#questions-for-us); effect questions (interruption, durable steps, Layer identity, STM) on [effects.md](effects.md#questions-for-us).

---

## Pages

- [type-system.md](type-system.md): values, numbers, functions, polymorphism, unions and literals, refinements, soundness holes; effect's type-level layer (variance, `R` as capabilities, error unions, Brand, Data, Option/Result/Exit, Schema `Type`/`Encoded`, `TypeLambda`, `Equal`/`Hash`, `Match`); scorecard
- [metaprogramming.md](metaprogramming.md): type-level computation, derived types, decorators/transformers/macros, run-time reflection, DSLs; effect's Schema AST and interpreters, annotations, compilers, `pipe`, generators as do-notation, optics, `Match`, `Data`; limits, scorecard
- [effects.md](effects.md): `Effect<A, E, R>`, errors and `Cause`, fibers and structured concurrency, scopes, services and References, Layers and memoization, schedules, streams, state and STM, config, batching, observability, workflows and clusters, `TestClock`, `dual`; how Alchemy uses them; the problems they cause a verifier
- [runtime.md](runtime.md): TypeScript 6/7 and `tsrs`, type ordering; effect's fiber loop, scheduler, hosts, HAMT/Chunk, cached hashes; bundling and tree shaking; wire crossing and the native verifier
- [tooling.md](tooling.md): `tsc`/`tsgo`/`tsrs`, the effect language service and lint rules, the debugger, Alchemy's own tools (test runner, docs generator, `crates/symbolic`)
- [memory.md](memory.md): the memory model: where values live in V8/JSC, the GC, aliasing and `readonly`, linearity, closures, `using` and effect's scopes and reference-counted Layers, concurrency, escape hatches, other targets

---

## Sources

TypeScript handbook and reference, read from the source of `https://www.typescriptlang.org/docs/` (repository `microsoft/TypeScript-Website`, branch `v2`, `packages/documentation/copy/en/`), fetched 2026-12-20.

Read in full (prose and code):

- Handbook: [The Handbook](https://www.typescriptlang.org/docs/handbook/intro.html), [Everyday Types](https://www.typescriptlang.org/docs/handbook/2/everyday-types.html), [Narrowing](https://www.typescriptlang.org/docs/handbook/2/narrowing.html), [Creating Types from Types](https://www.typescriptlang.org/docs/handbook/2/types-from-types.html), [Generics](https://www.typescriptlang.org/docs/handbook/2/generics.html) (incl. variance annotations), [Keyof](https://www.typescriptlang.org/docs/handbook/2/keyof-types.html), [Typeof](https://www.typescriptlang.org/docs/handbook/2/typeof-types.html), [Indexed Access](https://www.typescriptlang.org/docs/handbook/2/indexed-access-types.html), [Conditional Types](https://www.typescriptlang.org/docs/handbook/2/conditional-types.html), [Mapped Types](https://www.typescriptlang.org/docs/handbook/2/mapped-types.html), [Template Literal Types](https://www.typescriptlang.org/docs/handbook/2/template-literal-types.html)
- Reference: [Type Compatibility](https://www.typescriptlang.org/docs/handbook/type-compatibility.html), [JSX](https://www.typescriptlang.org/docs/handbook/jsx.html), [Decorators](https://www.typescriptlang.org/docs/handbook/decorators.html) (legacy model, Metadata section)
- Release notes, sections: [4.0](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-0.html) Variadic Tuple Types; [4.1](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-1.html) recursive conditional types, `noUncheckedIndexedAccess`; [4.4](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-4.html) aliased conditions; [4.5](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-5.html) tail-recursion elimination; [4.7](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-7.html) variance annotations, `infer extends`; [4.8](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-8.html) improved `infer` in template string types; [4.9](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-9.html) `satisfies`; [5.0](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-5-0.html) `const` type parameters, Decorators (incl. differences with legacy, well-typed decorators); [5.2](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-5-2.html) Decorator Metadata; [5.5](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-5-5.html) inferred type predicates; [6.0](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-6-0.html) `--stableTypeOrdering`, preparing for 7.0
- TC39: [proposal-decorators README](https://github.com/tc39/proposal-decorators) (Introduction, Detailed Design, Class Methods, Access and Metadata Sidechanneling, FAQ); [proposal-decorator-metadata README](https://github.com/tc39/proposal-decorator-metadata) (Overview, Detailed Design, Inheritance)
- [ts-patch README](https://github.com/nonara/ts-patch) (v4: configuration, source and program transformers, diagnostics, compatibility direction)
- [Bun: Macros](https://bun.sh/docs/bundler/macros) (from `oven-sh/bun` `docs/bundler/macros.mdx`)
- [unplugin-macros README](https://github.com/unplugin/unplugin-macros) (usage, function arguments, `MacroContext`, runners)
- [babel-plugin-macros author docs](https://github.com/kentcdodds/babel-plugin-macros/blob/main/other/docs/author.md) (filename rule, function API, config, errors)
- [typia README](https://github.com/samchon/typia); [ts-runtime-checks README](https://github.com/GoogleFeud/ts-runtime-checks) (through markers, `Assert`, `Check`); [Deepkit README](https://github.com/deepkit/deepkit-framework)

Read as prose only (code blocks skipped):

- Handbook: [The Basics](https://www.typescriptlang.org/docs/handbook/2/basic-types.html), [More on Functions](https://www.typescriptlang.org/docs/handbook/2/functions.html), [Object Types](https://www.typescriptlang.org/docs/handbook/2/objects.html), [Type Declarations](https://www.typescriptlang.org/docs/handbook/2/type-declarations.html), [Understanding Errors](https://www.typescriptlang.org/docs/handbook/2/understanding-errors.html)
- Reference: [Type Inference](https://www.typescriptlang.org/docs/handbook/type-inference.html), [Utility Types](https://www.typescriptlang.org/docs/handbook/utility-types.html), [Advanced Types](https://www.typescriptlang.org/docs/handbook/advanced-types.html)

Headings only (not read in full; nothing in these pages depends on them):

- Handbook: Classes, Modules. Reference: Declaration Merging, Decorators, Enums, Iterators and Generators, Mixins, Namespaces, Namespaces and Modules, Symbols, Triple-Slash Directives, Variable Declarations. The handbook's "TypeScript for X programmers" intros, the declaration-files guide, the modules reference and the tsconfig reference were not read.
- Release notes 4.0, 4.2, 4.3, 4.6, 4.8, 5.1–5.4, 5.6–5.9: section headings only (used for the narrowing table and `NoInfer`).

TypeScript 7:

- [Announcing TypeScript 7.0](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/) (read via summary), [TypeScript blog index](https://devblogs.microsoft.com/typescript/) (7.0 Beta/RC/release and 7.1 RC dates)
- Secondary: [InfoQ, TypeScript 7.0 released](https://www.infoq.com/news/2026/08/typescript-7-released/)

effect v4 guides at `https://effect.website/docs/v4/`, fetched 2026-12-20. The site serves each page as Markdown at `<page>.md`; the guide pages were discovered by crawling every link from the sidebar and from each page, and **all 110 guide pages were read in full** (prose and code; import lines and lines repeated verbatim within a page were collapsed before reading). Each page's Sources links the guide pages behind it; by section:

- Onboarding and Getting Started (11 pages, incl. Devtools), Error Management (12), Requirements Management (4), Resource Management (2), Concurrency (7), State Management (3), Scheduling (4), Streams (6) and Sinks (4), Schema (20), Data Types (11: BigDecimal, Cause, Chunk, Data, DateTime, Duration, Exit, HashSet, Option, Redacted, Result), Behaviour (Equivalence, Order), Traits (Equal, Hash), Code Style (Branded Types, Control Flow, Do, Dual, Guidelines, Pattern Matching), Observability (4), Platform (6), Caching (2), Batching, Configuration, Runtime, TestClock.
- Not read page by page: the generated API reference (`/docs/v4/api`, ~560 entries for the `effect` package alone plus 40+ other packages). The installed source was read instead for the modules these pages rely on.
- Earlier version of this research had read 9 guide pages via summaries; those are superseded by the full read.

effect source, `node_modules/.pnpm/effect@4.2.0/node_modules/effect/` (`"version": "4.2.0"`): `src/Effect.ts` (interface, `Variance`, `EffectUnify`, `EffectTypeLambda`, `gen`, `tx`, `dual` predicates), `Function.ts` (`dual`), `Types.ts`, `Context.ts`, `Layer.ts`, `Cause.ts`, `Exit.ts`, `Data.ts`, `Brand.ts`, `Equal.ts`, `Hash.ts`, `HKT.ts`, `Chunk.ts`, `Clock.ts`, `Random.ts`, `Scheduler.ts`, `Optic.ts`, `Match.ts`, `Pipeable.ts`, `TxRef.ts`, `BigDecimal.ts` (`make`, `toJSON`), `Schema.ts` (`Bottom`, `Codec`, `decodeTo`, `withDecodingDefaultKey`), `SchemaAST.ts`, `SchemaTransformation.ts`, `SchemaRepresentation.ts`, `internal/effect.ts` (`FiberImpl.runLoop`), `internal/hashMap.ts`, `internal/matcher.ts`, `internal/fiberCachedKeys.ts`, `workflow/{Workflow,Activity,DurableClock,WorkflowEngine}.ts`; `ai-docs/src/` (Effect.fn, Context.Reference, cluster entities). Details per page in each page's Sources.

Other libraries, read via page summaries (WebFetch):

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
- `hono@4.13.27/dist/types/types.d.ts`; `kysely@0.29.6/dist/parser/select-parser.d.ts`; `drizzle-orm@1.0.0-rc.5/table.d.ts`, `column.d.ts`, `operations.d.ts`; `arktype@2.2.8/out/parser/string.d.ts`, `reduce/static.d.ts`; `type-fest@5.8.0/source/sum.d.ts`, `paths.d.ts`
- `@types+react@19.2.18/node_modules/@types/react/index.d.ts`

This repo:

- `packages/aws/src/SQS/Queue.ts`, `SendMessage.ts`, `SendMessageHttp.ts`, `BindingHttp.ts`
- `packages/alchemy/src/Input.ts`, `Binding.ts`, `Resource.ts`, `Provider.ts`, `Stack.ts`, `Output.ts` (`interpolate`)
- `packages/domain/src/Aggregate.ts`, `Event.ts`, `Verify.ts`, `Native.ts`, `Prove/internal/Value.ts`
- `examples/cloudflare-domain/packages/domain/src/Account/Account.aggregate.ts`, `WithdrawMoney.command.ts`, `Money.ts`
- `crates/symbolic/README.md` and `src/` file list
- `scripts/generate-api-reference.ts`, `scripts/lint-providers.ts` (`tsrs/ast` imports)
- `package.json`, `tsconfig.json`, `oxlint.config.ts`, `pnpm-workspace.yaml` (versions, tooling)
- **Not found:** `packages/domain/src/internal/Wire.ts` (cited by design.md §1.4) does not exist in this checkout, and `crates/symbolic` exists without the `ports/` directory design.md §1.3 describes (those live on branch `symbolic-compat`); the `$library` wire format is described from design.md, and the `{ _id, value, scale }` shape is verified from effect's `BigDecimal.toJSON`.

Not verified:

- Every block marked **(sketch)** on any page was not compiled; no `tsc`/`tsrs`, test or build was run for this research. effect snippets copied from the docs were not re-run; their `// =>` results are the docs' own.
- The emitted code shown for typia and Deepkit's `validate(input, [() => __ΩUser])` call are abridged or paraphrased from their docs, not produced by running the tools.
- That the Go compiler (TypeScript 7) keeps the same limit numbers as 6.0.3.
- The hover results shown in comments for Hono, Kysely, Drizzle and Prisma follow from the type definitions read, but were not observed in an editor.
- Not read: the TC39 decorators `EXTENSIONS.md`, ttsc's own docs, TypeScript's `isolatedDeclarations` notes, the TC39 type-annotations proposal, and the docs for Valibot, GraphQL Codegen and ts-morph.
