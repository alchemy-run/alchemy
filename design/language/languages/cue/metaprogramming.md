# CUE: metaprogramming

CUE has no macros, no quotation and no compile-time/run-time split, because it has only one stage: evaluation. What other languages do with type-level computation, CUE does with ordinary values: a "type" is a value, so computing a schema is just evaluating an expression, and comprehensions over a schema's fields are the closest thing to mapped types. Templates (pattern constraints), embedding and the v0.18 spread operator derive structural types by unification. Attributes (`@go(...)`, `@protobuf(...)`, `@tag(...)`, `@embed(...)`) carry metadata that tools consume but evaluation ignores. Code generation runs in both directions between CUE and Go, JSON Schema, OpenAPI and Protobuf. Reflection in the usual sense lives in the Go API, which can walk fields, constraints, expressions and source syntax, and since 2026 a small in-language `reflect` package on master. The page ends with a scorecard against our six goals.

Back to [overview](overview.md).

Snippets are **(real)** when copied from a cited source and **(sketch)** when written for this page.

## 1. Comprehensions

`for`, `if` and `let` clauses, nested left to right, generate list elements or struct fields. Generated fields are **embeddings**, so they unify into the enclosing struct like any other declaration. **(real, spec "Comprehensions")**

```cue
a: [1, 2, 3, 4]
b: [for x in a if x > 1 { x+1 }]  // [3, 4, 5]

c: {
    for x in a
    if x < 4
    let y = 1 {
        "\(x)": x + y
    }
}
d: { "1": 2, "2": 3, "3": 4 }
```

### Queries and projections

A field comprehension over a struct is a query; the body is a projection. **(real, tour "Queries and projections", with output)**

```cue
_data: {
	foo: {a: 1, b: "a foo", c: true}
	bar: {a: 100, b: "some bar", c: false}
	baz: {a: 1000, b: "this is baz", c: false}
}
result: {
	for k, v in _data
	if v.a < 10 || v.c || v.b =~ "bar" {
		(k): {
			b: v.b
			a: 1 + v.a*2
		}
	}
}
```

```text
result: {
    foo: { b: "a foo", a: 3 }
    bar: { b: "some bar", a: 201 }
}
```

### What a comprehension can see

