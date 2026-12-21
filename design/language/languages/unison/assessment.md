# Unison: assessment

The research assessment: status, what to take and leave, open questions, sources. For the code-first tour see [overview](overview.md); for the syntax see [syntax](syntax.md).

| | |
| --- | --- |
| What | A statically typed, strict, purely functional language where every definition is identified by the hash of its syntax tree; https://www.unison-lang.org |
| Version read | UCM 2.0.2 (1.0 shipped Nov 2025, 2.0 in Nov 2026), `@unison/base` 8.3.1, `@unison/cloud` 27.3.1, `@unison/json` 1.4.2, trunk as of 2026-12-19; read 2026-12-20 |
| Who | Unison Computing (unisonweb/unison, Unison Share, Unison Cloud); metaprogramming and implicits prototypes by Rúnar Bjarnason |
| Related | [design](../../design.md), [concepts](../../concepts.md) |

Names are metadata that point at hashes, and the codebase is a database rather than a folder of text files. Effects are **abilities** (algebraic effects with resumable handlers, from Frank). Closures, values and continuations can all be hashed, serialized and shipped, which is what Unison Cloud is built on. The implementation is Haskell: an interpreter, plus an opt-in LLVM JIT since 2.0. The type system is Dunfield–Krishnaswami bidirectional higher-rank inference, extended with abilities, and since 1.5 with GADTs and indexed abilities. It has no dependent types, refinements or typeclasses, and nothing in it proves anything.

Snippets across these pages are copied from the sources unless marked *(sketch)*. Snippets below are short excerpts; the full examples live on the linked pages.

## Core ideas

### 1. A definition is the hash of its name-free AST

