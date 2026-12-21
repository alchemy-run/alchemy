# CUE: runtime

CUE has no compiler, no target code and no run time in the usual sense: a CUE program is evaluated once, by a graph-unification evaluator written in Go, and the result is printed as data (JSON, YAML, TOML, CUE) or handed to Go code as a `cue.Value`. Everything interesting about CUE's "runtime" is therefore the evaluator: how it represents values (vertices with lists of conjuncts), how it resolves references (late binding, by re-evaluating the referenced expressions in place), why that can be exponential, and how the `evalv3` rewrite (2023–2025) recovered linear time in many cases with structure sharing and a dependency-driven scheduler. Interop is through Go (the library is the implementation), C (`libcue`, preview), Java (via `libcue`) and a Wasm build of the Go code for the browser playground. Memory gets a short section here and a full page in [memory](memory.md).

Back to [overview](overview.md).

Snippets are **(real)** when copied from a cited source and **(sketch)** when written for this page.

## 1. Pipeline

```
source ─parse→ cue/ast ─compile→ adt expressions ─evaluate (unify, schedule, close)→ adt.Vertex graph ─export→ cue/ast ─encode→ JSON / YAML / TOML / CUE / JSON Schema / OpenAPI
                                                         ▲
                                     Go host: cue.Value API (LookupPath, Unify, FillPath, Validate, Subsume)
```

The packages under `internal/core` are the stages: `compile` (AST to the abstract data types), `adt` (the evaluator: unification, disjunctions, closedness, cycles, comprehensions, a task scheduler, structure sharing), `dep` and `toposort` (dependencies and field order), `export` (back to syntax), `subsume` (the order), `convert` (Go values). There is no intermediate code and no bytecode; evaluation walks the expression graph.

## 2. Values in the evaluator

A node is an `adt.Vertex`: a label, a parent, a list of **conjuncts** (the expressions that apply to it, each with its environment), child arcs, and a base value once finalized. **(real, `internal/core/adt/composite.go`)**

```go
type Vertex struct {
	// Parent links to a parent Vertex. ...
	Parent *Vertex
	// State:
	//   eval: nil, BaseValue: nil -- unevaluated
	//   eval: *,   BaseValue: nil -- evaluating
	//   eval: *,   BaseValue: *   -- finalized
	state *nodeContext
	...
	// ClosedRecursive indicates whether this Vertex is recursively closed.
	ClosedRecursive bool
```

### References: a copy in principle, an environment in practice

The spec defines a reference as a copy of the referenced expression; the implementation avoids copying by resolving each reference in an `Environment` recording where it was referenced. **(real, `internal/core/adt/doc.go`)**

```go
// A Resolver is resolved within the context of an Environment. In CUE, a
// reference is evaluated by substituting it with a copy of the value to which
// it refers. ...
// The implementation doesn't actually copy referred values, but rather resolves
// references with the aid of an Environment.
```

### A scheduler over field properties

`evalv3` evaluates by tasks that each need or provide properties of fields ("whether the field exists", "the scalar value", "the set of all conjuncts", "the set of all sub fields", "the recursively evaluated value"). A cycle among tasks is not an error by itself: "the scheduler will commence an unblocking mechanism … once a node is detected to be blocking, it may no longer become more specific. In other words, it is 'frozen'" (`sched.go`). This is how reference cycles like `x: y + 100, y: x - 100, x: 200` resolve.

## 3. Why evaluation can be exponential

