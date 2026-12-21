# Vine: assessment

The research assessment: status, what to take and leave, open questions, sources. For the code-first tour see [overview](overview.md); for the syntax see [syntax](syntax.md).

| | |
| --- | --- |
| What | "An experimental new programming language based on interaction nets." Rust-like surface, multi-paradigm ("seamless interop between functional and imperative patterns"); compiles to **Ivy** (a textual language for interaction nets), which runs on the **IVM** (a sequential or multi-threaded interaction-combinator runtime) |
| Version read | Vine docs (Typst sources in `docs/` at `main`, cross-checked against https://vine.dev/docs/, 2026-12-20); repository `VineLang/vine` `main` at `cf0c325` (2026-08-24, the latest commit) |
| Who | `VineLang/vine` on GitHub; toolchain in Rust; ~500 GitHub stars; active (last commits Aug 2026) |
| Related | [design](../../design.md), [concepts](../../concepts.md), [open question 1](../../design.md#open-question-1-interaction-nets), [Bend 2](../bend2/overview.md) |

Vine is the most complete language built *on* interaction nets: values are wires, copying (`Fork`) and dropping (`Drop`) are explicit agents, and a wire having no direction surfaces as the inverse type `~T`, a value you can use before it exists. Its generic programming runs entirely through trait resolution over structural types. For us it is the main evidence on [open question 1](../../design.md#open-question-1-interaction-nets); the verdict is [below](#assessment-for-open-question-1).

**Verification status.** Every page of the Vine docs was read (list in [Sources](#sources)). The docs' own warnings matter:

- The *Ivy and the IVM* section says it is "significantly out of date" since the **Hedera** rewrite of Ivy ([#544](https://github.com/VineLang/vine/issues/544), closed Apr 2026). Where the current source differs, both are shown.
- *The Inverse* page calls itself "bad", "niche, low-level", "left here for posterity".
- Features present in the compiler and examples but **not** in the docs (`let loop`, `safe`/`unsafe`, inline `$ivy`, unions, labels, `?`, deriving, `if const`, `#[configurable]`, `#[basic]`, `#[manual]`, `#[impl(..)]`) are marked *(source only)*; their semantics are inferred from examples and compiler source.
- Net diagrams and the compiled net on [runtime](runtime.md#2-how-a-function-becomes-a-net) are **illustrative**, hand-written, not compiler output (we did not build Vine).
- Code quoted from `root/*.vi`, `tests/programs/*.vi`, `vine/src/**/*.rs` or the docs is real and labelled. Everything marked **(sketch)** was written against those signatures and not compiled (rule: no installs, no runs). Snippets below are short excerpts; the full examples live on the linked pages.

## Core ideas

### 1. Interaction nets: local, linear rewrites with strong confluence

Three agents (γ constructor, δ duplicator, ε eraser) and three rule shapes; two active pairs never share an agent, so any schedule gives the same result in the same number of interactions. → [runtime](runtime.md#1-interaction-nets-in-five-pictures)

```
net N with redexes r1, r2, r3   →   any order, any interleaving, any number of threads
                                →   same normal form, same number of interactions
```

### 2. Fork and Drop: linearity as "flexibility"

δ and ε surface as two traits; regex-like marks on types say how often a value may be used. → [type-system](type-system.md#fork-and-drop-linearity-as-flexibility)

```vi
fn lots_of[T*](value: T, length: N32) -> List[T] { ... }   // ≡ [T; Fork[T], Drop[T]]
```

### 3. The inverse `~T`: a value consumed before it exists

`~T` is an expectation of a `T`; writes can flow to earlier reads (Bird's repmin as `sub_min`, session types as `Channel[~T, S]`). → [type-system](type-system.md#4-the-inverse-t)

```vi
fn foo(~n: ~N32) { n = 123; }
```

### 4. Values, spaces and places: mutation is rewiring

Every expression is data out, data in, or both; `x = 5` reconnects a wire, so imperative-looking code stays pure. → [type-system](type-system.md#values-spaces-and-places)

### 5. Effects are one linear handle

`IO` has no `Fork` and no `Drop`, so there is exactly one and every IO operation is ordered; the primitives are a fixed set of runtime extrinsics. → [effects](effects.md)

```vi
pub fn main(&io: &IO) { io.println("Hello, world!"); }
```

### 6. Generic programming is impl search over structural views

Builtin traits (`Tuple`, `Object`, `Struct`, `Enum`) take any record or sum apart field by field; `Show`, `Default`, JSON and element-wise arithmetic are written once over them, and search can *build* an output record type. → [metaprogramming](metaprogramming.md#3-structural-reflection-through-builtin-traits)

```vi
pub impl struct_[S, C; Struct[S, C], Show[C]]: Show[S] { ... }
```

### 7. Control flow becomes a forest of small nets

The compiler lowers each function to a stacked flow graph and emits one net per stage, so independent stages reduce in parallel without parallel code. → [runtime](runtime.md#stacked-flow-graphs)

### 8. A deterministic cost model

IVM's interaction count is identical on every machine; `--breadth-first` measures parallel depth. → [runtime](runtime.md#4-statistics-and-performance)

```
fib (32 steps)   12,481 interactions   Depth 898   Breadth 13
```

## Assessment for open question 1

### What nets give, mapped to our requirements

| Requirement | Nets | Evidence |
| --- | --- | --- |
| Deterministic, machine-independent cost | **Yes**: interaction count | IVM stats are exact across machines |
| Implicit parallelism for pure code | Yes, bounded by Depth | 382–422× ideal on Vine's numeric examples |
| Single-core speed | **Poor** today | ~50–100× native (our estimate); Bend left HVM over it |
| No GC | Yes | Allocated = Freed; erasers free |
| Linear capabilities (`cap` kind) | **Natural**: no-`Fork`/no-`Drop` types | `IO` is exactly this |
| SMT / kernel semantics | **Indirect** | Prover needs terms; nets are a compilation target of terms |
| Algebraic effects with handlers | Unbuilt | Vine has a fixed extrinsic set and a linear world token |
| One-shot continuations | Natural (a continuation is a wire) | |
| Multi-shot continuations | Hazard: copying a continuation copies its δs | The oracle problem again |
| JS frontend target | Unproven | Vine has no JS backend; an interpreter in JS would be slow |
| Debuggability | Weak | Release errors are "the net did not return its IO handle" |
| Circular deploy-time values | **Natural**: `~T`, wires have no direction | `sub_min`, `lambda.vi`, `par.vi` |

Evidence: [runtime](runtime.md) (cost, parallelism, overhead estimate, oracle problem, vicious circles), [effects](effects.md), [tooling](tooling.md#debug-and-release-modes), [type-system](type-system.md#4-the-inverse-t).

### Position A: nets as reference semantics

Every backend must agree with net reduction. Against: our kernel is a dependent type theory whose terms the prover and SMT read; nets would sit *under* it, not replace it, and for higher-order sharing (proof normalization) the labelled-fan runtimes are only correct for a fragment. Interaction count is attractive as a *cost* semantics, but that does not need nets to be the meaning. **Verdict: no.**

### Position B: nets as a backend for pure, total code

Kernel terms remain the meaning; a net backend runs pure total code (search, proof checking, normalization) in parallel. Strong confluence gives a property worth having: the backend cannot disagree with itself under any schedule. The risks are measured: single-core overhead (our estimate 50–100×, Bend's "RTX 4090 to beat 1-core OCaml"), and higher-order sharing correctness. Our explicit-state search is mostly first-order (states are `data`), which avoids the oracle hazard, but is also exactly the workload where a Rust work-stealing engine is already parallel. **Verdict: research prototype only**, gated by design.md's test (2): our search over IVM vs the current engine, same machine.

The metaprogramming research adds a reason independent of parallelism: build-time normalization, synthesized code and hot-loading are all operations on the compiled net ([metaprogramming](metaprogramming.md#8-interaction-nets-as-code-as-data)).

### Position C: inverse values as the model for Outputs and cycles

This is the strongest idea Vine has for us, and it does not need nets underneath. Today an Alchemy `Output<Arn>` is consumed at plan time and filled by the deploy; a cycle needs `precreate`. In Vine's terms an Output is an expectation and a circular binding is `sub_min`:

```
// illustrative, our syntax
let ~fnArn: ~Arn                                   // expectation, filled later
let bucket = S3.Bucket("photos", notify = fnArn)   // consumes it before it exists
let f = Lambda.Function("thumb", env = { BUCKET: bucket.name })
~fnArn = f.arn                                     // fills it; flows back to bucket
```

What the net model explains about this:

| Net fact | Deploy meaning |
| --- | --- |
| A wire has no direction | An attribute can be read before the resource producing it is reconciled |
| Vicious circle (no active pair left, memory not freed) | A cycle where every side needs the other's attribute to *create*: needs a stub |
| Pre-create = break the circle with a placeholder agent | `precreate`/`observe` lifecycle ops |
| Linear expectations | Every Output is filled exactly once (no unfilled or double-filled attribute) |
| Out-of-order resolution is still deterministic | Plan order cannot change the result |

In a λ-kernel the same thing is a write-once variable (IVar/promise) or a lazy knot. So position C is implementable on our staged design: `~T` is surface syntax and typing (linear, exactly-once fill, checked statically) for deploy-stage IVars, and the engine resolves them. **Verdict: lean yes, as a typing discipline over staged values.**

### Position D: nothing

Loses C, which is cheap and directly useful. **Verdict: no.**

### Researcher's assessment (an input, not a decision)

```
C now:   ~T (expectation) as a linear deploy-stage type; cycles detected as "vicious circles"
         at plan time and broken by Pre-Create, with the error naming the circle
B later: a pure/total, first-order fragment compiled to Vine-system Ivy as an experiment,
         measured against the Rust search engine on the same machine
A never: kernel terms stay the meaning; interaction count may become a cost annotation
```

## What we take

Detailed items on each page; headlines:

- `~T` expectations for Outputs and circular bindings; flexibility marks for `cap`/`data` and one-shot vs multi-shot continuations → [type-system](type-system.md#what-we-take)
- `is` with true-path binding and `impl`; `when`; loops that `break value` with `else` → [surface](surface.md#what-we-take)
- Linear `IO` as the root capability → [effects](effects.md#what-we-take)
- Deterministic cost counters; Depth/Breadth reporting; Hedera's structured names; a heterogeneous IR → [runtime](runtime.md#what-we-take)
- Structural views as the primitive of derivation; reflection as a bound; reflection respects visibility; opt-in derivation; names that encode specialization; compiled code as a canonical graph → [metaprogramming](metaprogramming.md#what-we-take)

## What we leave

- **Nets as the reference semantics** (position A, above).
- Places, spaces, references and mutable-looking surface; `N32`-only numerics and `F32` default → [type-system](type-system.md#what-we-leave)
- A fixed extrinsic set as the effect system → [effects](effects.md#what-we-leave)
- Release-mode errors that erase everything → [tooling](tooling.md#what-we-leave)
- Type computation as Prolog; keys you can't name; undocumented core features; `$ivy`; configuration as global constants → [metaprogramming](metaprogramming.md#what-we-leave)

## Questions for us

1. Does `~T` replace `Output<T>` in the typed surface of [§11.1](../../design.md#111-infrastructure), and is a "vicious circle" at plan time the right error for a cycle without Pre-Create? See [open question 1](../../design.md#open-question-1-interaction-nets).
2. Who runs the position-B prototype, and on which benchmark from our search engine? See [what would settle it](../../design.md#open-question-1-interaction-nets).
3. Bend's answer to "why leave HVM" is constant-factor speed. Is that enough to close position A in the [decision log](../../design.md#17-decision-log)?

More: `cap`/`data` as flexibility and one-shot continuations → [type-system](type-system.md#questions-for-us); deterministic cost in verdicts → [runtime](runtime.md#questions-for-us); type views, reflection-as-bound, `if const`, the compiled artifact as a net, reflecting running closures, structural vs nominal → [metaprogramming](metaprogramming.md#questions-for-us).

## Pages

- [assessment.md](assessment.md) — this page; [overview.md](overview.md) is the code-first tour and [syntax.md](syntax.md) the syntax reference, including the [assessment for open question 1](#assessment-for-open-question-1)
- [type-system.md](type-system.md) — primitive, standard and composite types, structs, enums, traits and implementation parameters, Fork/Drop and flexibility, values/spaces/places, references, the inverse `~T` (out parameters, time travel, λ evaluator, session types), scorecard
- [surface.md](surface.md) — the usual syntax, modules, the root library, `if`/`when`/`match`, loops with values, patterns, conditions (`is`, `impl`, chains), methods
- [metaprogramming.md](metaprogramming.md) — named impls, impl search with unification, auto impls, specialization, structural reflection (`Tuple`/`Object`/`Struct`/`Enum`), generic `Show`/JSON/`Default`/elementwise, mapped types, deriving `#[impl(..)]`, `if const`, `#[configurable]`, inline Ivy, build-time net optimization, runtime reflection, nets as code-as-data, scorecard
- [runtime.md](runtime.md) — interaction nets and combinators (diagrams), how a function becomes a net, Ivy and the interaction system, Hedera, the IVM and parallel mode, statistics and performance, the compiler pipeline and stacked flow graphs
- [effects.md](effects.md) — the linear `IO` handle, extrinsics as the effect system
- [tooling.md](tooling.md) — install, CLI, REPL, formatter/LSP, debug vs release mode
- [memory.md](memory.md) — memory model: words and nodes, freeing by interaction (no GC, no RC), compiler-inserted fork/drop, references and `~T`, the fixed heap, vicious circles, concurrency, performance evidence

## Sources

Vine docs, every page in the sidebar, read from the Typst sources in `docs/` at `main` and cross-checked against https://vine.dev/docs/ (2026-12-20):

- Overview: https://vine.dev/docs/
- Getting started: [/starting/](https://vine.dev/docs/starting/), [installation](https://vine.dev/docs/starting/installation), [hello-world](https://vine.dev/docs/starting/hello-world)
- Features: [/features/](https://vine.dev/docs/features/), [usual](https://vine.dev/docs/features/usual), [root](https://vine.dev/docs/features/root), [modules](https://vine.dev/docs/features/modules), [variables](https://vine.dev/docs/features/variables), [control-flow](https://vine.dev/docs/features/control-flow/), [blocks](https://vine.dev/docs/features/control-flow/blocks), [conditionals](https://vine.dev/docs/features/control-flow/conditionals), [loops](https://vine.dev/docs/features/control-flow/loops), [types](https://vine.dev/docs/features/types/), [primitives](https://vine.dev/docs/features/types/primitives), [standard](https://vine.dev/docs/features/types/standard), [composite](https://vine.dev/docs/features/types/composite), [structs](https://vine.dev/docs/features/types/structs), [enums](https://vine.dev/docs/features/types/enums), [patterns](https://vine.dev/docs/features/patterns), [conditions](https://vine.dev/docs/features/conditions), [methods](https://vine.dev/docs/features/methods), [traits](https://vine.dev/docs/features/traits/), [traits/intro](https://vine.dev/docs/features/traits/intro), [traits/standard](https://vine.dev/docs/features/traits/standard), [fork-drop](https://vine.dev/docs/features/traits/fork-drop), [io](https://vine.dev/docs/features/io), [values-spaces-places](https://vine.dev/docs/features/values-spaces-places), [references](https://vine.dev/docs/features/references), [inverse](https://vine.dev/docs/features/inverse)
- Tooling: [/tooling/](https://vine.dev/docs/tooling/), [editor](https://vine.dev/docs/tooling/editor), [cli](https://vine.dev/docs/tooling/cli), [repl](https://vine.dev/docs/tooling/repl), [debug](https://vine.dev/docs/tooling/debug)
- Compiler: [/compiler/](https://vine.dev/docs/compiler/), [architecture](https://vine.dev/docs/compiler/architecture), [sfg](https://vine.dev/docs/compiler/sfg)
- Ivy and IVM (marked out of date by the docs): [/ivy-ivm/](https://vine.dev/docs/ivy-ivm/), [ivy](https://vine.dev/docs/ivy-ivm/ivy), [interaction-system](https://vine.dev/docs/ivy-ivm/interaction-system), [ivm](https://vine.dev/docs/ivy-ivm/ivm), [extrinsics](https://vine.dev/docs/ivy-ivm/extrinsics), [statistics](https://vine.dev/docs/ivy-ivm/statistics)
- Root library API index: https://vine.dev/root/ (navigation and module summaries only; per-item API pages not read individually)
- The metaprogramming research separately records which pages it read in full (traits/intro, traits/standard, traits/fork-drop, modules, types, structs, enums, composite, primitives (first half), compiler/architecture, ivy-ivm/ivy, tooling/cli, tooling/repl, tooling/debug) and which it skimmed (standard types, methods, root, usual, variables, values-spaces-places, patterns, conditions, io, inverse, sfg, interaction-system, extrinsics). No docs page covers derive, `if const`, `#[configurable]`, `#[basic]`, `#[manual]` or `#[impl(..)]`.

Repository (https://github.com/VineLang/vine, `main` at `cf0c325`, 2026-12-20, via `gh api`):

- Examples: `vine/examples/{fib,sub_min,stream_primes,guessing_game,primeness,sum_divisors,fizzbuzz}.vi`; also downloaded `cat`, `fib_repl`, `hello_world`, `mandelbrot*`
- Tests: `tests/programs/{inverse,lambda,par,the_greatest_show,configurable,opaque,named_impls,specializations,json,quine}.vi`; stats snapshots `tests/snaps/examples/{fib,sub_min,mandelbrot,stream_primes}/stats`, `tests/snaps/programs/par/stats`
- Standard library: `root/derive.vi` (all), `root/debug/Show.vi` (all), `root/debug/debug.vi` (all), `root/util.vi` (all), `root/logical/Default.vi` (all), `root/codec/Json.vi` (lines 300–560: `ToJson`, `FromJson` heads), `root/ops/elementwise.vi` (binary singleton and composite modules, unary composite)
- Compiler: `vine/src/components/finder.rs` (all), `finder/candidates.rs` (first 80 lines and the basic/manual filter), `components/synthesizer.rs` (all), `components/charter.rs` (attribute handling), `features/builtin.rs` (all), `features/composite.rs` (auto impls), `features/struct_.rs` (auto impl), `features/enum_.rs` (auto impl), `features/flex.rs` (all), `features/hole.rs` (Default auto impl), `features/if_.rs` (if const parse/resolve/auto impl), `features/impl_.rs` (derive charting and resolution, `become`), `features/const_.rs` (`resolve_config`), `features/inline_ivy.rs` (all), `features/{let_,labels,loop_,union,try_}.rs`, `structures/template.rs` (head), `structures/types.rs` (`TypeKind`, show), `structures/ast.rs` (`AttrKind`), `tools/repl/show.rs` (head), `specializer.rs` (const instantiation), `backend.rs` (targets, optimize pipeline)
- Ivy and IVM: `ivm/examples/hi.iv`, `ivm/src/runtime/{interact,parallel,graft}.rs`, `ivy/src/net.rs` (`FlatNet`, `FlatNode`), `ivy/src/name.rs` (head), `ivy/src/engine.rs` (head)
- CLI: `cli/src/vine_cli.rs` (`--config`, backend config)
- Repository tree: https://api.github.com/repos/VineLang/vine/git/trees/main?recursive=1
- Issues: [#544 Hedera](https://github.com/VineLang/vine/issues/544), [#257 Ivy agnosticism](https://github.com/VineLang/vine/issues/257)

Background:

- T6, *An Illustrated Guide to Interaction Nets*: https://t6.fyi/guides/inets (fetched; page appeared truncated after the parallelism section)
- Lafont, *Interaction Nets* (POPL 1990); *Interaction Combinators* (Information and Computation, 1997); Mazza, symmetric interaction combinators (2007); Lamping, optimal λ-reduction (POPL 1990); Bird, *Using circular programs to eliminate multiple traversals of data* (1984) — from our own knowledge, not re-fetched
- Bend/HVM: https://x.com/VictorTaelin/status/1985423273304473788 (**not accessible**, HTTP 402; quoted via search snippet), https://akitaonrails.com/en/2026/09/19/new-ai-language-just-released-bend-2/ (search result, not fetched), [Bend 2](../bend2/overview.md)
- Local: [design.md](../../design.md) (§5.1, §5.5, §6, §8, §11.1, §13.1, open questions 1, 2, 8, 11, 13, 19, decision log), [concepts.md](../../concepts.md), [Zig metaprogramming](../zig/metaprogramming.md) (used for page format)

**Unverified** (details on the pages): the hand-written nets and reduction counts ([runtime](runtime.md#2-how-a-function-becomes-a-net)); the centibel reading of "Speedup" and the 50–100× overhead estimate ([runtime](runtime.md#4-statistics-and-performance)); the `Partial` impls and the claim that `Pick` is inexpressible ([metaprogramming](metaprogramming.md#5-mapped-types-as-impl-search)); the build-time optimizer's exact rules ([metaprogramming](metaprogramming.md#compile-time-evaluation-the-backend-reduces-nets)); the closure-as-graft description ([metaprogramming](metaprogramming.md#a-closure-is-a-reference-plus-wires)).
