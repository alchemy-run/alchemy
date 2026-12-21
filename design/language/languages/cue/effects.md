# CUE: effects

CUE evaluation has no effects: no I/O, no clock, no randomness, no mutation, and errors are values (bottom) rather than control flow. Everything effectful lives in a separate **tooling layer**: files named `*_tool.cue` declare `command`s made of **tasks** (`exec.Run`, `file.Read`, `http.Do`, `cli.Ask`, `os.Getenv`, and an experimental `http.Serve`), and `cue cmd` runs them as a dataflow graph, starting each task once its inputs are concrete, filling its outputs back into the configuration and re-evaluating. There are no effect types, handlers or continuations; ordering comes from data dependencies (plus an explicit `$after`); concurrency comes from running every ready task in its own goroutine; cancellation comes from Go's `context`. The 2026 functions proposals keep this split ("foreign functions assumed impure unless marked pure, with impure evaluation strictly contained") and push host functions in through the Go API rather than adding effects to the core.

Back to [overview](overview.md).

Snippets are **(real)** when copied from a cited source and **(sketch)** when written for this page.

## 1. Evaluation is pure and repeatable

The only inputs to an evaluation are source files, imported packages (pinned by the module system), files embedded with `@embed`, and values injected with `@tag` or from the Go host. "One of CUE's core concepts is that evaluations should be *repeatable*: given the same input, the same output should be produced. However, sometimes it can be necessary to introduce context or other information into an evaluation that might cause the output to vary" (injection how-to). Injection is explicit and visible in the source. **(real, "Injecting a value using a tag attribute", abridged)**

```cue
B: *"bar" | string @tag(b)
C: string @tag(name)
```

