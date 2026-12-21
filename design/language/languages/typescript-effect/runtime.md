# TypeScript + effect: runtime, compilers, interop

TypeScript compiles to JavaScript by erasing types (see [type-system.md](type-system.md#soundness-and-holes)), so the run-time story is JavaScript's plus effect's: a fiber interpreter, persistent collections with cached hashes, and a library designed around tree shaking. This page covers the compilers this repo runs, the parts of effect's runtime a verifier has to model, bundling, and what happens to library values when they cross a wire. Editor and lint tooling is on [tooling.md](tooling.md).

---

## TypeScript 7 and the native compilers

| Version | Date | What matters to us |
| --- | --- | --- |
| 6.0 | 2026-03-23 | Last JS-based compiler; `strict` on by default; `--stableTypeOrdering` previews 7.0's deterministic ordering (up to 25% slower) |
| 7.0 | 2026-07-08 | Go port ("about 10x"); 4 parallel checkers by default (`--checkers`, `--builders`, `--singleThreaded`); `stableTypeOrdering` always on; **no programmatic API** (promised for 7.1); template-literal `infer` splits by code point |
| 7.1 | RC 2026-12-04 | API returns |

### Type ordering

Before 7.0, declaration output depended on what the checker saw first.

```ts
// 6.0 notes: declaration output depended on what the checker saw first
const x = 500
export function foo(c: boolean) { return c ? 100 : 500 }   // .d.ts: 500 | 100 (6.0), 100 | 500 (7.0)
```

The 7.0 announcement still warns that *"in rare cases, varying the number of `--checkers` may surface order-dependent results."*

### This repo's toolchain

This repo runs `tsrs`, a Rust port with `tsc`'s flags (`pnpm exec tsrs -b`), and the docs generator parses with `tsrs/ast`. Nothing in this toolchain changes the semantics on [type-system.md](type-system.md); it changes speed and ordering only. The Go port's lack of a JS API also breaks compiler-patching metaprogramming (ts-patch, Deepkit); see [metaprogramming.md](metaprogramming.md#3-compile-time-code-execution). effect's own docs require "TypeScript 5.9 or newer. TypeScript 7 is recommended."

---

## effect's runtime

### A fiber is an interpreter loop with an operation budget

`runFork` creates a root fiber; the fiber evaluates primitives from a stack until it finishes or must yield. After 2048 operations (`MaxOpsBeforeYield`, a Reference) the scheduler asks it to yield, so long synchronous effects do not starve others.

```ts
// effect/src/internal/fiberCachedKeys.ts
export const defaultMaxOpsBeforeYield = 2048

// effect/src/internal/effect.ts, FiberImpl.runLoop (abridged)
while (true) {
  this.currentOpCount++
  if (!resuming && !yielding && !cache.preventYield && cache.scheduler.shouldYield(this)) {
    yielding = true
    current = this.yieldNow(current, 0, true)
  } else {
    current = cache.tracerContext ? cache.tracerContext(current, this) : current[evaluate](this)
  }
  if (current === Yield) { /* return the exit, or suspend */ }
}
```

A thrown exception inside the loop becomes a defect; a value that is not an effect dies with `"Fiber.runLoop: Not a valid effect"`.

### The scheduler picks a host timer

`MixedScheduler` batches tasks and resumes them on `setImmediate` where it exists, otherwise `setTimeout(f, 0)` (the source notes browsers clamp nested zero timeouts to 4 ms); in `"sync"` execution mode it uses microtasks.

```ts
// effect/src/Scheduler.ts
export interface Scheduler {
  readonly executionMode: "sync" | "async"
  shouldYield(fiber: Fiber.Fiber<unknown, unknown>): boolean
  makeDispatcher(): SchedulerDispatcher
}
// MixedScheduler.shouldYield: fiber.currentOpCount >= fiber.cache.maxOpsBeforeYield
```

Consequences a verifier must face: forked fibers start "after the current fiber completes or yields", request batches are "requests started together, in the same synchronous run of the fiber", and `runSync` discovers async work only by running into it ([effects.md](effects.md#3-fibers-and-structured-concurrency)).

### Hosts close scopes differently

| Host | Root scope closes on | Notes |
| --- | --- | --- |
| `NodeRuntime.runMain` / `BunRuntime` / `BrowserRuntime` | exit, or `SIGINT` (interrupts, runs finalizers, sets exit code) | `teardown` customizes the exit code |
| `ManagedRuntime` | `dispose()` | keeps a failed Layer build forever |
| Cloudflare Worker (this repo) | never: no teardown hook | per-request `Scope` finalizers go to `ctx.waitUntil` |
| Lambda (this repo) | best-effort 500 ms on `SIGTERM` | via an internal extension |

The last two rows come from this repo's AGENTS.md ("Isolate scope vs request scope"): Layers are built once per instance, so disposable resources must be acquired per request.

### Persistent collections are trees with caches

`HashMap` and `HashSet` are HAMTs; `Chunk` is a tree of backing variants so concatenation is cheap. Equal values can have different shapes.

```ts
// effect/src/Chunk.ts
export interface Chunk<out A> extends Iterable<A>, Equal.Equal, Pipeable, Inspectable { backing: Backing<A> }
type Backing<A> = IArray<A> | IConcat<A> | ISingleton<A> | IEmpty | ISlice<A>
```

"Use Chunk Only for Repeated Concatenation… using `Chunk` may introduce unnecessary overhead" (docs, Chunk). `Chunk.fromArrayUnsafe` shares the caller's array; `MutableHashMap`/`MutableHashSet` are the in-place variants.

### Hashes and equality are cached

`Hash.hash` caches every object's hash in a `WeakMap`; objects without structure (functions, opted-out values) get a **random** hash, also cached. `Equal.equals` caches pairwise results.

```ts
// effect/src/Hash.ts (abridged)
if (byReferenceInstances.has(self)) return random(self)
const cached = hashCache.get(self)
if (cached !== undefined) return cached
/* … structure / Map / Set / bytes / Hash.symbol … */
hashCache.set(self, h)

export const random = (self) => {
  let h = randomHashCache.get(self)
  if (h === undefined) randomHashCache.set(self, h = optimize((Math.random() * 0x100000000) | 0))
  return h
}
```

So hash values are not stable across processes for anything holding a function or a by-reference value, mutation after first hashing silently corrupts sets and maps, and Map/Set comparison is "O(n²) when every hash collides" (source, `Equal.ts`).

### Schema runs through an interpreter or generated code

Parsers interpret the AST; the JIT compiler generates JavaScript with `new Function` and falls back when CSP blocks it; the AOT compiler writes a module that must match the exact schema objects at install time ([metaprogramming.md](metaprogramming.md#schema-compilers-new-function-at-run-time)).

---

## Bundling and tree shaking

effect is shaped for bundlers: one function per operation, no methods on prototypes beyond `pipe`, and namespace modules that a bundler can prune.

```ts
import { Effect } from "effect"          // named import
import * as Effect from "effect/Effect"  // namespace import (this repo's lint prefers it)
```

"Functions are tree shakeable, while methods are not… Named imports may generate tree shaking issues when a bundler doesn't support deep scope analysis" (docs, Importing Effect). The guides list Rolldown, Rollup and Webpack 5+ as safe.

This repo adds its own rules on top:

| Rule (AGENTS.md / memory) | Why |
| --- | --- |
| No static Layers on service classes; export `<Service>Live` | a static field keeps the Layer and its imports alive |
| Runtime-only code under `if (globalThis.__ALCHEMY_RUNTIME__)` / `__ALCHEMY_GATEWAY__` | bundler defines remove deploy-only or gateway-only code |
| Worker code must not import deploy-only modules from live Layer code | they crash Worker bundles |

Durable-execution engines add a constraint: Effect workflow steps replay by name, so a bundle change that renames an activity changes the journal key ([effects.md](effects.md#13-durable-workflows-and-clusters-effectworkflow-effectcluster)).

---

## Wire crossing loses library types ([§1.4](../../design.md#14-crossing-between-real-code-and-the-engine))

`BigDecimal` is an object made with `Object.create(Proto)`; `JSON.stringify` calls its `toJSON`, and what comes back from `JSON.parse` is a plain record with no prototype, no `Equal`, no arithmetic.

```ts
// effect/src/BigDecimal.ts
toJSON(this: BigDecimal) {
  return { _id: "BigDecimal", value: String(this.value), scale: this.scale }
}

const d = BigDecimal.make(105n, 2)
const back = JSON.parse(JSON.stringify(d))      // { _id: "BigDecimal", value: "105", scale: 2 }
BigDecimal.isBigDecimal(back)                    // false
Equal.equals(d, BigDecimal.make(1050n, 3))       // true: equality normalizes, the bytes differ
```

effect's answer is to derive a wire codec per schema rather than rely on `toJSON`: `Schema.toCodecJson(Schema.Option(...))` encodes `{ _tag: "Some", value: "1" }`, `Schema.Duration` encodes `{ _tag: "Millis", value: 2000 }`, and `Schema.Redacted` can refuse to encode (`disallowJsonEncode: true`). The two forms disagree for the same value.

```ts
Schema.decodeUnknownSync(Schema.BigDecimalFromString)(".124")   // docs output: { _id: 'BigDecimal', value: '124', scale: 3 }
```

The prover therefore keeps its own tagged mirror of each library type:

```ts
// packages/domain/src/Prove/internal/Value.ts
readonly kind: "Event" | "Rejection" | "Command" | "Option" | "Duration" | "Result"
  | "BigDecimal" | "HashSet" | "HashMap" | "Data" | "Ref" | "Rational" | "Redacted" | ...
// `BigDecimal`: kept in its one field, `value`: the text of a decimal the prover knows,
//  or a real number of the solver's.
```

Our requirement: the wire form *is* the canonical encoding, derived from the type on both sides, with decode∘encode = id proved once per codec ([§6.4](../../design.md#64-derivation)).

### The native verifier reads source, not values

`crates/symbolic` (now in this checkout) parses the model's file with oxc, lowers each handler to its own IR, and evaluates it; TypeScript only sends one request with the commands callers can send and the values each schema allows. It reproduces JavaScript's numbers exactly and reports what it does not follow.

```text
crates/symbolic/README.md
| lower.rs | Parses the model's file with oxc and lowers each handler once to `ir`. |
| eval.rs  | Runs lowered code. An effect asks its `Host`, the engine, what a command or a saga does. |
| prove.rs | Proves what an aggregate declares of itself: runs `decide` and `evolve` … and asks z3. |

"A number is what it is to JavaScript: zero is negative zero and `NaN` is not itself … Whether two objects
are one and the same is not followed, and `==` is read only against `null`: both are reported as code that
was not run."
```

---

## What we take

- **`.d.ts` + ESM output** as the interop surface back to TypeScript ([§14](../../design.md#14-compilation-and-interop)).
- **A fiber runtime with an operation budget and structured scopes** as the shape of our effect runtime ([§7.5](../../design.md#75-runtime)).
- **Functions over methods** so dead code is removable, and **per-schema derived wire codecs** instead of `toJSON`.

## What we leave

- Type-checker results that depend on processing order (the 6.0/7.0 ordering story): our canonical forms make order irrelevant by construction.
- Hash values cached by object identity, random hashes for functions, results that break on mutation: our values are immutable and hash by canonical bytes ([§1.1](../../design.md#11-javascripts-value-model)).
- Scheduling as an implementation detail of host timers; two wire forms for one value (`toJSON` vs the derived codec).
- `new Function` as an optimization path.

---

## Sources

- [TypeScript 6.0 release notes](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-6-0.html) (`--stableTypeOrdering`, preparing for 7.0)
- [Announcing TypeScript 7.0](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/) (read via summary), [TypeScript blog index](https://devblogs.microsoft.com/typescript/) (7.0 Beta/RC/release and 7.1 RC dates)
- Secondary: [InfoQ, TypeScript 7.0 released](https://www.infoq.com/news/2026/08/typescript-7-released/)
- effect v4 guides (all read; section list on [overview.md](assessment.md#sources)). Behind this page: [Installation](https://effect.website/docs/v4/getting-started/installation), [Importing Effect](https://effect.website/docs/v4/getting-started/importing-effect), [Running Effects](https://effect.website/docs/v4/getting-started/running-effects), [Runtime](https://effect.website/docs/v4/runtime), [Platform Runtime](https://effect.website/docs/v4/platform/runtime), [Guidelines](https://effect.website/docs/v4/code-style/guidelines) (`runMain`), [Fibers](https://effect.website/docs/v4/concurrency/fibers), [Batching](https://effect.website/docs/v4/batching), [Chunk](https://effect.website/docs/v4/data-types/chunk), [HashSet](https://effect.website/docs/v4/data-types/hash-set), [Equal](https://effect.website/docs/v4/trait/equal), [Hash](https://effect.website/docs/v4/trait/hash), [BigDecimal](https://effect.website/docs/v4/data-types/bigdecimal), [Schema canonical codecs](https://effect.website/docs/v4/schema/canonical-codecs), [Schema effect data types](https://effect.website/docs/v4/schema/effect-data-types), [Schema transformations](https://effect.website/docs/v4/schema/transformations), [Schema compilers](https://effect.website/docs/v4/schema/compilers)
- effect source, `effect@4.2.0/src/`: `internal/effect.ts` (`FiberImpl`, `runLoop`), `internal/fiberCachedKeys.ts` (`defaultMaxOpsBeforeYield`), `Scheduler.ts` (`Scheduler`, `MixedScheduler`, `MaxOpsBeforeYield`), `Chunk.ts` (`Backing`), `Hash.ts` (`hash`, `random`), `Equal.ts` (pairwise cache, gotchas), `internal/hashMap.ts`, `BigDecimal.ts` (`toJSON`)
- This repo: `packages/domain/src/Prove/internal/Value.ts`, `packages/domain/src/Native.ts` (header), `crates/symbolic/README.md`, `crates/symbolic/src/` (file list and line counts), `pnpm-workspace.yaml` (versions), `AGENTS.md` (isolate vs request scope, sandbox gateways)
- **Not found:** `packages/domain/src/internal/Wire.ts` (cited by design.md §1.4) does not exist in this checkout; `crates/symbolic` now does, but without the `ports/` directory design.md §1.3 mentions. The `$library` wire format is described from design.md, and the `{ _id, value, scale }` shape is verified from effect's `BigDecimal.toJSON`.
- Not verified: the hosts table rows for Workers and Lambda are from AGENTS.md, not re-checked in code; the `runLoop` excerpt is abridged; that renaming an activity changes its journal key is inferred from `Activity.make`'s `name` and the engines' docs, not tested.
