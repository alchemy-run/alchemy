# CUE: memory model

CUE has no memory model visible to the programmer: there are no references, no mutation, no allocation and no resources in the language, and a CUE value is an immutable tree (logically; a graph when cyclic references are unified) produced once by evaluation and then printed or handed to Go. Memory matters only inside the evaluator, a Go program on Go's tracing garbage collector (a runtime that periodically finds unreachable objects by following pointers from roots and frees them). There, memory behaviour follows evaluation cost: late-bound references re-evaluate their targets and can grow the graph exponentially, **structure sharing** (pointing several nodes at one evaluated node instead of copying) recovers linear size where a reference is not unified with anything else, and per-node scratch buffers are pooled. Most of the 19 sections below are short because the language has nothing to say; they say so in one line.

Back to [overview](overview.md). Evaluation itself is on [runtime](runtime.md).

| | |
| --- | --- |
| Mechanism | None in the language. Evaluator: Go's concurrent mark-sweep GC, plus free-pool reuse of per-node buffers and structure sharing of vertices |
| Decided when | Nothing at compile time (there is no compile time); everything during the single evaluation |
| GC? | Yes, Go's, inside the evaluator |
| RC? | No |
| Programmer annotations | None. Indirectly, how configurations are written (shared references vs references unified with more data, large disjunctions) decides memory use |
| What can go wrong | Out-of-memory and very long evaluations from exponential growth; leaks in long-lived Go hosts (Dagger reported "severe memory leaks", 2023); stack overflow from deep recursion in the evaluator (fixed cases in `Subsume`, v0.18) |

Snippets are **(real)** when copied from a cited source and **(sketch)** when written for this page.

## 1. The model in one example

