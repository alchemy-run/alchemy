# Ship: assessment

The research assessment: status, what to take and leave, open questions, sources. For the code-first tour see [overview](overview.md); for the syntax see [syntax](syntax.md).

| | |
| --- | --- |
| What | Self-hosted, statically typed ML-family language whose codebase is a content-addressed database of definitions (CAD) instead of files plus git |
| Version read | Experimental nightly, read 2026-12-20 ("DO NOT USE THIS FOR ANYTHING REAL") |
| Who makes it | TJ DeVries (`@teej_dv`, Neovim core), per the launch post |
| Source / license | No public source repository, no license file; only a Linux x86-64 archive is published, though the download page lists Linux, macOS and Windows on x86-64 and ARM64 as supported ([memory](memory.md#sources)). Releases ship `Std` as a "reproducible source snapshot, no git history" |
| History | A mid-2026 prototype was a Rust `ship-cli` over `.shp` files; the current compiler is self-hosted from an LLVM seed (`seed.ll.gz`) |

"A language to help you love shipping." Ship compiles to native code through LLVM, to JavaScript for the browser, to JVM/Android bytecode, and to WebGL shaders. It has effect and error rows, OxCaml-style modes (locality, linearity, uniqueness) over a garbage-collected heap, hermetic `comptime` with hygienic macros, derived codecs, typed HTML/CSS/HTTP, typed SQL, schema-hashed RPC with promise pipelining, reactive signals, and a `Std.Domain` library whose vocabulary is close to `@alchemy.run/domain`.

Every code block in these pages is quoted from the book (`/book/<slug>.md`) or the code reference (`/code/<slug>/`). Surface syntax is the default view; the canonical form is an S-expression tree ("Tree"), shown where it explains something. Lines starting `;>` in Tree blocks are the compiler's verdict on the next form, as the book prints them. Blocks marked `// ours` are our provisional syntax from [design.md](../../design.md).

## Verdict for us

An earlier reading took Ship as a near-twin of our design. A full reading changes that in four places:

| Our requirement ([design.md](../../design.md)) | Ship | Consequence |
| --- | --- | --- |
| Purely functional, no observable identity ([§1.1](../../design.md#11-javascripts-value-model)) | Immutable by default, but `mut` record fields are shared through aliases, and builders (`Array.Buf`) are mutable objects | Ship is an ML with tracked mutation, not a pure language |
| Dependent types, refinements proved statically ([§6.1](../../design.md#61-refinements-and-dependent-types)) | Path-dependent instance types (`self.Node`) only; refinements are runtime `ensure` functions, proved only for constant inputs | Its proof story is check elision, not verification |
| Typed DOM whose type is the exact literal tree ([§11.4](../../design.md#114-typed-dom)) | Builders return `Unit` under a `Sink` effect, or `Std.Html.Document` | Typed attributes and context, untyped tree shape |
| Memory model open ([§12](../../design.md#12-memory-model)) | Generational GC per domain, plus modes for stack allocation and in-place reuse | Modes are an optimisation layer on a GC, as in OxCaml |

What survives intact, and is stronger than we knew: the codebase store (hash ladder, topics, diff gates, verified squash merges, an edit protocol for agents), colourless effects with `provide`, hermeticity rules for everything that runs at compile time, closed effect rows used as architecture rules (CQRS), and RPC/signals designed together.

## Core ideas

### One definition, two views, stored by hash

The code reference shows each definition in Surface and in Tree, plus its `ship:` address, its signature, and "Uses / Used by" edges. The store keeps the tree; see [tooling.md](tooling.md).

```ship
fn task_complete(
  t: TaskState
): TaskState errors [:already_done] =
  if t.done {
    error :already_done
  } else {
    { t with done = true }
  };
```

```lisp
(fn task_complete ((t TaskState))
  (returns TaskState) (errors :already_done)
  (if (.done t)
    (error :already_done)
    (with t .done true)))
```

### Inference includes modes

Unannotated functions get full signatures, including modes. `@ placed` means the caller decides where the new string is stored ([type-system.md](type-system.md#modes)).

```ship
fn greet(user) = "Hi, " ++ name(user);
```

```ship
#expect.type(
  greet,
  fn(User) { String @ placed }
),
```

### Named and optional arguments, pipes

An ML surface with `~named` arguments and pipes; optional arguments with defaults appear as `(?factor Int (= 2))` in Tree (see the edit batch in [tooling.md](tooling.md)).

```ship
fn clamp(value: Int, ~lo: Int, ~hi: Int): Int =
  if value < lo {
    lo
  } else {
    if value > hi { hi } else { value }
  };

fn pipeline_score(raw: Int): Int =
  raw |> scale(factor = 3) |>
    clamp(lo = 0, hi = 100);
```

### Contract-first stubs

A module can declare its contract and a module-level `#todo`; callers type-check immediately, stubs trap at run time, and `ship merge --into=@live` refuses the module until the `#todo` is gone ([tooling.md](tooling.md#topics-and-diff-gates)).

```lisp
(module (struct) Channel
  (contract (type t)
    (fn open ((addr String)) (returns t) (effects) (errors (:net.refused String)))
    (fn send ((self t) (msg String)) (returns Int) (effects) (errors)))
  (#todo "implement Channel"))
```

### Effect rows list exactly what code touches

Signatures carry `effects`, `errors` and `provides` rows, and services are installed with `provide` ([effects.md](effects.md)). The WebSocket example (`Std.WebSocket.Server`/`Client`/`Hub`, RFC 6455 with SIMD masking) shows the row:

```ship
fn ws_echo_roundtrip(
  message: String
): String effects [
  Std.Net.Tcp.Service
  | Std.Reactor.Service
  | Std.Crypto.Random.Service
  | Std.Time.Clock.Service
] errors [] = provide Std.Fiber.Scope <: Std.Fiber.Control {
```

### Allocation is an effect you can forbid

GC allocation is an effect that can be forbidden transitively ([runtime.md](runtime.md)).

```ship
fn mix_checksum(
  acc: Int,
  byte_val: Int
): Int forbid [Std.Effect.GC] =
  (acc * 31 + byte_val) % 65521;
```

## What we take

| Idea | Where it goes in our design |
| --- | --- |
| Store owned by a daemon; edits are structured batches with a `--why`; verdicts name definitions by stable URI | [§13.2](../../design.md#132-where-code-lives), [open question 18](../../design.md#open-question-18-where-code-lives): the agent edit protocol, alongside projected files |
| Hash ladder with `def_sig_hash` early cutoff | [§13.1](../../design.md#131-identity): extend the barrier to proofs, keyed on signature + contract |
| Verified squash: one plan, replayed and checked before commit, fail closed | Merges and deploys: a deploy plan is the same shape (plan, replay, verify, publish) |
| Topic gates over structural diffs, additive with `Allow` | [§13.3](../../design.md#133-gates): extend with `!removed` stateful resources, `!widened` IAM, `!changed` laws |
| Module-level `#todo` contracts that type-check callers and block `@live` | Contract-first stubs for agents |
| Hermeticity checked on every compile-time path (comptime, derivers, expanders, `ensures`) | [§8](../../design.md#8-stages): the rule that makes deploy-stage caching sound |
| Closed effect rows as architecture rules (`Stream(effects [BoardRegion.Patch])`) | [§11.2](../../design.md#112-iam-from-effect-rows): rows already are policy; also use them for CQRS and layering |
| Context as an effect (`InForm`, `Interactive`) | [§11.4](../../design.md#114-typed-dom): ancestor-dependent content rules, on top of exact tree types |
| Kind-typed CSS holes | Typed DOM styling |
| Schema hash at handshake + Cap'n Web pipelining + remote signals | RPC between Alchemy runtimes; hash the derived codec, not hand tags |
| `forbid [Effect]` (GC, commands) and `#expect.allocates(heap: n)` | Testable performance guarantees; `forbid` for capability denial |
| Sound SQL pushdown (refuse what dialects disagree on) | Domain persistence; IAM-like "refuse, don't approximate" |
| Four-grade verdicts | Already adopted in [§3](../../design.md#3-principles) |

Type-system rows (modes, `sparse`) are in [type-system.md](type-system.md#what-we-take); metaprogramming rows in [metaprogramming.md](metaprogramming.md#what-we-take).

## What we leave

| Ship choice | Why not for us |
| --- | --- |
| Facts as compiler-internal proofs | Our proofs are terms with recorded trust, usable by users and gates |
| HTML type = `Unit` under `Sink` | Loses the exact tree type we require |
| RPC schemas with hand-numbered ids and string tags | Derive from types; hash the type |
| No closure serialization | We need closures crossing deploy time as bindings ([§8.2](../../design.md#82-closure-serialization)) |
| Per-domain GC heaps as the base | Our semantics is pure; memory model stays open |
| S-expressions as the canonical form users see | Fine internally; Ship itself defaults to Surface in every view |
| Closed binaries, no license | Nothing to build on; study only |

Mutability and `ensure` rows are in [type-system.md](type-system.md#what-we-leave); metaprogramming rows in [metaprogramming.md](metaprogramming.md#what-we-leave).

## Questions for us

1. **[Open question 20](../../design.md#open-question-20-relationship-to-ship).** The remaining chapters are read. Ship has solved the codebase and tooling side; it has not attempted purity, dependent types, or user-level proofs. Is the answer "build independently, copy the store design closely"?
2. **[Open question 18](../../design.md#open-question-18-where-code-lives).** Ship's answer is a daemon-owned SQLite store edited through batches, with git apparently a mirror of exported S-expressions. Do we want the batch protocol as the primary agent interface and files as a projection, or files primary?
3. **[Open question 17](../../design.md#open-question-17-typed-dom-ergonomics).** Ship chose small types. Can we have exact tree types *and* Ship's ergonomics by giving components a declared abstract type at their boundary (`Html<"ul">`) while keeping the full tree visible to the checker and diff?
4. **[Open question 11](../../design.md#open-question-11-continuations).** Ship has no user continuations; services plus built-in fibers cover its needs. Do we need resumable handlers, or does that model suffice?
5. **[Open question 16](../../design.md#open-question-16-iam-model).** Ship's `api` modules put routes in types and effect rows in handlers. Should our resource bindings look like `module api` (declared surface) with IAM derived from the handler rows?
6. **Schema identity.** If our RPC hash is the derived codec's hash, how does it relate to `type_hash` in the ladder, and should a breaking schema change be a diff gate?
7. **Gates on deploys.** Ship gates merges on structural diffs. Should our deploy plan be gated by the same query language over the resource/IAM diff, in the same `workspace` policy file?

Metaprogramming questions are in [metaprogramming.md](metaprogramming.md#questions-for-us).

## Pages

- [assessment.md](assessment.md): this page
- [type-system.md](type-system.md): records, sparse patches, variants and tags, collections, mutability, modules and functors, behaviors, modes, `ensure`, instance types
- [metaprogramming.md](metaprogramming.md): `comptime`, quotes and expanders, `describe_module`, derivation, structural derivations, codecs, HTTP APIs, HTML/CSS DSLs, reflection, scorecard
- [effects.md](effects.md): services and `provide`, error rows, fibers, virtual time, domains and `@ shared`, signals, Datastar, RPC
- [runtime.md](runtime.md): GC, allocation, packed layouts, call policies, Facts check elision, targets and foreign bindings
- [tooling.md](tooling.md): the codebase store, edit batches, hash ladder, verified merges, topics and gates, git, testing
- [domain.md](domain.md): typed databases and `Std.Domain`
- [memory.md](memory.md): the GC under modes, locality and stack values, uniqueness and in-place update, `@ once` closures, `Std.Drop`, domains and `@ shared`, allocation tests, `forbid [Std.Effect.GC]`

Related: [concepts.md](../../concepts.md), [design.md](../../design.md).

## Sources

All fetched 2026-12-20. Book chapters were fetched as Markdown (`/book/<slug>.md`), which returned full text; code reference pages as HTML.

Book (all 30 chapters in the index):
[introduction](https://ship-lang.dev/book/introduction/),
[inference](https://ship-lang.dev/book/inference/),
[functions](https://ship-lang.dev/book/functions/),
[pattern-matching](https://ship-lang.dev/book/pattern-matching/),
[records](https://ship-lang.dev/book/records/),
[variants](https://ship-lang.dev/book/variants/),
[tuples](https://ship-lang.dev/book/tuples/),
[collections](https://ship-lang.dev/book/collections/),
[mutability](https://ship-lang.dev/book/mutability/),
[modules](https://ship-lang.dev/book/modules/),
[behaviors](https://ship-lang.dev/book/behaviors/),
[modes](https://ship-lang.dev/book/modes/),
[errors](https://ship-lang.dev/book/errors/),
[comptime](https://ship-lang.dev/book/comptime/),
[effects](https://ship-lang.dev/book/effects/),
[concurrency](https://ship-lang.dev/book/concurrency/),
[serialization](https://ship-lang.dev/book/serialization/),
[testing](https://ship-lang.dev/book/testing/),
[web](https://ship-lang.dev/book/web/),
[databases](https://ship-lang.dev/book/databases/),
[cad-and-hashing](https://ship-lang.dev/book/cad-and-hashing/),
[datastar-guide](https://ship-lang.dev/book/datastar-guide/),
[topic-policies](https://ship-lang.dev/book/topic-policies/),
[domain-modeling](https://ship-lang.dev/book/domain-modeling/),
[domain-database-guide](https://ship-lang.dev/book/domain-database-guide/),
[shared](https://ship-lang.dev/book/shared/),
[uniqueness](https://ship-lang.dev/book/uniqueness/),
[rpc](https://ship-lang.dev/book/rpc/),
[shared-tui-browser](https://ship-lang.dev/book/shared-tui-browser/),
[jvm-and-android](https://ship-lang.dev/book/jvm-and-android/).

For the metaprogramming reading, these were read in full: comptime, behaviors, records, variants, modules, serialization, databases, cad-and-hashing, topic-policies, testing, domain-modeling, domain-database-guide, web, inference, effects; the rest were searched for derive/meta/comptime/name/expands.

Code reference (Surface + Tree views, `ship:` addresses), all 33 pages: [index](https://ship-lang.dev/code/) and `/code/<slug>/` for each chapter above (e.g. [comptime](https://ship-lang.dev/code/comptime/), [behaviors](https://ship-lang.dev/code/behaviors/), [serialization](https://ship-lang.dev/code/serialization/), [records](https://ship-lang.dev/code/records/), [cad-and-hashing](https://ship-lang.dev/code/cad-and-hashing/)), plus [sailing](https://ship-lang.dev/code/sailing/), [std-option](https://ship-lang.dev/code/std-option/), [std-array](https://ship-lang.dev/code/std-array/).

Site: [home](https://ship-lang.dev/), [book index](https://ship-lang.dev/book/), [download](https://ship-lang.dev/download/) (+ [Markdown](https://ship-lang.dev/download/index.md), [releases.json](https://ship-lang.dev/releases.json)), [tools](https://ship-lang.dev/tools/), [sgrep](https://ship-lang.dev/sgrep/), [sfd](https://ship-lang.dev/sfd/), [sdu](https://ship-lang.dev/sdu/), [sjq](https://ship-lang.dev/sjq/), [sawk](https://ship-lang.dev/sawk/), [search](https://ship-lang.dev/search/) and its search index JSON (used to enumerate every page; headings only, no `Std.Meta` reference pages exist).

Authorship and distribution: [TJ DeVries launch post on X](https://x.com/teej_dv/status/2132610884199702915), [tjdevries gists](https://gist.github.com/tjdevries) (mid-2026 Rust `ship-cli`, `.shp` files), [Hacker News: "Ship Lang is live"](https://news.ycombinator.com/item?id=50899107), [ship-lang-nix](https://github.com/rodeyseijkens/ship-lang-nix) (binary-only since 2026-12-20, no license), [shippy](https://github.com/wayneblink/shippy) (`.ship/serve.sock`, `compiler/jvm-classfile.sexp`).

In this repo: [design.md](../../design.md), [concepts.md](../../concepts.md).

Not accessible or not available:

- No public source repository or license.
- `/llms.txt`, `/sitemap.xml` and `/book/index.md` return 404; per-page Markdown for `/code/` and the home page returns the 404 page.
- The Twitch VOD with a live demo (twitch.tv/videos/2958611389) was not watched.
- The "agent skills" shipped in the archive and the target of topic `Export` are not documented on the site.
- No reference pages for `Std.Meta.Module`, `Std.Meta.Type`, `Std.Meta.Expr`, `Std.Meta.Derived` or `Std.Codebase.Read.Service`; no code that calls `describe_module` or `Std.Comptime.fail` (prose only).
- The source of `Summarize(Ticket)`'s implementation; how `Sailing.program` lowers to GLSL; whether the RPC schema hash covers field structure.
- Ship was not installed or run.
