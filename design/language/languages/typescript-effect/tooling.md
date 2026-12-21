# TypeScript + effect: tooling

Compilers, the effect language service, linting, and the tools this repo built because neither TypeScript nor effect could say what it needed. Compiler semantics (ordering, the 7.0 API gap) are on [runtime.md](runtime.md#typescript-7-and-the-native-compilers). Back to [overview](overview.md).

---

## Compilers

| Tool | What it is | Used here |
| --- | --- | --- |
| `tsc` 6.0 | The JavaScript compiler, with a programmatic API | reference check only (`pnpm exec tsc -b`) |
| TypeScript 7 / `tsgo` | Go port, ~10×, no JS API until 7.1 | through `@effect/tsgo` |
| `tsrs` `7.1.0-beta.tsrs3` | Rust port with `tsc`'s flags | the type check: `"tsc": "tsrs"`, `tsrs -b` |
| `tsrs/ast` | Its parser as a library | docs generator, provider linter |

```jsonc
// package.json (this repo)
"typecheck": "pnpm ensure:built && tsrs -b && …",
"prepare:patch": "effect-tsgo patch --oxlint --tsrs --no-typescript --skip-missing",
```

## The effect language service

effect ships its diagnostics as a patched TypeScript-Go, `@effect/tsgo`, enabled as a `tsconfig` plugin. It adds quick info for `yield*`, Layer dependency graphs, completions for `Context.Service` and `Data.TaggedError`, and refactors (async → `Effect.fn`, "Layer Magic" to compose layers).

```jsonc
// tsconfig.json (this repo): diagnostics come from oxlint instead
"plugins": [{ "name": "@effect/language-service", "diagnostics": false }]
```

```ts
// docs, Devtools: the first diagnostic a new install shows
Effect.log("Hello world!")
// ^- should be run or assigned to a variable!
```

## Lint rules as a second effect system

The same checks run in oxlint's type-aware mode (`effecttsgo` plugin). This repo's config names 111 of them: 102 as errors, 9 turned off (among them `leaking-requirements` and `strict-effect-provide`). Many approximate things a language with native effects would make type errors: floating effects, ambient nondeterminism, missing services.

```ts
// oxlint.config.ts (this repo, a selection)
"effecttsgo/floating-effect": "error",
"effecttsgo/global-date-in-effect": "error",        // Date.now() inside an effect
"effecttsgo/global-random-in-effect": "error",      // Math.random() inside an effect
"effecttsgo/process-env-in-effect": "error",
"effecttsgo/leaking-requirements": "off",           // R in a service method
"effecttsgo/missing-effect-service-dependency": "error",
"effecttsgo/missing-return-yield-star": "error",    // `yield* fail` without `return`
"effecttsgo/multiple-effect-provide": "error",
"effecttsgo/unsafe-effect-type-assertion": "error",
"effecttsgo/any-unknown-in-error-context": "error",
```

The escape hatch is a comment per line; this repo's packages carry 298 rule mentions in them, mostly for the casts and `any`s the type-level encodings need.

| Disabled rule | Occurrences in `packages/` |
| --- | --- |
| `any-unknown-in-error-context` | 103 |
| `unsafe-effect-type-assertion` | 102 |
| `process-env-in-effect` | 28 |
| `global-date-in-effect` | 16 |
| `extends-native-error` | 16 |
| `schema-sync` | 12 |
| `service-not-as-class` | 7 |

```ts
// packages/alchemy/src/Binding.ts
// Tag key is the caller-supplied `id`, so it can't be a class declaration.
// oxlint-disable-next-line effecttsgo/service-not-as-class
const tag = Context.Service<Self, (...args: any[]) => Effect.Effect<any>>(id)
```

## Debugger

The VS Code / Cursor extension adds debugger panels for the paused fiber's `Context`, the span stack, all running fibers (with interrupt), and "pause on defect". The LSP is installed per project, not by the extension.

## Alchemy's own tooling

| Tool | What it does | Why it exists |
| --- | --- | --- |
| `alchemy-test` (`@alchemy.run/test`) | Single-process, Effect-native test runner; `test.provider`, `beforeAll(deploy(Stack))` | tests deploy real resources through Effect |
| `scripts/generate-api-reference.ts` | Reads JSDoc tags (`@resource`, `@binding`, `@layer`) with `tsrs/ast`, writes the provider docs | types are erased; the docs need the source |
| `scripts/lint-providers.ts` | Checks provider layout with `tsrs/ast` | conventions the type system cannot state |
| `crates/symbolic` + `Domain.Verify` | Parses a model's file with oxc, lowers handlers to its own IR, proves with z3, searches sequences | the verifier needs code as data, which TypeScript does not give at run time |
| distilled codegen | Smithy → Effect SDK modules, typed error unions via JSON Patch | errors must be tags in `E` (Typed Error Doctrine) |

`Domain.Verify` states its own dependencies: "It uses `z3-solver` and `oxc-parser`, which are loaded only when it runs, and runs under Node" (`packages/domain/src/Verify.ts`).

---

## What we take

- **Diagnostics an agent can read in the build** (`@effect/tsgo` reports effect diagnostics as ordinary TypeScript errors).
- **Layer graphs and effect signatures on hover** as the editor baseline.

## What we leave

- Effect semantics enforced by a hundred lint rules and hundreds of suppressions: in our language a floating effect, a hidden clock read or a leaked requirement is a type error.
- Three compilers and a second parser (oxc) because the checker has no API the tools can share: the compiler hosts docs, lint, codegen and verification itself ([§13](../../design.md#13-codebase-store-identity-gates)).

---

## Sources

- effect v4: [Devtools](https://effect.website/docs/v4/getting-started/devtools) (Effect LSP, `@effect/tsgo` setup, features, Oxlint and Vite Plus integration, VS Code extension), [Getting Started](https://effect.website/docs/v4/getting-started) ("Coding with LLMs"), [Installation](https://effect.website/docs/v4/getting-started/installation); the full guides list is on [overview.md](assessment.md#sources)
- This repo: `package.json` (scripts, devDependencies), `tsconfig.json` (plugin entry), `oxlint.config.ts` (`effecttsgo` rules, counted with `grep`), `pnpm-workspace.yaml` (`@effect/tsgo ^0.73.2`, `tsrs 7.1.0-beta.tsrs3`, `oxlint ^1.94.0`), disable-comment counts via `grep -rho "effecttsgo/[a-z-]*" packages`, `packages/alchemy/src/Binding.ts`, `packages/domain/src/Verify.ts` (header), `crates/symbolic/README.md`, `AGENTS.md` (alchemy-test, docs generation, distilled)
- Not read: the `Effect-TS/tsgo` README (the full rule list and options), the VS Code extension's own docs.
- Not verified: the disable-comment table counts every mention of a rule name in `packages/**/*.ts` (a comment can name a rule twice; generated and test code included); the 111/102/9 figures are distinct rule names in `oxlint.config.ts`'s top-level `rules`, ignoring `overrides`.