Late binding means every reference re-evaluates the referenced expressions in its own context. **(real, issue #2854)**

```cue
a: exp: ... // some really expensive expression
b: a.exp
```

"In theory, `exp` needs to be evaluated twice: once at `a` and once at `b`." Nested references multiply. The issue's "Billion Laughs" input is the canonical stress case. **(real, issue #2854)**

```cue
a: ["lol", "lol", "lol", "lol", "lol", "lol", "lol", "lol", "lol"]
b: [a, a, a, a, a, a, a, a, a]
c: [b, b, b, b, b, b, b, b, b]
// ... up to
i: [h, h, h, h, h, h, h, h, h]
```

Disjunctions multiply the other way: unification distributes over `|`, so `(a|b) & (c|d) & (e|f)` has up to 8 combinations before elimination, and defaults double the bookkeeping (each value is a value/default pair). The spec's own note on defaults: anything else "starts to smell like an NP-complete constraint solving problem. (Basic graph unification itself is pseudo linear.)"

### Structure sharing

When a reference is not unified with anything else, the referenced vertex can be shared instead of re-evaluated. Status from the issue (update 2026-10-16): sharing has been "on by default since evalv3 became the default in v0.13.0"; the Billion Laughs input "now evaluates with 203 unifications and 388 conjuncts, which is linear in the size of the input"; a chain of 1000 references "dropped from about 500,000 conjunct operations to about 2,000". The limits, in the same update: "Sharing is still all or nothing": once a reference is unified with other values, "the shared value is unshared and evaluated again in its new context"; and consumers can still blow up by walking or exporting the whole result.

### Recent performance work, as reported in release notes

| Release | Claim (quoted where in quotes; v0.15 paraphrased from a search summary) |
| --- | --- |
| v0.15.0 | evalv2 deleted; memory use down roughly 4–6%; an exponential slowdown on chains of references removed |
| v0.17.0 | changes "should reduce allocated objects by up to 16%, reducing GC overhead and memory usage" |
| v0.18.0 | references unified with a definition or disjunction of definitions now shared: dependency graphs "evaluate once per node instead of exponentially in depth" (#4512, #4513); nested disjunctions "up to 9% faster and allocate up to 16% less memory"; "Exporting many unifications of empty or single-field structs no longer takes exponential memory" |
| v0.18.0 (functions) | call results "memoized per call site and calling environment … deeply nested calls evaluate in linear rather than exponential time" (proposal) |
| v0.18.1 | `shortcircuit`: "chains of `&&` and `||` no longer take time exponential in their length"; "Builtin packages are now loaded once per process and shared by all contexts" |

These are the project's own statements; we found no independent benchmarks.

## 4. The evaluator rewrite (evalv3)

| Version | Step |
| --- | --- |
| v0.9.0 | `evalv3` opt-in (`CUE_EXPERIMENT=evalv3`), with initial structure sharing |
| v0.13.0 | `evalv3` on by default |
| v0.15.0 | `evalv2` deleted |
| v0.17–v0.18 | comprehension scheduling reworked; closedness algorithm reworked; "simplifies future work such as `evalv4`" |

The upgrade FAQ lists the motivation: "a new disjunction algorithm, a new cycle detection algorithm, a new closedness algorithm, and a new `cue trim` algorithm", and says the old evaluator "is affected by dozens of bugs which would have been very difficult to fix incrementally due to limitations in its design." Comments mentioning `evalv4` already appear in the master evaluator.

### Observing cost

`CUE_STATS_FILE` makes `cue` write evaluator counters per run. **(real, "Logging statistics from the CUE evaluator", abridged)**

```text
$ export CUE_STATS_FILE=stats.cue
$ cue vet -c someFile.cue
$ cat stats.cue
CUE: {
	EvalVersion:  3
	Unifications: 4
	Disjuncts:    0
	Conjuncts:    4
	Freed:        4
	Reused:       0
	Allocs:       4
	...
}
Go: { AllocBytes: 1954416, AllocObjects: 8582 }
Proc: { UserNano: 1829000, SysNano: 4553000, MaxRssBytes: 19881984 }
```

## 5. Evaluation strategy

Lazy and demand-driven in effect, but the semantics are order-independent, so the spec deliberately specifies no operational order: "As the unification operation is communitive, transitive, and reflexive, implementations have a considerable amount of leeway in choosing an evaluation strategy" (`impl.md`). The implementation note there also explains why depth-first graph unification from the literature does not apply directly: "In CUE, the typed feature structures indicated by references may still need to be evaluated … The simple solution is to deploy a breadth-first evaluation strategy." Incomplete expressions "may be left unevaluated until a concrete value is requested at the application level" (spec).

## 6. Numbers

Numbers are `apd` arbitrary-precision decimals (`github.com/cockroachdb/apd/v3`). Since v0.18.0 integer operations use an exact context; float operations still round to 34 decimal digits. **(real, `internal/internal.go`)**

```go
// BaseContext is used as CUE's default context for arbitrary-precision decimals.
var BaseContext = Context{*apd.BaseContext.WithPrecision(34)}

// ExactContext is like [BaseContext] but never rounds, as apd treats a
// precision of zero as unlimited.
//
// Integer arithmetic uses it so that results keep arbitrary precision, which
// doc/ref/spec.md requires ...
var ExactContext = Context{apd.BaseContext}
```

34 decimal digits is about 113 bits of mantissa, below the spec's "mantissa of at least 256 bits" for floats (our arithmetic from the two sources; we did not test it). The tour's output shows the 34 significant digits: `piPlusOne: 4.141592653589793238462643383279503`.

## 7. Targets and interop

| Host | How | Status |
| --- | --- | --- |
| Go | `cuelang.org/go` is the implementation; `cuecontext`, `cue`, `cue/load`, `encoding/*`, `tools/flow` | Main API; v0.18 adds `cue.Unify` for many values at once |
| C | `libcue` shared library over cgo | "experimental technology preview" |
| Java | `cue-api-java` over `libcue` | Tutorials on the site |
| Browser | The playground is "a WASM-compiled Go application" behind a TypeScript UI | Playground only; no supported JS library found |
| Wasm modules as builtins | `cue/inject/wasm`: `@extern("wasm")` plus `add: _ @wasm("foo.wasm", abi=c, sig="func(int64, int64): int64")`; scalars and structs of scalars over the C ABI; modules get no WASI environment; `cue` CLI only when built with the `cuewasm` tag | "experimental" (package dated 2023) |
| Data formats | JSON, YAML, TOML, text, binary, JSON Schema, OpenAPI, Protobuf, Go types, INI (experimental, v0.18) | Via `encoding/*` and `cue import/export/def` |

The Go API's values are immutable and shareable across goroutines: "A Value is considered immutable: methods may be called concurrently" (`cue/types.go`); v0.18 fixed data races in `Iterator.Next` and `LookupPath`. Embedding CUE in Go has a binary-size cost: v0.18 notes "one reported binary was 66MiB rather than 25MiB" before a fix, and a `cuenotemplate` build tag to drop `text/template`.

## 8. Serialization of values and closures

Values serialise to their concrete data forms, or to CUE syntax with `Value.Syntax` / `cue def`, which can keep constraints, definitions and (with `--inline-imports`) inlined imports. Closures do not exist outside the functions experiment; there, "Exporting a function that captures fields of enclosing structs re-anchors the literal at its emission position, so exported configurations remain self-contained. A partially applied value currently exports as its underlying function literal; round-tripping the bound arguments through export is left for later" (functions proposal). The openlists proposal names round-tripping as a goal: "a small part of a larger effort to make `export(A) & A` always succeed."

## 9. Memory

CUE programs allocate nothing the programmer can see; the evaluator allocates vertices and per-node scratch buffers on Go's garbage-collected heap, reuses buffers from free pools, and its memory blow-ups follow its time blow-ups (late binding, disjunctions, unshared references). See [memory](memory.md).

## What to take (options)

| Option | Gain | Cost |
| --- | --- | --- |
| Structure sharing of unmodified references in an evaluator with copy semantics | Exponential-to-linear on common inputs (Billion Laughs: 203 unifications) | "All or nothing": any added conjunct unshares |
| Memoising call results per call site and environment | Linear cost for nested calls of pure functions | Only valid because functions are pure and non-recursive |
| A dependency-driven task scheduler with "freeze when blocked" | Solves reference cycles and comprehension ordering without a fixed order | Hard to reason about; the source of many 2026 regressions |
| Exposing evaluator counters (`CUE_STATS_FILE`) | Users can see unifications/disjuncts/allocs | Counters tied to one implementation |
| Exact integers and decimal floats | No IEEE surprises in configuration | Slower than machine arithmetic; float precision below the spec |

## What to leave (options)

| CUE choice | Why not |
| --- | --- |
| Late binding as the definition of references | Makes cost depend on how values are shared, not on what is written |
| One implementation in Go, other hosts through cgo or Wasm | A language targeting native and JS needs first-class backends |
| No static compilation of schemas into validators | CUE's own "future plans" name it ("producing *native code* that implements CUE constraints") but it does not exist yet |

## Questions raised

1. If the new language uses unification for records, should references be by value (sharing by construction, as in a functional language) rather than late-bound copies?
2. Could schemas be compiled ahead of time into validators for each target (native and JS), which CUE lists only as a plan?
3. Is memoisation of pure, non-recursive calls enough for deploy-time evaluation of Alchemy stacks, or does it need incremental re-evaluation (salsa-style) across edits?

## Sources

All read 2026-12-20.

- Issue #2854 "Performance: avoiding duplicating reusable work" (late binding, Billion Laughs, structure sharing numbers, 2026-10-16 update): https://github.com/cue-lang/cue/issues/2854
- Release notes v0.9.0, v0.12.0, v0.15.0 (via search summary), v0.17.0, v0.18.0, v0.18.1: https://github.com/cue-lang/cue/releases
- "Upgrading from evalv2 to evalv3": https://cuelang.org/docs/concept/faq/upgrading-from-evalv2-to-evalv3/
- "Logging statistics from the CUE evaluator": https://cuelang.org/docs/howto/log-statistics-from-the-cue-evaluator/
- `doc/ref/impl.md` (evaluation strategy): https://github.com/cue-lang/cue/blob/master/doc/ref/impl.md
- Evaluator source: `internal/core/adt/doc.go`, `composite.go`, `sched.go`, `share.go`, `decimal.go`; `internal/internal.go`; `cue/types.go`; `cue/stats/stats.go`: https://github.com/cue-lang/cue/tree/master/internal/core
- Functions proposal, "Native implementation notes" and "Performance": https://github.com/cue-lang/proposal/blob/main/designs/language/4484-functions.md
- openlists proposal (round-trip goal): https://github.com/cue-lang/proposal/blob/main/designs/language/4500-openlists.md
- `libcue` how-to: https://cuelang.org/docs/howto/build-libcue-shared-library/; playground README: https://github.com/cue-lang/cuelang.org/tree/master/playground
- "How CUE works with Go" (future plans: native code from constraints): https://cuelang.org/docs/concept/how-cue-works-with-go/