SHA3-512, positional binders, dependencies by hash, cycles hashed as a unit; names, comments and docs stay out. → [type-system](type-system.md#what-goes-into-a-hash)

```unison
increment n = n + 1
-- hashed form, roughly:  (#arg1 -> #a8s6df921a8 #arg1 1)      ← Nat.+ by hash
```

### 2. The codebase is an append-only database of hashes

Renames touch nothing, there is no build, merges are per definition, and type-changing edits open a branch with a `todo` frontier. → [tooling](tooling.md#1-the-content-addressed-codebase)

```
foo → #1krif5       #1krif5  ← bar #doq7s1   (unused) #1krif5
bar → #doq7s1       foo → #amrl61            bar → #q2x… → foo #amrl61
```

### 3. Structural vs unique types

A `structural` type is its shape; a `unique` type (the default) mixes in a GUID. → [type-system](type-system.md#structural-vs-unique)

```unison
structural type Maybe x    = Nothing | Just x      -- the SAME type as Optional: #5isltsdct9fhcrvu
```

### 4. Abilities with multi-shot resumable handlers

Each arrow carries an inferred ability row; a single `map` with `{e}` removes the `map`/`traverse` split. → [effects](effects.md#1-abilities-and-handlers)

```unison
List.map : (a ->{e} b) -> [a] ->{e} [b]
```

### 5. Every value is data: `Value`, `Code`, `Link`

Any closure hashes, serializes, lists its dependencies, reloads (or reports missing links) and can be sandbox-checked. → [metaprogramming](metaprogramming.md#3-code-as-data-at-runtime)

```unison
load : Value ->{IO} Either [Link.Term] a
```

### 6. Deploying is calling a function; the row is the capability set

`Cloud.deploy` ships a function by hash; local vs production is a swapped outermost handler. → [effects](effects.md#3-unison-cloud)

```unison
deploy = Cloud.main do                        -- Cloud.main.local / .local.serve to run locally
  h = deployHttp Environment.default() helloWorld
```

### 7. Docs are a typed data type with live term leaves

`{{ … }}` is a `Doc`; links are hashes, examples are typechecked and evaluated. → [metaprogramming](metaprogramming.md#5-docs-as-structured-syntax)

### 8. The editor is the metaprogram

No macros: UCM queries, updates and typed rewrite rules act on the AST database; agents get it through MCP. → [metaprogramming](metaprogramming.md#7-the-codebase-as-the-metaprogram), [tooling](tooling.md#4-mcp-agents-run-transcripts)

## What we take

Detailed items on each page; headlines:

- Hashes as the identity of everything durable; update propagation with a frontier; transcripts as executable reports; MCP tiered by effect → [tooling](tooling.md#what-we-take)
- The hashing recipe for `content_hash`; structural vs unique as evidence for nominal-by-default; `{g}` row polymorphism → [type-system](type-system.md#what-we-take)
- Resumable handlers; swapping the outermost handler local vs production; a deployment's row is its capability set → [effects](effects.md#what-we-take)
- Closures shipped by hash with sync-on-demand; affine-handler fast path with exit-to-interpreter JIT → [runtime](runtime.md#what-we-take)
- Missing-links protocol; `validateLinks`; `validateSandboxed` as a second capability derivation; versioned wire formats; `Doc` with hash leaves; typed rewrite rules; coherence by hashing the resolution; reflection in `{IO}`; `specialize` identity → [metaprogramming](metaprogramming.md#what-we-take)

## What we leave

- Hash-only identity for terms; the UCM-only editing loop → [tooling](tooling.md#what-we-leave)
- Unchecked partiality, no refinements, laws or proofs → [type-system](type-system.md#what-we-leave)
- Unrestricted multi-shot continuations by default; one fixed Cloud row; durable data typed by hash with no migration story → [effects](effects.md#what-we-leave)
- Untyped `Value`/`Any`; universal equality on representation; no type-level computation or derivation; syntax reflection only through the doc host; an untyped mirror AST → [metaprogramming](metaprogramming.md#what-we-leave)

## Questions for us

- `unique` GUIDs from `@id`? → [type-system](type-system.md#questions-for-us)
- Serializable continuations for durable workflows, given they freeze captured types → [effects](effects.md#questions-for-us)
- Foreign code as an ability → [runtime](runtime.md#questions-for-us)
- Proof re-checking during update propagation; gates over definition-level diffs → [tooling](tooling.md#questions-for-us)
- Reflection as an effect; full types on reflected values; two capability derivations; runtime `specialize` identity; `Reflect` granularity; pinned derived instances; rewrite rules in the language; cached `@eval` → [metaprogramming](metaprogramming.md#questions-for-us)

## Pages

- [assessment.md](assessment.md) — this page; [overview.md](overview.md) is the code-first tour, [syntax.md](syntax.md) the syntax reference
- [type-system.md](type-system.md) — syntax essentials, delayed computations, pattern matching, collections, structural vs unique and hashing, records with rows (2.0), GADTs (1.5), ability rows and indexed abilities, what is missing, scorecard
- [metaprogramming.md](metaprogramming.md) — type level (absent), rows' limits, universal eq/ord/hash instead of deriving, implicits prototype (#6238), `Link`/`Code`/`Value`, the receive loop, `validateLinks`, `validateSandboxed`, decompilation, `Any`, `typeLink`, `specialize`, `Doc` as structured syntax, the #6251 quote/splice prototype, UCM as metaprogram, rewrite rules, scorecard vs Sam's goals
- [effects.md](effects.md) — abilities, handlers, continuations, built-in abilities, limits, `Remote`, `Remote.Value`, Unison Cloud (deploy, service calls, capability row, storage, schema evolution, BYOC)
- [runtime.md](runtime.md) — interpreter, `.uc` and bundles, three native-code attempts and the LLVM JIT, FFI, serialization and its gaps, Cloud deploy artifact
- [memory.md](memory.md) — memory model: GHC's collector and the JIT, boxed vs unboxed, `Scope` and freezing, continuations and their cost, affine handlers, finalizers and `ForeignPtr`, FFI memory, Cloud storage, performance evidence
- [tooling.md](tooling.md) — content-addressed codebase, watches, edit loop, update propagation, projects/merge, Share, transcripts, testing, MCP, trade-off tables

## Sources

Two research passes, both read on 2026-12-20: the language tour (docs crawled by navigation, each page converted to text and read in full) and the metaprogramming pass (docs, Share API, trunk sources). Each docs path below is under `https://www.unison-lang.org/docs/` unless a full URL is given.

**Welcome and tour:** `/`, quickstart, install-instructions, what-problems-does-unison-solve, the-big-idea, at-a-glance, tour, tour/_scratch-files, tour/_big-technical-idea, projects, exercises/control-flow, exercises/values-functions, glossary/{ability-declaration, imperative, lexical-scope}.

**Fundamentals:** values-and-functions/{terms, common-collection-types, functions, reading-type-signatures, defining-operators, function-application-operators, delayed-computations, _lambda-syntax, _block-syntax, _higher-order-functions}; control-flow/{if-then-and-else, pattern-matching, pattern-matching2, pattern-matching/list-patterns, data-types-pattern-matching, looping, _summary-looping-constructs, exception-handling, exception-handling/bug, exception-handling/failure}; data-types/{unique-and-structural-types, record-types, old-record-types, gadts}; abilities (mental model), abilities/{using-abilities-pt1, using-abilities-pt2, error-handling, writing-abilities, indexed-abilities, for-monadically-inclined, faqs}.

**Language reference:** language-reference/{top-level-declaration, term-declarations, type-signatures, term-definition, operator-definitions, ability-declaration, user-defined-data-types, structural-types, unique-types, expressions, basic-lexical-forms, identifiers, namespace-qualified-identifiers, namespace-declaration, name-resolution-and-the-environment, type-directed-name-resolution, blocks-and-statements, literals, literal-hash-references, documentation-literals, escape-sequences, comments, type-annotations, parenthesized-expressions, function-application, syntactic-precedence-operators-prefix-function-application, boolean-expressions, conditional-expressions, delayed-computations, delayed-computations/syntactic-precedence, destructuring-binds, match-expressions-and-pattern-matching, blank-patterns, literal-patterns, variable-patterns, as-patterns, constructor-patterns, list-patterns, tuple-patterns, ability-patterns, guard-patterns, hashes, types, type-variables, polymorphic-types, scoped-type-variables, type-constructors, kinds-of-types, type-application, function-types, tuple-types, built-in-types, built-in-type-constructors, user-defined-types, unit, abilities-and-ability-handlers, abilities-in-function-types, the-typechecking-rule-for-abilities, user-defined-abilities, ability-handlers, pattern-matching-on-ability-constructors, use-clauses}.

**Usage topics:** usage-topics/{workflow-how-tos/update-code, resetting-codebase-state, running-programs, documentation, testing, profiling, docker, general-faqs, bibliography, editor-setup, mcp-setup}.

**Tooling:** tooling/{transcripts, projects-codebase-organization, project-workflows (+ create-new-project, create-from-library, create-project-from-namespace, list-projects, create-branches, install-dependency, clone-lib, pull, library-releases, creating-prs, reviewing-prs), project-f-a-qs, projects-library-migration, unison-share, ucm-desktop, ucm-env-vars, merge-tool-support, author-license}.

**UCM commands:** ucm-commands (full reference; `text.find`, `display`, `debug.doc-to-markdown`, `edit.dependents` read in detail) and ucm-commands/{compile, create/author, docs, edit, find, find/all, global/reflog, history, io-test, io-test-all, merge, project/reflog, reflog, reset, run, run/compiled, text-find, undo, update, view}; docs index navigation.

**Labs:** labs/wordle/docs/{intro, breakdown, codebase-setup, core-logic, colorize-result, validation, game-loop, hard, challenges}.

**Side-by-side guides:** https://www.unison-lang.org/compare-lang/unison-for-java-devs/, …/unison-for-python-devs/, …/unison-for-scala-devs/, and https://www.unison-lang.org/unison-computing/.

**Unison Cloud docs:** https://www.unison.cloud/docs/ {core-concepts, local-development, local-development-faqs, storage-solutions, storage-schema-management, general-storage-faqs, custom-domain-support, example-apps, resources, tutorials/http-service-tutorial, tutorials/schema-modeling, tutorials/slackbot-tutorial}; https://www.unison.cloud/learn/ {index, http-hello-world, native-services, microblogging (+ part-1, part-2, part-3), auth (+ part-1…part-4)}; https://www.unison.cloud/our-approach/; https://www.unison.cloud/byoc/.

**Unison Share API, `@unison/base` 8.3.1** (`https://api.unison-lang.org/users/unison/projects/base/releases/8.3.1/…`): every definition and doc in the `reflection` namespace (`Code`, `Code.cache_`, `Code.dependencies`, `Code.deserialize`, `Code.isMissing`, `Code.lookup`, `Code.serialize`, `Code.validateLinks`, `Link`, `Link.Term`, `Link.Type`, `Link.Term.toText`, `Value`, `Value.value`, `Value.load`, `Value.dependencies`, `Value.serialize`, `Value.deserialize`, `Value.validateSandboxed` and its example, `validateSandboxed.deprecated`, `Rewrites`, `RewriteTerm`, `RewriteCase`, `RewriteSignature`, `Rewrites.examples.eitherToOptional`, `Rewrites.examples.etaReduce`); `Any`, `Any.Any`, `Any.unsafeExtract`; `Universal.===`, `Universal.compare`, `Universal.ordering`, `Universal.murmurHash`, `Universal.murmurHashTyped`; `crypto.hash`; `Debug.trace`; `Doc`, `Doc.Term`, `Doc.SpecialForm`; `syntax.docEval`, `syntax.docEmbedTermLink`; `find` queries for `==`, `Ordering`, `typeLink`, `termLink`, `specialize`, `runtime.ir`.

**Unison Share API, `@unison/cloud` 27.3.1:** `Cloud.deploy`, `Cloud.deploy.remote`, `Cloud.submit`, the `Cloud` ability (via `Cloud.deploy.impl`), `ServiceHash`, `ServiceHash.tag`, `Remote.fork`, `Remote.Location`, `internal.services.serialization.encodeService`, `internal.up.base.Value.dependenciesRecursive`, `internal.cloud.runThunk`, listing of the `internal` namespace.

**Unison Share API, `@unison/json` 1.4.2:** `Readme`.

**Beyond the docs (runtime, FFI, serialization, Remote):**
- https://www.unison-lang.org/unison-1-0/ (1.0, Nov 2025)
- https://www.unison-lang.org/blog/where-unison-is-headed/ (June 2024)
- https://www.unison-lang.org/blog/visualizing-remote/ (Remote `fork`/`await` signatures)
- https://www.unison-lang.org/articles/distributed-datasets/ and …/core-idea/ (`Remote.Value`)
- https://github.com/unisonweb/unison (README: JIT flag, Stack build)
- https://github.com/unisonweb/unison/releases and …/releases/tag/release/2.0.2 (1.1–2.0.2 notes); releases API: notes for 0.5.50, 1.0.0 through 2.0.2, and the 2026-12-19 trunk build
- https://github.com/unisonweb/unison/pull/6317 (LLVM JIT design)
- https://github.com/unisonweb/unison/pull/6306 (FFI callbacks)
- https://github.com/unisonweb/unison/issues/3742, /3449, /3057 (serialization builtins and gaps)
- https://news.ycombinator.com/item?id=46049722 (team comments on FFI, the runtime, serialization)

**unisonweb/unison on GitHub (trunk):**
- `parser-typechecker/src/Unison/Builtin.hs` (builtin type signatures: `codeBuiltins`, `Universal.*`, `Any.*`, `Debug.*`, `specialize`, `runtime.ir`, `validateSandboxed`, `crypto.*`)
- `parser-typechecker/src/Unison/Builtin/Decls.hs` (`Link`, `Doc` constructor ids, `RewriteTerm`/`RewriteCase`/`RewriteSignature`/`Rewrites`)
- `unison-runtime/src/Unison/Runtime/Builtin.hs` (Tracked/Untracked classification, `Code_display`)
- `unison-runtime/src/Unison/Runtime/Machine.hs` (`reflectValue`, `reifyValue`, tracer and `Debug.trace`)
- `unison-runtime/src/Unison/Runtime/Machine/Primops.hs` (`dbtx`, the `Debug.toText` implementation)
- `unison-runtime/src/Unison/Runtime/Foreign/Function.hs` (`Universal_murmurHash` vs `Universal_murmurHashUntyped`)
- `unison-runtime/src/Unison/Runtime/ANF/Specialize/design.md` (full) and the commit history of `Specialize.hs`
- `unison-src/transcripts-using-base/codeops.output.md`, `unison-src/transcripts-using-base/doc.output.md`, `unison-src/transcripts-manual/rewrites.output.md`, `unison-src/transcripts/idempotent/new-records.md`
- `docs/mcp/learn/ucm/rewrite.md`, `docs/mcp/learn/skills/refactor.md`, `docs/mcp/learn/lang/records.md`, `docs/mcp/learn/lang/documentation.md`, `docs/mcp/learn/lang/data.md`
- PR #6251 "Unison metaprogramming" (description, comments, file list), its branch `prototype/meta-decompile`: `docs/metaprogramming.md`, `unison-src/transcripts/meta-tour.md`, `unison-src/transcripts/meta-derive-functor-nested.md`
- PR #6238 "Implicit parameters for Unison — RFC + working prototype" (description)
- Issue #765 "Automatic code generation via 'tilde conversions'" (2019, closed)
- Issue search results for "macro", "typeclass" and "deriving" in the repository

**Not accessible:** four legacy links in the docs navigation return 404 (`/docs/usageTopics/editorSetup.html`, `/docs/fundamentals/valuesAndFunctions/_higherOrderFunctions.html`, `/docs/fundamentals/valuesAndFunctions/_blockSyntax.html`, `/docs/languageReference/blocksAndStatements.html`); their current equivalents were read. `https://www.unison.cloud/docs/learn/http-hello-world/` returns "page not found" (the `/learn/` version was read). `usage-topics/structural-find-and-replace` returns 404, and `https://unison-lang.org/learn/structured-find` is a JavaScript-only Share app; the rewrite material came from base, trunk sources and MCP `learn` docs instead. In the language pass, Share library pages (the `@unison/cloud` `Remote` API, base `Value`/`Code` and the `FFI` builtins) were JavaScript-rendered and could not be fetched; the metaprogramming pass then read `Value`/`Code`, `Remote.fork` and `Remote.Location` through the Share API. The `FFI` builtins remain unread.

**Not read:** the remaining PR #6251 transcripts (`meta-futamura.md`, `meta-quote-*.md`, `meta-rewrite.md`, `meta-ucm-builtins.md`), and the `specialize.md` / `specialize-differential.md` transcripts. The claims about them come from the PR description and the specializer design doc.