The standard library performs no I/O during evaluation. The `tool/*` packages only define task *schemas*; only `cue cmd` executes tasks, and the loader excludes `_tool.cue` files in every other mode (the loader's error text is "_tool.cue files excluded in non-cmd mode", `cue/load/loader_common.go`).

## 2. Errors are values

Every evaluation error is bottom: "Implementations may associate error strings with different instances of bottom; logically they all remain the same value" (spec). There are two kinds in practice: **incomplete** errors (a value is not concrete yet, and may become so with more information) and permanent ones (a conflict). The Go API reports them as `cue.IsIncomplete(err)`.

### Raising: `error(msg)`

The `error` builtin creates a custom bottom with a message; inside a disjunction it is reported only if every arm fails. **(real, master spec "`error`")**

```cue
a: 1/0 | error("infinity and beyond!: \(1/0)")
#Option: {"one" | "two" | "three" | error("invalid option \(self)")}
```

### "Catching": defaults over bottom, and `try`

There is no exception handling. The idiom `*expr | fallback` works because `_|_ | v` is `v`, and it hides every error in `expr`. The `try` experiment (preview since v0.16) makes the tolerated failures explicit with `?` markers: **(real, try proposal 4019)**

```cue
x: try { foo?[a?.b]? } else { "fallback" }
```

Only the references marked `?` may be absent; any other error still propagates.

## 3. The tooling layer: commands and tasks

A command is a field under the top-level `command`; its tasks are structs unified with a task type from `tool/*`. Inputs of tasks may refer to outputs of others; the tool "does a static analysis of the configuration and only starts tasks that are fully specified. Upon completion of each task, cue rewrites the instance, filling in the completed task, and reevaluates which other tasks can now start" (`cue help commands`). **(real, `cue help commands`)**

```cue
package foo
import (
	"tool/cli"
	"tool/exec"
	"tool/file"
)
city: "Amsterdam"
command: prompter: {
	var: file: *"out.txt" | string @tag(file)
	ask: cli.Ask & {
		prompt:   "What is your name?"
		response: string
	}
	// starts after ask
	echo: exec.Run & {
		cmd:    ["echo", "Hello", ask.response + "!"]
		stdout: string // capture stdout
	}
	// starts after echo
	append: file.Append & {
		filename: var.file
		contents: echo.stdout
	}
	// also starts after echo
	print: cli.Print & {
		text: echo.stdout
	}
}
```

The schema of commands and tasks is itself CUE (`pkg/tool/tool.cue`): a task has a `$id` naming its Go implementation and an optional `$after` for ordering without data flow. **(real, `cue help commands`)**

```cue
Task: {
	$id: =~#"\."#
	$after?: Task | [...Task]
}
```

### The task types

A task type is a schema whose output fields the Go implementation fills. **(real, `pkg/tool/exec/exec.cue`, abridged)**

```cue
Run: {
	$id: _id
	_id: "tool/exec.Run"
	cmd: string | [string, ...string]
	dir?: string
	env: *{[string]: string} | [...=~"="]
	stdout: *null | string | bytes
	stderr: *null | string | bytes
	stdin: *null | string | bytes
	success: bool
	mustSucceed: bool | *true
}
```

| Package | Tasks |
| --- | --- |
| `tool/cli` | `Print`, `Ask` |
| `tool/exec` | `Run` |
| `tool/file` | `Read`, `Append`, `Create`, `Symlink`, `Glob`, `Mkdir`, `MkdirAll`, `MkdirTemp`, `RemoveAll` |
| `tool/http` | `Do` (and `Get`, `Post`, `Put`, `Delete`), `Serve` (experimental) |
| `tool/os` | `Getenv`, `Setenv`, `Environ`, `Clearenv` |

Effects are therefore *declared* as data with a type, and their results become constraints. A task whose output conflicts with a constraint fails like any other unification (`success: true` forces a fatal error on a non-zero exit).

### How tasks are found

"Tasks are found as regular fields underneath the top-level `command` field … regular fields may be produced by comprehensions or from the result of other tasks, which can result in discovering more tasks" (`cue help commands`). Discovery is dynamic: the set of effects is not known until evaluation, which is why a `cmdreferencepkg` experiment exists to restrict it.

## 4. Scheduling, concurrency and cancellation

The engine is `tools/flow`, a public Go package: "A Task A depends on another Task B if A, directly or indirectly, has a reference to any field of Task B … Cyclic dependencies are thereby not allowed." Every ready task runs in its own goroutine: **(real, `tools/flow/run.go` comment)**

```go
// The implementation starts a goroutine for each user-defined task, instead of
// having a fixed pool of workers. The main reason for this is that tasks are
// inherently heterogeneous and may be blocking on top of that.
```

Cancellation is Go's: "When Run stops early, because of an error or because ctx is canceled, it cancels the context of the tasks still running and returns without waiting for them to finish." A task may return `flow.ErrAbort` to skip its dependants without failing. There is no per-task timeout in the language except where a task type offers one (`http.Do` gained `timeout` in v0.18). v0.18 cut peak memory of `cue cmd` with 40 result-returning tasks "from about 500MB to about 125MB".

The `flow` source records the intended direction and its tension with the lattice: **(real, `tools/flow/flow.go` comment)**

```go
// Note that such streaming applications would also cause configurations to
// potentially not become increasingly more specific. Instead, a Task would
// replace its old result each time it is updated.
```

## 5. CUE as a server: `tool/http.Serve` (experimental)

A `Serve` task routes requests to a CUE-evaluated response; each request's fields are filled as data and the response is computed by unification. Its docs still say EXPERIMENTAL; fixes to it appear throughout the v0.18 pre-releases. **(real, `pkg/tool/http/http.cue`, abridged)**

```cue
Serve: {
	listenAddr!: string
	routing: { path: string, method?: string }
	request: {
		method: string
		body: *bytes | string
		value?: _                          // e.g. json.Unmarshal(body)
		pathValues: [string]: string
		form: [string]: [string, ...string]
	}
	response: {
		statusCode?: int & >=100 & <=999
		body?: *bytes | string
	}
}
```

A response that violates its schema becomes a reported error rather than a crash: the test expects `response.statusCode: invalid value 0 (out of bound >=100)` (`cmd_serve.txtar`, issue #4465).

## 6. Resources

There are no handles, scopes or finalizers in the language. A `file.Read` task opens, reads and closes inside its Go implementation; the configuration only ever sees the contents. The same holds for HTTP bodies and process pipes.

## 7. Toward foreign functions

The 2026 proposals keep effects out of the core while letting a host add computation:

| Proposal | What it adds | Effects story |
| --- | --- | --- |
| Functions (4484), experiment in v0.18 | CUE function literals and types; "Native CUE functions have no side-effect primitives and are pure by construction" | FFI deferred; "foreign functions assumed impure unless marked pure, with impure evaluation strictly contained" |
| User-provided functions and validators (4293), proposal | `cue.NewPureFunc1..10` wraps Go functions; "the 'Pure' prefix indicates that these functions are *referentially transparent*" | Purity asserted by the Go author, not checked |
| Value injection (4294), proposal | `@extern(inject)` and `@inject` fields filled by a Go `Injector` with an `Allow` authorization callback | Host decides, per instance, what may be injected |

One foreign-function path already exists, experimentally: Wasm modules called as builtins. **(real, `cue/inject/wasm/doc.go`)**

```cue
@extern("wasm")
package p

add: _ @wasm("foo.wasm", abi=c, sig="func(int64, int64): int64")
```

"Even though CUE can load [WASI] modules, the loaded modules do not currently have access to a WASI environment", so such functions cannot perform I/O; the CLI enables it only when built with the `cuewasm` tag.

The functions proposal also explains why effects cannot simply be added: "CUE's evaluation model assumes the result is independent of evaluation order, and unrestricted side effects during unification or disjunction exploration would make evaluation unpredictable."

## 8. What is absent

No effect types or rows, no handlers, no continuations, no async/await, no fibers inside CUE, no exceptions, no mutable state, no resource types. The only "effect system" is the file-level split between ordinary files and `_tool.cue` files, plus task types.

## What to take (options)

| Option | Gain | Cost |
| --- | --- | --- |
| A pure evaluation core with effects only in a separate, explicitly marked layer | Configuration stays hermetic and cacheable; effects are visible by file | Two languages in one; the effect layer has none of the core's guarantees |
| Effects as typed task values whose outputs flow back as constraints | Ordering by data dependency, no sequencing syntax; outputs validated like any data | Discovery is dynamic; hard to know statically which effects a command performs |
| Readiness = "inputs are concrete" | A natural scheduler for deploy-time dataflow (create A, read its ARN, create B) | Fixed-point re-evaluation after each task; cost grows with configuration size |
| Explicit injection points (`@tag`, `@embed`, `@inject` with authorization) | Every non-hermetic input is declared at the use site | More attributes, interpreted outside the core |
| Errors as bottom values with positions | Uniform with conflicts; easy to aggregate | No typed error channel; "catching" is disjunction or `try` |

## What to leave (options)

| CUE choice | Why not |
| --- | --- |
| No effect typing at all | Alchemy wants effects and Layers in the type system and IAM derived from them |
| Purity of host functions asserted by naming (`NewPureFunc`) | A verification-oriented language needs purity checked or recorded as trust |
| Batch-only dataflow with monotone refinement | Long-running runtimes (servers, streams) need replacement, which the `flow` authors note breaks monotonicity |

## Questions raised

1. Alchemy's deploy stage is a dataflow over resources whose outputs feed other inputs. Is `cue cmd`'s "start a task when its inputs are concrete, fill its outputs, re-evaluate" the right execution model for a deploy plan, with effect handlers only at run time?
2. Can the "outputs flow back as constraints" idea give deploy-time validation for free (an ARN that does not match `=~"^arn:aws:iam::"` fails unification)?
3. How would IAM least privilege be inferred from a task graph like this, given that task discovery is dynamic?

## Sources

All read 2026-12-20.

- `cue help commands`, `cue help cmd`: https://cuelang.org/docs/reference/command/cue-help-commands/ and https://cuelang.org/docs/reference/command/cue-help-cmd/
- Tool packages: https://github.com/cue-lang/cue/tree/master/pkg/tool (`tool.cue`, `exec/exec.cue`, `file/file.cue`, `http/http.cue`, `cli/cli.cue`, `os/os.cue`)
- `tools/flow` source (`flow.go`, `run.go` comments): https://github.com/cue-lang/cue/tree/master/tools/flow
- `cmd/cue/cmd/testdata/script/cmd_serve.txtar` (Serve behaviour): https://github.com/cue-lang/cue/blob/master/cmd/cue/cmd/testdata/script/cmd_serve.txtar
- cue.dev stdlib reference for `tool/http` (experimental status), via search summary: https://cue.dev/docs/reference/stdlib/tool-http/
- Spec, master: "Bottom and errors", "`error`": https://github.com/cue-lang/cue/blob/master/doc/ref/spec.md
- Injection how-to: https://cuelang.org/docs/howto/inject-value-into-evaluation-using-tag-attribute/
- Proposals 4019 (try), 4484 (functions: security, FFI), 4293, 4294: https://github.com/cue-lang/proposal/tree/main/designs
- Release notes v0.18.0 (`cue cmd` memory, `http.Do` timeout): https://github.com/cue-lang/cue/releases/tag/v0.18.0
