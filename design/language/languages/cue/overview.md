# CUE

> A configuration and constraint language in which types, constraints, defaults and data are all values in one order, combined by a single operation, **unification** (`&`). A schema, a team's policy and a deploy's data are therefore the same kind of thing: write them in any order, in any file, and CUE checks that they all hold at once.

Made by Marcel van Lohuizen (earlier a co-designer of Google's GCL/BCL configuration languages) and CUE Labs · open source since 2018 (repository headers; exact first release unverified) · current release **v0.18.1** (2026-12-16), the first long-term-support line · one implementation, in Go: the `cue` CLI, a Go library, a C library preview, a Wasm playground · pre-1.0, actively developed, language still changing per version.

Back to [the language index](../../README.md). The research assessment is in [assessment](assessment.md); every construct is in [syntax](syntax.md).

Snippets are **(real)** when copied or lightly abridged from a cited source (the spec, the docs, whose outputs are recorded by running each example, release notes, proposals) and **(sketch)** when written for this page and not run.

## The pitch in one program

Three stakeholders, three files, no ordering between them. The team agrees a schema, operations adds a policy, a developer supplies YAML. **(real, cuelang.org "How CUE enables configuration"; schema abridged to `App`; output as recorded by the docs against v0.17.0)**

`schema.cue`, agreed by the whole team:

```cue
package config

App: {
	name!:       string   // `!`: someone must supply it
	memory!:     int
	replicas!:   int
	replicaMem?: number   // `?`: constrained if present
}
```

`policy.cue`, owned by operations, unified with the schema rather than layered on it (the comments are added here; positions in the error refer to the original file):

```cue
package config

import "strings"

App: {
	name:       !~#"\."#                 // a constraint, not a value: "no dots"
	memory:     >=1024 & <10240          // bounds are values too
	replicas:   >=2
	replicaMem: memory/replicas & >=1024 // a rule over a *derived* field
}

Config: {
	appName:      strings.MaxRunes(62)   // a stdlib function used as a validator
	appMemory:    >=(replicaCount * 1024)
	replicaCount: >=2
	clusterName:  "PROD" | "STAGE" | "DEV"
	region:       "EU" | "NA" | "APAC" | "AMEA"
}
```

`values.yml`, the application developer's data:

```yaml
app:
  name: frontend-ng
  memory: 3072
  replicas: 4
```

```text
$ cue vet -c . values.yml -d '{ app: App }'
app.replicaMem: invalid value 768.0 (out of bound >=1024):
    ./policy.cue:9:32
    ./policy.cue:9:14
```

`App` is declared twice, in two files, and the two declarations are simply unified: neither "extends" or "overrides" the other. The YAML was unified in too, so `memory/replicas` became `768.0`, which met `>=1024` and produced **bottom** (`_|_`, the error value). The error names both positions that disagree. With `replicas: 3` the same files export JSON. Doing this in most configuration systems takes a schema language, a policy engine and a data format; here they are one language and one operation.

## What makes it different

### Types, constraints and data are one kind of value

There is no separate type language. `int`, `>=0`, `"tcp" | "udp"`, `{port: int}` and `8080` all sit in one **lattice** (an order in which any two values have a greatest lower bound, their unification `&`, and a least upper bound, their disjunction `|`). Top `_` is "anything"; bottom `_|_` is the error. **(real, spec "Bounds" and "Disjunction")**

```cue
>=0 & <=7 & >=3 & <=10   // >=3 & <=7     constraints simplify
2.5 & int & >1 & <5      // _|_           a float is never an int
(int | string) & "foo"   // "foo"         a union narrowed by a literal
uint8: >=0 & <=255       // "types" like uint8 are just predeclared bounds
```

**(real, tour "Bounds", output recorded by the docs)**

```text
zero:   _|_ // zero: invalid value 0 (out of bound >10)
float5: _|_ // float5: invalid value 5.0 (out of bound >5.0)
```

What the evaluator did: kept every constraint as a value, simplified the ones it understands, and turned a contradiction into bottom with a message. Literal types, refinements and enums need no extra feature.

### Unification combines; nothing overrides

A field may be declared any number of times, anywhere in the package; all declarations unify, so order never matters. A concrete value, once written, is final: another file can conflict with it but never replace it. **(real, tour "Order irrelevance")**

```cue
a: {X: 1, O: int}
a: {X: int, O: 2}   // a: {X: 1, O: 2}
```

**(real, "How CUE enables configuration": a CUE policy checking a GitHub Actions workflow)**

```text
$ cue vet -c check.cue .github/workflows/deploy-to-ecs.yml -d 'Workflow'
jobs.deploy."runs-on": conflicting values "ubuntu-latest" and "ubuntu-20.04":
    .github/workflows/deploy-to-ecs.yml:22:14
    ./check.cue:6:3
    ./check.cue:7:16
```

What it rejected: two declarations of one field with different concrete values. This is the rule that separates CUE from Jsonnet, Pkl and Helm-style overlays, where a later layer silently wins (see [contrast](contrast.md)).

### Defaults are the one disciplined exception

`*v` inside a disjunction marks a default: the value used if nothing more specific arrives. Two conflicting defaults cancel instead of one winning, which keeps the result order-independent. **(real, spec "Default values")**

```cue
*"tcp" | "udp"                    // "tcp"
float | *1                        // 1
(*"tcp"|"udp") & "udp"            // "udp"  data beats the default
(*"tcp"|"udp") & (*"udp"|"tcp")   // "tcp" | "udp"  defaults cancelled: no default
```

What it did: kept each value as a pair (all allowed values, default) and unified both halves. The surprise for newcomers: a cancelled default leaves the field non-concrete, which surfaces later as "incomplete" rather than as a conflict.

### Definitions close a schema, so typos are errors

Structs are open by default. A **definition** (a field named `#Name`) is not exported and is **closed** recursively when referenced: no field it does not declare may be added. Since v0.18 the postfix **spread** `x...` extends a definition without inheriting its closedness. **(real, master spec "Closed structs" and "Spread Operator", checked by `go test ./doc/ref`)**

```cue
#E: {
	e: {}
	...                       // #E's own level stays open
}
E1: #E & {
	e: feild1: string
} // => error: e.feild1: field not allowed

#Animal: genus!: string
#Dog: { #Animal..., genus: "canis", says: "bark" }   // extend, v0.18
```

What it rejected: a misspelled field two levels down. Closedness is the part of the language that has changed most often (most recently in v0.18.0); see [type-system](type-system.md#closedness-is-still-moving).

### Templates and comprehensions instead of functions

A **pattern constraint** `[pattern]: v` unifies `v` into every field whose label matches, so one template configures many entries, and a second pattern can tighten a subset. Comprehensions (`for`, `if`, `let`) generate fields and list elements. **(real, tour "Templates", alias rewritten to the v0.18 postfix form `~(Name, _)`)**

```cue
job: [string]~(Name, _): {
	name:     Name
	command:  string | *"exec \(Name)"
	replicas: uint | *1
}
job: [#DB]: replicas: >=3                 // stricter rule for database jobs
#DB: "postgres" | "mysql" | =~"db$"

job: postgres: replicas: 5
job: nginx: replicas: 2                   // nginx: command "exec nginx", ok

b: [for x in [1, 2, 3, 4] if x > 1 { x+1 }]   // [3, 4, 5]  (real, spec "Comprehensions")
```

What the evaluator did: applied the template to every `job` entry and the `#DB` rule to the entries whose names match it. No user function was needed; CUE had none until 2026.

### Incomplete is a legal state; export demands concrete

A value is **concrete** when it is data (no remaining `int` or `>=1`). A configuration with holes is still a valid value that `cue eval` prints; `cue export` refuses it. **(real, "Working with incomplete CUE")**

```cue
connectionString: "\(system)://\(user):\(password)@\(host):\(port)/\(database)"
system:   "postgres"
password: string
```

```text
$ cue export database.cue
password: incomplete value string:
    ./database.cue:10:11
connectionString: invalid interpolation: non-concrete value string (type string):
    ./database.cue:3:19
    ./database.cue:10:11
```

What it rejected: exporting a partial value. The line between "type error" and "missing data" is drawn by the command (`eval`, `vet`, `export`), not by the language.

### One tool validates every format against every schema format

`cue vet`, `cue import` and `cue def` read and write JSON, YAML, TOML, JSON Schema, OpenAPI, Protobuf and Go types, so a CUE policy can sit beside schemas written in other languages. **(real, "How CUE enables data validation")**

```text
$ cue vet -c policy.cue schema.proto schema.json data.yml -d '#ExampleType'
aBool: conflicting values "this is not a boolean value" and bool (mismatched types string and bool):
    ./data.yml:4:8
    ./schema.proto:5:3
anInt: incompatible integer bounds >99.0 and <100:
    ./schema.json:14:22
    ./policy.cue:9:10
```

What it found: a JSON Schema bound and a CUE policy bound that can never both hold, before any data reached that field. Details: [metaprogramming](metaprogramming.md#6-code-generation-to-and-from-other-schema-languages).

### Evaluation is hermetic; effects are a separate dataflow layer

Evaluation does no I/O. Effects live only in `*_tool.cue` files: tasks declared as data under `command:`, which `cue cmd` starts as soon as their inputs are concrete, filling outputs back into the configuration. **(real, `cue help commands`, abridged)**

```cue
package foo

import (
	"tool/cli"
	"tool/exec"
)

command: prompter: {
	ask: cli.Ask & {prompt: "What is your name?", response: string}
	echo: exec.Run & {                         // starts after ask: it reads ask.response
		cmd:    ["echo", "Hello", ask.response + "!"]
		stdout: string
	}
	print: cli.Print & {text: echo.stdout}     // starts after echo
}
```

What the runtime did: ordered the tasks by data dependency, with no sequencing syntax, and ran independent ones concurrently. There are no effect types; see [effects](effects.md).

### Since v0.18: functions, experimental and non-recursive

Behind `@experiment(functions)`, v0.18 adds function literals, function types and calls by position or label. Recursion is rejected as a structural cycle, so CUE stays non-Turing-complete. **(real, functions proposal and `cue/testdata/functions/native.txtar`)**

```cue
@experiment(functions)

Sum: func(a: int, b: int) -> int: a + b
p: Sum(1, 2)                 // 3, by position
l: Sum(a: 1, b: 2)           // 3, or by name
f: Sum(1, ...)               // partial application: a function of b

fib: func(n: int) -> int: fib(n-1) + fib(n-2)
out: fib(5)                  // error: structural cycle
```

What it rejected: a recursive call. Status: preview experiment, spec change only proposed ([type-system](type-system.md#the-functions-experiment-v018)).

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| Schema, policy, defaults and data in one language | Types are values; `&` combines them all | Checking is evaluation: no static phase sees a schema before data flows ([type-system](type-system.md#10-what-is-checked-when)) |
| Order-independent configuration across files and teams | Unification is commutative, associative, idempotent | No overriding; patterns users know from Helm, Jsonnet or object spreads are illegal |
| Errors that name every contributing position | A conflict is between conjuncts, each with its source position | Errors appear only when values meet |
| Typo-proof schemas | Definitions close recursively | Closedness rules changed across versions; `cue fix` migrations |
| Refinements, enums, literal types without extra syntax | Bounds, regexes and validators are values | Only checked on concrete data, never proved for all inputs |
| A bridge between JSON Schema, OpenAPI, Protobuf, Go | One lattice that those formats map into | Lossy corners per format |
| Backwards-compatibility checks | Subsumption (`a ⊑ b`, "a is an instance of b") is the order itself, exposed as `Value.Subsume` in Go | May report false negatives; regexes compared textually ([verification](verification.md#limits-of-the-implementation)) |
| Termination by design | No recursion; structural cycles are rejected | No general computation; cost can still be exponential |

## Where it falls short

- Evaluation can be exponential: late-bound references and nested disjunctions multiply work ([runtime](runtime.md#3-why-evaluation-can-be-exponential)).
- Closedness semantics keep moving; the same file meant different things under v0.17 and v0.18 ([type-system](type-system.md#closedness-is-still-moving)).
- `*expr | fallback` swallows every error in `expr`, typos included; `try` and predicates are still experiments ([type-system](type-system.md#12-soundness-and-known-holes)).
- Optional-field conflicts and cancelled defaults fail silently or late ([type-system](type-system.md#12-soundness-and-known-holes)).
- One evaluator in Go; other hosts go through cgo or Wasm ([runtime](runtime.md#7-targets-and-interop)).
- Learning curve: Dagger dropped its CUE SDK in 2023, its founder citing "having to learn CUE" first ([assessment](assessment.md#experience-reports)).
- Subsumption is best-effort, so policy-containment answers are often "unknown" ([verification](verification.md#6-limits)).
- No general functions or recursion; the 2026 functions are an experiment ([type-system](type-system.md#8-no-functions-until-2026-what-replaces-them)).

## Try reading this

A team's services package: a schema with a cross-field rule, a template keyed by name, data, a derived list of Kubernetes manifests, a uniqueness check, and a deploy command in a tool file. **(sketch, language version v0.18.0; every form is documented syntax, not run)**

```cue
// services.cue
package services

import (
	"list"
	"strings"
)

// #Service is the contract every service entry must satisfy.
#Service: {
	name!:    =~"^[a-z][a-z0-9-]{1,30}$"
	image!:   string & strings.Contains("@sha256:")  // pinned digests only
	port:     int & >0 & <=65535 | *8080
	replicas: int & >=1 | *1
	env:      *"dev" | "prod"
	labels: [string]: string
	if env == "prod" {
		replicas: >=2                                 // a rule that applies conditionally
	}
}

// Every entry is a #Service named after its key.
services: [string]~(Name, _): #Service & {name: Name}

services: api: {
	image:    "ghcr.io/acme/api@sha256:4f1c0b"
	env:      "prod"
	replicas: 3
	labels: team: "payments"
}
services: worker: image: "ghcr.io/acme/worker@sha256:9b2e77"

// Derived data: one Deployment per service.
manifests: [for n, s in services {
	apiVersion: "apps/v1"
	kind:       "Deployment"
	metadata: {name: n, labels: s.labels & {app: n}}
	spec: {
		replicas: s.replicas
		template: spec: containers: [{name: n, image: s.image, ports: [{containerPort: s.port}]}]
	}
}]

// A whole-package check: no two services on the same port.
_ports: list.UniqueItems() & [for s in services {s.port}]
```

```cue
// deploy_tool.cue: only `cue cmd deploy` loads this file
package services

import (
	"encoding/yaml"
	"tool/exec"
)

command: deploy: exec.Run & {
	cmd:   ["kubectl", "apply", "-f", "-"]
	stdin: yaml.MarshalStream(manifests)
}
```

`cue vet -c ./...` is the test, `cue export -e manifests --out yaml` emits the manifests, `cue cmd deploy` applies them. As written, `_ports` fails: both services default to port `8080`, so `list.UniqueItems` reports the duplicate (its message, from the stdlib tests, has the form `invalid value [...] (does not satisfy list.UniqueItems): equal value (8080) at position 0 and 1`). Setting `services: worker: port: 9090` fixes it; nothing else needs to move.

## Where to go next

| Page | Answers |
| --- | --- |
| [syntax](syntax.md) | Every construct of the surface syntax, checked against the spec and parser for v0.18 |
| [assessment](assessment.md) | Status, 2026 release history, what to take and leave, experience reports, sources |
| [type-system](type-system.md) | The lattice, numbers, structs, bounds, disjunctions and defaults, closedness, cycles, the functions experiment, soundness holes |
| [metaprogramming](metaprogramming.md) | Comprehensions, templates, embedding, attributes, the Go API as reflection, code generation to and from other schema languages |
| [effects](effects.md) | Pure evaluation, errors as bottom, `try`, the `_tool.cue` task layer, `http.Serve`, foreign-function proposals |
| [runtime](runtime.md) | The Go evaluator, late binding, structure sharing, the `evalv3` rewrite, numbers, interop |
| [memory](memory.md) | Why CUE has no user memory model; the evaluator's memory and its blow-ups |
| [verification](verification.md) | Checking by evaluation, subsumption for compatibility and policy containment, and their limits |
| [tooling](tooling.md) | The `cue` commands, modules on OCI registries, language versions and `cue fix`, the language server |
| [contrast](contrast.md) | The same typed configuration in Dhall, Jsonnet, Pkl and KCL |