"For lists, `for` iterates over all elements in the list after closing it. For structs, `for` iterates over all non-optional regular fields" (spec). Optional (`?`) and required (`!`) field constraints, pattern constraints, hidden fields and definitions are invisible to `for`. A mapped type that must preserve or flip optionality therefore cannot be written as a comprehension over a schema whose fields are already constraints (until the new `reflect` package, [§5](#5-reflection)).

### Evaluation order

Since v0.17 "a comprehension now runs after the sibling conjuncts whose values it reads, rather than in declaration order", and the algorithm "waits to run a comprehension's body until the fields it reads have a concrete value". A comprehension that generates the very fields it reads is a cycle; v0.18.0-rc.4 made that "reported as an error" instead of a hang.

## 2. Templates by unification

### Pattern constraints as "for every field"

`[pattern]: template` is the declarative counterpart of a field comprehension: it never creates fields, only constrains the ones that exist. An alias on the pattern gives the template the label. **(real, tour "Templates")**

```cue
job: [Name=_]: {
	name:     Name
	command:  string | *"exec \(Name)"
	replicas: uint | *1
}
job: [#DB]: replicas: >=3
#DB: "postgres" | "mysql" | =~"db$"
```

Since v0.18 the alias syntax is postfix: `[string]~(K,_): {name: K}` (was `[K=string]: {name: K}`), and `self` names the enclosing struct. **(real, v0.18.0 release notes)**

```cue
x~(X):          {a: 1, b: X.a} // was x: X={a: 1, b: X.a}
[string]~(K,_): {name: K}      // was [K=string]: {name: K}
y: {
	let Y = self
	c: 2
	d: Y.c // was y: Y={c: 2, d: Y.c}
}
```

### Embedding and spread: deriving schemas

Embedding a value is unification with the struct around it (since v0.18); the postfix spread `x...` embeds while dropping `x`'s closedness, which is how one definition extends another. **(real, master spec "Embedding")**

```cue
Meta: {
    kind: string
    name: string
}
Guzzler: {
    Meta...
    volume: number
} // => { kind: string, name: string, volume: number }
```

### Dynamic labels and interpolation

Labels can be computed with `(expr)` or interpolated strings; computed fields are not in scope by name and must be reached by selector or index. **(real, tour "Dynamic fields")**

```cue
a:       "foo"
b:       "bar"
(a + b): "foobar"          // foobar: "foobar"
```

## 3. Type-level computation is value-level computation

There is no separate language of types, so "computing a type" is evaluating an expression whose result happens not to be concrete. A list of four `uint8`s is a builtin call; a union of three private ranges is a disjunction of references. **(real, tour "Lists", with output)**

```cue
import "list"
IP: list.Repeat([uint8], 4)
rfc1918: {
	[_]: IP
	"10.0.0.0/8":     [10, ...]
	"192.168.0.0/16": [192, 168, ...]
	"172.16.0.0/12":  [172, >=16 & <=32, ...]
}
PrivateIP: rfc1918."10.0.0.0/8" | rfc1918."192.168.0.0/16" | rfc1918."172.16.0.0/12"
invalid: PrivateIP & [203, 0, 113, 42]
```

```text
IP: [uint8, uint8, uint8, uint8]
PrivateIP: [10, uint8, uint8, uint8] | [192, 168, uint8, uint8] | [172, uint & >=16 & <=32, uint8, uint8]
invalid: _|_ // invalid: 3 errors in empty disjunction: (and 3 more errors)
```

The output shows CUE normalising the derived types it prints (`>=16 & <=32` unified with `uint8` displays as `uint & >=16 & <=32`).

## 4. Attributes: metadata for tools

`@name(tokens)` attaches uninterpreted metadata to fields, structs, files and packages. "Attributes do not influence the evaluation of CUE"; they "accumulate during unification" and their meaning is "up to the consumer of the attribute". **(real, spec "Attributes")**

```cue
@experiment(try)
@protobuf(proto3)

myStruct1: {
    @jsonschema(id="https://example.org/mystruct1.json")
    field: string @go(Field)
    attr:  int    @xml(,attr) @go(Attr)
}
myStruct2: {
    field: string @go(Field)
    attr:  int    @xml(a1,attr) @go(Attr)
}
Combined: myStruct1 & myStruct2
// attr:  int    @xml(,attr) @xml(a1,attr) @go(Attr)
```

Some attributes are read by the `cue` tool itself and do affect what is evaluated, without being part of the lattice:

| Attribute | Read by | Effect |
| --- | --- | --- |
| `@experiment(x)` | parser/evaluator | Turns on a language experiment for this file |
| `@version(v0.17.0)` (v0.18) | loader | Language version for a file outside a module |
| `@if(tag)` | loader | Build constraint: include the file only if the tag is set |
| `@tag(name, type=int)` | `cue` CLI (`-t name=v`) | Injects a value into a field |
| `@extern(embed)` + `@embed(file=…, glob=…, type=…)` | loader | Embeds non-CUE files as values at evaluation time |
| `@go(Name, type=…, optional=nillable)` | `cue exp gengotypes` | Go names and types |
| `@protobuf(1,string,name=string_value)` | Protobuf encoder/decoder | Field numbers and names |
| `@jsonschema(...)`, `@deprecated()` | JSON Schema import/export | Round-trip metadata |

**(real, "Embedding files in a CUE evaluation")**

```cue
@extern(embed)
package p
oneFile:   _ @embed(file=README.md,type=text)
manyFiles: _ @embed(glob=*.json)
```

**(real, "Injecting a value using a tag attribute", with output)**

```cue
A: string @tag(a)
B: *"bar" | string @tag(b)
C: string @tag(name)
```

```text
$ cue export -t a=foo -t name=$USER
{ "A": "foo", "B": "bar", "C": "robin" }
```

Proposals from 2026 extend this channel to the Go host: `@extern(inject)` and `@inject` fields filled by a Go `Injector` with an authorization callback (proposal 4294), carrying Go functions wrapped by `cue.NewPureFunc1..10` (proposal 4293). Both are proposals; we did not find them in a release.

## 5. Reflection

### Runtime type reflection is the default state

CUE values carry their constraints until they are made concrete: `cue eval` prints `port: int & >0 & <=65535`, and the Go API returns the same value. There is no erasure to undo.

### The Go API reflects values, constraints, expressions and syntax

`cue.Value` exposes kinds (`Kind`, `IncompleteKind` "a mask of all kinds that this value may be"), field iteration with options for optional, hidden, definitions and patterns, attributes, doc comments, the source node, and the expression tree. **(real, `cue/types.go` doc comment of `Value.Expr`)**

```go
// Expr reports the operation of the underlying expression and the values it
// operates on.
// ...
// For interpolations it returns a sequence of values to be concatenated, some
// of which will be literal strings and some unevaluated expressions.
//
// A builtin call expression returns the value of the builtin followed by the
// args of the call.
func (v Value) Expr() (Op, []Value) {
```

`Value.Syntax(opts...)` converts "the possibly partially evaluated value into syntax", so a program can print or rewrite a schema after evaluation; `cue def`, `cue trim` and every encoder are built on this. A complete small walk over a schema: **(real, "How CUE works with Go", abridged)**

```go
ctx := cuecontext.New()
schema := ctx.CompileString(cueSource).LookupPath(cue.ParsePath("#Schema"))
yamlFile, _ := yaml.Extract("data.yml", nil)
unified := schema.Unify(ctx.BuildFile(yamlFile))
if err := unified.Validate(); err != nil { /* ... */ }
```

### In-language reflection (master, 2026)

A new `reflect` standard package (copyright 2026, present on master, release not verified) makes the constraint of an absent field observable: `reflect.Field(s, name)` "is defined as the value of name in the unification `s & {(name): _}`", and `reflect.Allows(s, label)` asks whether a label could ever appear. **(real, `pkg/reflect/testdata/field.txtar`, with output)**

```cue
import "reflect"
s: {
	present:  42
	opt?:     123
	req!:     string
	[=~"^x"]: int
}
t2: reflect.Field(s, "opt")    // its constraint
t6: reflect.Field(s, "xz")     // pattern constraint unified in
#D: {a: 1}
t9: reflect.Field(#D, "typo")
```

```text
t9: error in call to reflect.Field: field not allowed:
    ./in.cue:37:5
```

This is the first in-language way to read optional and required field constraints, which comprehensions cannot see ([§1](#what-a-comprehension-can-see)).

### Code reflection

There is no in-language quotation: a CUE program cannot obtain its own expressions as data. Function values (2026) are opaque. Code reflection exists only through the Go API (`Expr`, `Source`, `Syntax`) and the `cue/ast` package.

## 6. Code generation to and from other schema languages

CUE's stated ambition is to be an **interlingua**, "a bidirectional bridge between all the formats that CUE speaks". Conversions are lossy only toward weaker formats.

### Go types to CUE

`cue get go` extracts definitions from Go packages; this is how Kubernetes schemas are usually obtained. **(real, "How CUE works with Go")**

```text
$ go get k8s.io/api/apps/v1@v0.29.3
$ cue get go k8s.io/api/apps/v1
```

```cue
package config
import (
	core "k8s.io/api/core/v1"
	apps "k8s.io/api/apps/v1"
)
service: [string]:    core.#Service
deployment: [string]: apps.#Deployment
```

### CUE to Go types (experimental)

`cue exp gengotypes` (v0.12, experimental) promises an over-approximation: "The generated Go types are guaranteed to accept any value accepted by the CUE definitions, but may be more general. For example, `string | int` will translate into the Go type `any`." **(real, gengotypes how-to)**

```cue
#dog: {
	name!: string
	age?:  float & <30
}
```

```go
// Code generated by "cue exp gengotypes"; DO NOT EDIT.
type Dog struct {
	// A dog has at least one name.
	Name string `json:"name"`
	Age float64 `json:"age,omitempty"`
}
```

### JSON Schema in both directions

`cue import` reads JSON Schema (recognised by signature fields) and `cue def --out jsonschema` writes it; `cue vet` can use a `.json` schema directly. **(real, "How CUE works with JSON Schema")**

```cue
#Person: {
	@jsonschema(schema="https://json-schema.org/draft/2020-12/schema")
	// What is this person called?
	name!: strings.MinRunes(1)
	// Where does this person live?
	address?: strings.MinRunes(1) & strings.MaxRunes(200)
	children?: [...string]
	"home phone"?: string @deprecated()
	...
}
```

```text
$ cue vet -c schema.json good.json bad.json
name: conflicting values ["Charlie","Cartwright"] and strings.MinRunes(1) (mismatched types list and string):
    ./bad.json:2:13
    ./schema.json:13:14
```

Closedness maps to `additionalProperties`: a closed definition exports `"additionalProperties": false`, `...` exports `true`. v0.18 adds draft-07 and OpenAPI 3.0 dialect output, exact numeric bounds, and `unevaluatedProperties` on import.

### OpenAPI

`cue def --out openapi+yaml` writes `components.schemas`; `cue import` reads it back. **(real, "How CUE works with OpenAPI")**

```cue
#Pet: {
	name!: string
	kind!: #Kind
	age?: uint & <100
	...
}
#Kind: "cat" | "dog" | "goldfish"
```

```yaml
    Pet:
      type: object
      required: [name, kind]
      properties:
        age:
          type: integer
          minimum: 0
          maximum: 100
          exclusiveMaximum: true
```

Round-tripping back gives `age?: int & >=0 & <100`: the `uint` name is lost, the meaning kept. Whole OpenAPI documents (paths, servers, security) arrived behind the `openapiv2` experiment in v0.18.

### Protobuf

`cue import x.proto` turns messages into definitions and promotes CUE constraints written in Protobuf options into real constraints. **(real, "How CUE works with Protocol Buffers")**

```proto
message MyType {
    string string_value = 1; // Some string value
    repeated string method = 2 [(cue.val) = '[...=~"^[A-Z]"]'];
}
```

```cue
#MyType: {
	stringValue?: string @protobuf(1,string,name=string_value) // Some string value
	method?: [...string] @protobuf(2,string)
	method?: [...=~"^[A-Z]"]
}
```

The constraint and the type of `method` stay as two declarations, because unification combines them anyway.

## 7. Automated rewriting: `cue trim`, `cue fix`, `cue def`

Because every value has a place in the lattice, a tool can delete a field that a constraint already implies without changing the result. **(real, `cue help trim`)**

```cue
light: [string]: {
	room:          string
	brightnessOff: *0.0 | >=0 & <=100.0
	brightnessOn:  *100.0 | >=0 & <=100.0
}
light: ceiling50: {
	room:          "MasterBedroom"
	brightnessOff: 0.0    // this line
	brightnessOn:  100.0  // and this line will be removed
}
```

"It is guaranteed that the resulting files give the same output as before the removal", though the same help text says "Removal is on a best effort basis" and "There is currently no verification step: manual verification is required." `cue fix` performs language-version migrations (`--exp=explicitopen,aliasv2`, openlists rewrites); `cue def` prints a consolidated, normalised single file.

## 8. DSL support

CUE has no syntax extension. DSLs are expressed as schemas over data, and the tooling layer is itself a DSL written as CUE values (`command: hello: print: exec.Run & {cmd: ...}`, [effects](effects.md)). The 2026 functions experiment adds call syntax but no operators or notations. String DSLs (regexes, Go `text/template` via `text/template.Execute`) are opaque strings to the evaluator.

## 9. Scorecard against the six goals

| Goal | CUE | Why |
| --- | --- | --- |
| Dependent types | **None to Minimal** | Constraints may reference sibling fields (`max?: int & >min`); no Π-types or indexed families; dependent function parameters reserved for later |
| Mapped types | **Partial** | Comprehensions over regular fields (`for k, v in #S {(k)?: v}`) and pattern constraints over all fields; optional/required fields invisible to `for`; no key remapping over constraints until the master `reflect` package |
| Runtime type reflection | **Strong** | Types are values and never erased; Go API iterates fields, kinds, patterns, attributes; `reflect.Field` on master |
| Runtime code reflection | **Partial (host only)** | `Value.Expr`, `Source`, `Syntax` and `cue/ast` in Go; nothing inside CUE; function values opaque |
| Literal types | **Strong** | Every concrete value is its own type; disjunctions of literals are enums |
| Derived structural types | **Strong (narrow, extend), Partial (omit, map)** | `&` narrows, spread extends, defaults and templates fill; omission and key mapping need comprehensions that skip non-regular fields |

## What to take (options)

| Option | Gain | Cost |
| --- | --- | --- |
| Types as ordinary values so type-level programs are value-level programs | One evaluator, no second language for types | Every "type computation" runs at evaluation time; no static guarantee that it terminates cheaply |
| Attributes that accumulate under unification and are never interpreted by the core | A uniform home for codec, IAM, FFI and binding metadata | Meaning is per tool; typos in attributes are silent |
| Over-approximating code generation ("accepts any value accepted by the CUE definitions, but may be more general") | A sound bridge to weaker host type systems, documented as such | The checks that do not fit the host must run elsewhere |
| Bidirectional schema import/export as a first-class tool | Adoption path from JSON Schema/OpenAPI/Protobuf/Go | Every format has its own lossy corners |
| Boilerplate removal (`trim`) derived from the order | Mechanical refactoring that preserves output | "Best effort", "no verification step" in CUE's implementation |
| An in-language `Field(s, name)` defined as `(s & {(name): _}).name` | Reflection defined by the core operation, not as a separate API | Needs care to distinguish "absent" from "top" |

## What to leave (options)

| CUE choice | Why not |
| --- | --- |
| No in-language quotation or code values | Alchemy wants closures serialised and code reflected at run time |
| Comprehensions blind to optional and required fields | Makes `Partial`/`Required`/`Pick` awkward; a language with mapped types needs field modifiers as data |
| Reflection only through the Go host API | Ties tooling to one implementation language |

## Questions raised

1. If the new language's types are values, does it still need a separate mapped-type syntax, or are comprehensions over a reflected record type enough?
2. Should field modifiers (optional, required, closed) be reflectable data, as CUE's master `reflect` package starts to make them?
3. Could Alchemy's IAM and binding metadata ride on CUE-style attributes that unify, or should they be typed effects?

## Sources

All read 2026-12-20.

- Spec, master: "Comprehensions", "Attributes", "Embedding", "Spread Operator", "Aliases", "`self`": https://github.com/cue-lang/cue/blob/master/doc/ref/spec.md
- Tour: "Field comprehensions", "List comprehensions", "Queries and projections", "Templates", "Dynamic fields", "Lists": https://cuelang.org/docs/tour/
- Concept guides: how CUE works with Go, JSON Schema, OpenAPI, Protocol Buffers; how CUE enables boilerplate removal: https://cuelang.org/docs/concept/
- How-tos: embedding files https://cuelang.org/docs/howto/embed-files-in-cue-evaluation/, injecting tags https://cuelang.org/docs/howto/inject-value-into-evaluation-using-tag-attribute/, generating Go types https://cuelang.org/docs/howto/generate-go-types-from-cue-definitions/
- Command help: `cue help trim`, `cue help def`, `cue help exp gengotypes`: https://cuelang.org/docs/reference/command/
- Release notes v0.17.0 and v0.18.0 (comprehension ordering, aliasv2, openapiv2, JSON Schema encoder): https://github.com/cue-lang/cue/releases
- Go API source `cue/types.go` (doc comments of `Expr`, `Syntax`, `Fields`, `IncompleteKind`, `Subsume`): https://github.com/cue-lang/cue/blob/master/cue/types.go
- `pkg/reflect` source and tests (master): https://github.com/cue-lang/cue/tree/master/pkg/reflect
- Proposals 4293 (user functions and validators) and 4294 (value injection), first sections: https://github.com/cue-lang/proposal/tree/main/designs