A template referenced twice: logically each reference is a copy, and in the evaluator the unmodified reference can share. **(sketch, with the evaluator behaviour described by issue #2854 and `adt/doc.go`)**

```cue
#Base: {                       // one vertex, evaluated once
	image: "nginx:1.27"
	ports: [80, 443]
}
a: #Base                       // reference not unified with anything else:
                               //   evalv3 can share #Base's vertex (no copy)
b: #Base & {replicas: 3}       // reference unified with more: "the shared value is
                               //   unshared and evaluated again in its new context"
                               //   → a new vertex for b, with its own arcs for image, ports
// Nothing is freed explicitly. When the Go host drops the cue.Value (or the cue
// process exits), Go's GC reclaims the vertices; per-node scratch buffers
// were already returned to a free pool when each node was finalized.
```

## 2. Where values live

All on Go's heap, as `adt.Vertex` nodes (label, parent pointer, conjunct list, child arcs, base value, closedness flags) plus `adt.Num` (an `apd` arbitrary-precision decimal), strings and byte slices. There is no stack allocation the user can influence, no unboxed layout control, no arenas, and no value types; numbers are always heap decimals.

## 3. Who frees, and when

Go's garbage collector frees vertices once the host program (the `cue` CLI or a Go program holding `cue.Value`s) drops them. Inside evaluation, the per-node `nodeContext` buffers are recycled: **(real, `cue/stats/stats.go`)**

```go
// Each unification and disjunct operation is associated with an object
// with temporary buffers. Reuse of this buffer is critical for performance.
// The following counters track this.
Freed    int64 // Number of buffers returned to the free pool.
Reused   int64 // Number of times a buffer is reused instead of allocated.
Allocs   int64 // Total number of allocated buffer objects.
Retained int64 // Number of times a buffer is retained upon finalization.
```

```go
// Leaks reports the number of nodeContext structs leaked. These are typically
// benign, as they will just be garbage collected, as long as the pointer from
// the original nodes has been eliminated ...
func (s Counts) Leaks() int64 {
	return s.Allocs + s.Reused - s.Freed
}
```

## 4. Static vs runtime: what is checked when

| Property | Compile time | Run time (evaluation) | Not at all |
| --- | --- | --- | --- |
| Memory safety | | ✔ (Go's managed heap) | |
| Bounded memory use | | | ✔ (exponential cases exist) |
| Finite structure | | ✔ structural-cycle occurs check | |
| Termination | | Argued by design (no recursion) | Not proved |
| Data races | | ✔ trivially for CUE values ("A Value is considered immutable: methods may be called concurrently") | Races in the Go API were fixed in v0.18 |

## 5. Aliasing, sharing and mutation

Aliasing is unobservable: values are immutable and equality is structural ("Struct values are equal if they have the same set of regular field labels and the corresponding values are recursively equal", spec). Sharing is an evaluator optimisation that must not change results. Its rule is all-or-nothing: a reference is shared only while nothing else is unified into it (issue #2854). v0.18 widened sharing to references unified with a definition or a disjunction of definitions, so dependency graphs "evaluate once per node instead of exponentially in depth". There is no in-place update and no notion of a uniquely held value.

## 6. Linearity, affinity, uniqueness in the types

None.

## 7. Closures

No closures before the 2026 functions experiment. Under it, a function value captures the scope of its literal ("A function value captures the scope in which its literal is declared"); calls get fresh parameter cells; results are memoised "per call site and calling environment"; function values may be called any number of times, are immutable, and cannot recurse. On export a capturing function is "re-anchor[ed] … at its emission position, so exported configurations remain self-contained" (functions proposal).

## 8. Cyclic and shared data

Reference cycles (`a: b, b: a`) are allowed and resolve by idempotence to one shared value; structural cycles (a node containing its ancestor) are an error unless a non-cyclic conjunct exists (`tail: null | #List`), so every evaluated value is finite. Parent pointers, doubly linked lists and other cyclic data cannot be expressed as values; graphs are written as maps keyed by identifier. Shared immutable data is shared by pointer in the evaluator where sharing applies.

## 9. Resources that are not memory

None in the language. Files, processes, HTTP connections and listeners exist only inside `tool/*` task implementations in Go, which open and close them within one task ([effects](effects.md#6-resources)).

## 10. Effects, continuations and async

Not applicable: no effects, handlers or continuations in the language. The workflow engine runs each ready task in its own goroutine with a Go `context` for cancellation; v0.18 reduced `cue cmd` peak memory for 40 result-returning tasks "from about 500MB to about 125MB".

## 11. Concurrency

The evaluator is single-threaded per evaluation; values may be read concurrently from Go. Tasks run concurrently, and their results are filled back into the configuration by the run loop.

## 12. Escape hatches

None in the language. Go hosts can inject values (`FillPath`, injection proposals), and Wasm modules can supply builtins (`@extern("wasm")`, experimental), each with its own memory: a Wasm module's linear memory is owned by the Wasm runtime, and only scalars and structs of scalars cross.

## 13. What can still go wrong

| Failure | Possible? | By what |
| --- | --- | --- |
| Use after free, double free | No | Go's managed heap |
| Out of memory | Yes | Late binding without sharing, large or nested disjunctions, exporting a shared result (which re-expands it); "Exporting many unifications of empty or single-field structs no longer takes exponential memory" (v0.18 fix) |
| Leaks | Yes, in long-lived hosts | Dagger's founder: "severe memory leaks" reported upstream and unfixed at the time (Hacker News); `Counts.Leaks` tracks unreturned buffers |
| Stack overflow | Yes, in the evaluator | v0.18 fixed "panics and a stack overflow in `Subsume`" |
| Hangs | Yes | Fixed cases in v0.17.1, v0.18.0, v0.18.1 |
| GC pauses | Yes | Go's GC, rarely relevant for a one-shot CLI |

## 14. Proofs and erasure

No prover. "Erasure" exists only in the export sense: definitions, hidden fields, optional fields, pattern constraints and attributes are not emitted by `cue export`, so schema-level information is dropped from the data form while the `cue.Value` keeps it.

## 15. Other targets

The playground runs the Go evaluator compiled to Wasm in the browser (Go's own GC inside Wasm linear memory); `libcue` exposes it to C over cgo, with handles to Go-owned values (we did not read `libcue`'s ownership rules).

## 16. Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| Billion Laughs: "203 unifications and 388 conjuncts, which is linear in the size of the input" | Issue #2854 update, 2026-10-16 | Project's own measurement |
| 1000-reference chain: "about 500,000 conjunct operations to about 2,000" | Same | Same |
| v0.17: "reduce allocated objects by up to 16%" | Release notes | Vendor claim, no benchmark published in notes |
| v0.18: nested disjunctions "allocate up to 16% less memory" | Release notes | Same |
| `cue cmd` 40 tasks: ~500MB to ~125MB peak | v0.18 release notes (#4509) | Same |
| Embedding binary 66MiB vs 25MiB | v0.18 release notes (#4514) | One reported case |

## 17. What it costs the programmer

Nothing to annotate. The cost is indirect: knowing which patterns are expensive (a reference unified with extra fields in a loop over thousands of entries; disjunctions nested in templates) and diagnosing them with `CUE_STATS_FILE` counters rather than with types. No compiler errors relate to memory.

## 18. Rosetta: six small tasks

### 1. In-place map

Not expressible: there is no mutation. A list comprehension builds a new list. **(sketch)**

```cue
xs: [1, 2, 3]
doubled: [for x in xs {x * 2}]   // [2, 4, 6]; xs unchanged; both live until the host drops them
```

### 2. Call a closure twice

Only under the functions experiment; capturing is allowed, calling twice is allowed, nested calls are memoised. **(sketch, syntax from the functions proposal)**

```cue
@experiment(functions)

big: [for i in [0, 1, 2, 3] {i}]                       // a "heap value"
f: func(n: int) -> int: n + len(big)                  // captures big
applyTwice: func(g: func(int) -> int, x: int) -> int: g(g(x))
out: applyTwice(f, 0)                                 // 8
```

### 3. Tree with parent pointers

Rejected as a value: a child that refers to its ancestor is a structural cycle. **(real, master spec, checked)**

```cue
// Disallowed: another infinite structure (a:{b:{d:{b:{d:{...}}}}}, ...).
a: {
    b: c
}
c: {
    d: a
}
```

```text
c.d: structural cycle
```

The idiom is an id-keyed map with parent ids, checked by a constraint. **(sketch)**

```cue
nodes: [ID=string]: {
	parent?: string
	if parent != _|_ { _parentExists: nodes[parent] }   // fails if the parent id is unknown
}
nodes: root: {}
nodes: a: parent: "root"
// freeing: the host drops the value; Go's GC collects it
```

### 4. Open a file, use it, guarantee it is closed

Only in the tooling layer; the task opens and closes the file inside its Go implementation, including on error. **(sketch, using `tool/file.Read`)**

```cue
// hello_tool.cue
package p
import "tool/file"
command: show: {
	read: file.Read & {filename: "config.yaml", contents: string}
}
```

### 5. Share a large immutable value between two concurrent tasks

Two tasks that both reference the same field read the same evaluated configuration; nothing is copied for them, and the value cannot change. **(sketch)**

```cue
// share_tool.cue
package p
import "tool/exec"
big: [for i in [0, 1, 2, 3, 4, 5, 6, 7] {"item-\(i)"}]
command: both: {
	one: exec.Run & {cmd: ["echo", "\(len(big))"]}
	two: exec.Run & {cmd: ["echo", big[0]]}           // runs concurrently with one
}
```

### 6. Use after free / use after move

Neither exists. Using a value twice is ordinary, and the nearest analogue of "giving a value away" is unifying it with something that conflicts, which produces bottom, not a dangling reference. **(real, tour "Bottom", with output)**

```cue
a: 1
a: 2
```

```text
a: _|_ // a: conflicting values 2 and 1
```

## 19. Takeaways as options

| Option | Gives | Costs |
| --- | --- | --- |
| A purely declarative configuration fragment with no memory model at all | Nothing for users to learn about memory; aliasing unobservable | No control; memory use decided by evaluator heuristics |
| Structure sharing in an evaluator whose semantics is copying | Linear memory for common templates | All-or-nothing; any extra conjunct forces a copy |
| Structural-cycle occurs check plus recursion only under a disjunction | Every value finite; no cyclic heap structures | No parent pointers; graphs must be encoded with ids |
| Pooling per-node scratch buffers and exposing leak counters | Lower GC pressure; diagnosable leaks | Implementation detail tied to one evaluator |

## Corrections applied to other pages

Applied on 2026-12-20, except those aimed at `perspectives/`, which are handled in the perspective documents.

None. `memory-concepts.md` and the existing perspectives do not mention CUE.

## Sources

All read 2026-12-20.

- Issue #2854 (late binding, structure sharing, numbers): https://github.com/cue-lang/cue/issues/2854
- `cue/stats/stats.go` (buffer counters, `Leaks`): https://github.com/cue-lang/cue/blob/master/cue/stats/stats.go
- `internal/core/adt/composite.go`, `doc.go`, `share.go`: https://github.com/cue-lang/cue/tree/master/internal/core/adt
- `cue/types.go` (immutability and concurrency of `Value`): https://github.com/cue-lang/cue/blob/master/cue/types.go
- Spec, master ("Structural cycles", equality): https://github.com/cue-lang/cue/blob/master/doc/ref/spec.md
- Tour "Bottom" and "List comprehensions": https://cuelang.org/docs/tour/
- Functions proposal (closures, memoisation, export): https://github.com/cue-lang/proposal/blob/main/designs/language/4484-functions.md
- Release notes v0.17.0, v0.18.0, v0.18.1: https://github.com/cue-lang/cue/releases
- Dagger founder on memory leaks: https://news.ycombinator.com/item?id=46265956
- `cue/inject/wasm/doc.go`: https://github.com/cue-lang/cue/blob/master/cue/inject/wasm/doc.go
