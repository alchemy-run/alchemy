# CUE: type system

CUE has no separate type system: every value, from `_` (anything) through `int`, `>=0`, `"tcp" | "udp"` and `{port: int}` down to `8080` and `_|_` (error), sits in one lattice ordered by "is an instance of", and the single operation `&` computes the most general value that is an instance of both sides. Literal types, refinements, enums, sum types, record types, optional and required fields, defaults and plain data are all points in that order. The price is that "checking" is evaluation: there is no static phase that sees a schema without the values flowing into it, and the parts that do not fit the lattice cleanly (closedness, defaults, cycles, and since 2026 functions) carry most of the language's complexity and most of its changes. This page walks the lattice from atoms to structs, then shows unification replacing inheritance, the cycle rules, the 2026 functions experiment, what is checked when, and finally our goals expressed in CUE.

Back to [overview](overview.md).

Snippets are **(real)** when copied from the master spec (whose examples are checked by `go test ./doc/ref`), the docs (whose examples are executed against v0.17.0), release notes, proposals or test files; **(sketch)** otherwise.

## 1. One lattice for types, constraints and values

### Instances, top and bottom

`a ⊑ b` means `a` is an instance of `b` (`b` subsumes `a`). Top `_` subsumes everything; bottom `_|_` is an instance of everything and is the error value. An **atom** is a value whose only instances are itself and bottom; a value is **concrete** if it is an atom or a struct whose regular fields are all concrete. **(real, spec "Values")**

```
false ⊑ bool
true  ⊑ bool
5.0   ⊑ float
bool  ⊑ _
_|_   ⊑ _

_     ⋢ _|_
int   ⋢ bool
false ⋢ true
float ⋢ 5.0
5     ⋢ 6
```

The spec states the core claim directly: CUE "does not distinguish between types and values: only the relationship of values in the lattice is important."

### Unification is the meet

`a & b` is the greatest lower bound. It is commutative, associative and idempotent, "as a consequence, order of evaluation is irrelevant". **(real, spec "Structs" and "Bounds")**

```cue
{a: int} & {a: 1}                  // {a: 1}
{a: >=1 & <=7} & {a: >=5 & <=9}    // {a: >=5 & <=7}
{a: 1} & {b: 2}                    // {a: 1, b: 2}
{a: 1} & {a: 2}                    // _|_
>=0 & <=7 & >=3 & <=10             // >=3 & <=7
```

### Disjunction is the join, and unification distributes over it

`a | b` is the least upper bound, used for sum types, enums and mixed type/value unions alike. **(real, spec "Disjunction")**

```cue
({a:1} | {b:2}) & {c:3}   // {a:1, c:3} | {b:2, c:3}
(int | string) & "foo"    // "foo"
("a" | "b") & "c"         // _|_
```

"These various uses of `|` are not the result of operator overloading: they are all the same operation in CUE" (The Logic of CUE).

## 2. Values and data

### Basic types

`null`, `bool`, `int`, `float`, `string`, `bytes`, plus structs and lists. `number` is `int | float`. **(real, tour "Type hierarchy", rendered as text)**

```
_ ─┬─ null ──────────────┐
   ├─ bool ──────────────┤
   ├─ string ────────────┤
   ├─ bytes ─────────────┼─ _|_
   ├─ number ─ int, float┤
   ├─ struct {...} ──────┤
   └─ list [...] ────────┘
```

### Numbers: arbitrary precision, `int` and `float` disjoint

Literals are exact; `4` is never a `float` and `5.0` is never an `int`. Implementations must represent at least 256-bit integers and 256-bit mantissas and must error rather than lose integer precision. **(real, tour "Numbers")**

```cue
a: 4 & int      // int type
c: 4 & number   // int type
e: 4 & float    // Type mismatch
f: 5.0 & int    // Type mismatch
```

```text
$ cue eval -i file.cue
e: _|_ // e: conflicting values 4 and float (mismatched types int and float)
f: _|_ // f: conflicting values 5.0 and int (mismatched types float and int)
```

Until v0.18 the implementation rounded integer `+ - *` to 34 decimal digits (the `apd` decimal context), contradicting the spec's "give an error if unable to represent an integer value precisely"; v0.18.0 made them exact and made `4 / 2` an `int` (`x: float & 10 / 5` now conflicts). Fixed-width "types" are just bounds. **(real, spec "Predeclared identifiers")**

```cue
uint8:  >=0 & <=255
int64:  >=-9_223_372_036_854_775_808 & <=9_223_372_036_854_775_807
rune:   >=0 & <=0x10FFFF
```

### Strings and bytes

`string` is valid UTF-8 (no surrogates), `bytes` any byte sequence; `len("Hellø")` is `6` (bytes, not characters); regex matching is RE2 (linear time, no backreferences). Comparison is byte-wise.

### Structs

A struct is an instance of another if it has at least its fields, each at least as specific. Width subtyping (more fields is more specific) is built in. **(real, spec "Structs")**

```
{a: 1} ⊑ {}
{a: 1, b: 1} ⊑ {a: 1}
{a: 1, b: 1.0} ⊑ {a: int, b: number}
{} ⋢ {a: 1}
```

### Lists

Lists are closed (fixed length) unless they end in `...`; an open list's tail can be typed. **(real, tour "Lists", with output)**

```cue
A: [1, 2, 3, ...int]
B: [1, 2, 3, 4] & A
unifyFailBC: B & [1, 2, 3]
unifyFailA:  A & [1, 2, 3, "4"]
```

```text
unifyFailBC: _|_ // unifyFailBC: incompatible list lengths (3 and 4) (and 2 more errors)
unifyFailA: [1, 2, 3, _|_, // unifyFailA.3: conflicting values "4" and int (mismatched types string and int)
]
```

The v0.18 `openlists` experiment makes list literals open like structs outside definitions, and adds closed literals `#[1, 2]` and `#{a: 1}` so that `export(A) & A` round-trips. **(real, openlists proposal)**

```cue
y: [3]
y: [_, 4] // error today: incompatible list lengths (1 and 2); [3, 4] under openlists
```

## 3. Constraints as values

### Bounds

`op v` for any comparison operator is the (usually infinite) disjunction of values `x` with `x op v`. **(real, tour "Bounds", with output)**

```cue
#floatOver5:  >5.0
#afterL:      >"L"
#notNull:     !=null
zero:   0    & >10
float5: 5.0  & #floatOver5
isNull: null & #notNull
```

```text
zero:   _|_ // zero: invalid value 0 (out of bound >10)
float5: _|_ // float5: invalid value 5.0 (out of bound >5.0)
isNull: _|_ // isNull: conflicting values null and !=null (mismatched types null and (bool|string|bytes|func|list|struct|number))
```

### Regular expressions

`=~"re"` and `!~"re"` are unary constraints like bounds. **(real, tour "Regular expressions")**

```cue
#lowercaseLength3: =~"^[[:lower:]]{3}$"
BAR: "BAR" & #lowercaseLength3   // _|_ // BAR: invalid value "BAR" (out of bound =~"^[[:lower:]]{3}$")
```

### Validators from the standard library

A builtin whose result is `bool` can be used as a constraint by omitting its first argument. **(real, "How CUE enables data validation", with output)**

```cue
import "strings"
data: {
	[_]: strings.HasPrefix("Super")
	[_]: !~"v"
}
```

```text
data.b: invalid value "supersede" (does not satisfy strings.HasPrefix("Super")):
    ./example.cue:7:7
    ./data.yml:3:6
```

The spec's builtin validators `matchN(n, [schemas])` and `matchIf(if, then, else)` give JSON Schema's `oneOf`/`anyOf`/`if-then-else` as validators over finalized values.

### Cross-field constraints

A constraint can mention sibling fields, which gives a limited form of value-dependent record typing. **(real, "How CUE enables configuration")**

```cue
users?: {
	max?: int & >min
	min?: int & <max
}
```

```text
users.min: invalid value 1024 (out of bound <1024):
    ./spec.cue:16:15
    ./aSpec.yaml:5:8
```

## 4. Unions, literals and defaults

### Literal types are just values

There is no literal-type feature: `"GET"` is a value that is also the most specific "type" containing it, and `"GET" | "POST"` is a union of two such. Compare TypeScript, which needs `as const`, `const` type parameters and `satisfies` to keep literals from widening ([typescript-effect](../typescript-effect/type-system.md#literal-types)); CUE never widens because there is nothing to widen to.

### Disjunctions as tagged and untagged unions

A disjunction of structs is a sum type; discrimination is by unification, not by a tag field. **(real, tour "Disjunctions of structs")**

```cue
#Floor: {
	level:   0 | 1
	hasExit: true
} | {
	level:   -3 | -2 | -1 | 2 | 3 | 4
	hasExit: false
}
floors: [...#Floor]
floors: [{level: -2}, {level: 0}]   // exports hasExit: false, then hasExit: true
```

When a disjunction fails entirely, the error lists every arm. **(real, "How CUE works with OpenAPI")**

```text
kind: 3 errors in empty disjunction:
kind: conflicting values "cat" and "tortoise":
    ./api.pet.yaml:11:7
    ./api.pet.yaml:26:11
    ./jonathan.yml:2:7
kind: conflicting values "dog" and "tortoise":
...
```

### Defaults are a second, parallel value

`*v` marks a default inside a disjunction. Semantically every value is a pair `⟨v, d⟩` of "all allowed values" and "the default", and unification combines both components. **(real, spec "Default values")**

```
U1: ⟨v1, d1⟩ & ⟨v2⟩     => ⟨v1&v2, d1&v2⟩
U2: ⟨v1, d1⟩ & ⟨v2, d2⟩ => ⟨v1&v2, d1&d2⟩
```

```cue
*"tcp" | "udp"                   // "tcp"
(*1|2|3) & (1|*2|3)              // 1|2|3 // default is _|_
(*"tcp"|"udp") & (*"udp"|"tcp")  // "tcp" | "udp" // default is _|_
```

Two conflicting defaults cancel rather than one winning, which is what keeps the result order-independent. The Logic of CUE: picking either "would result in a resolution of the constraints, but would also be highly undesirable, as the result would depend on the mood of the implementation. This also starts to smell like an NP-complete constraint solving problem." **(real)**

```cue
a: int | *1
b: int | *2
a: b
b: a        // no concrete values: the defaults cannot be used
```

### Error coalescing through `_|_ | v`

Because `_|_ | v` is `v`, a default over a possibly failing expression acts as a fallback. **(real, tour "Null coalescing", with output)**

```cue
#pets: ["Cat", "Mouse", "Dog"]
pet5: *#pets[5] | "Pet not found"
#nums: [7, "8", "9"]
num1: *(#nums[1] & int) | "Not an integer"
```

```text
pet5: "Pet not found"
num1: "Not an integer"
```

The same mechanism silently hides bugs (a misspelled `#pets` also falls back), which is the motivation for the `try` and predicate proposals in [§12](#12-soundness-and-known-holes).

## 5. Structs: fields, closedness, definitions

### Regular, optional and required fields

`f: v` defines a field; `f?: v` constrains it if present; `f!: v` requires it to be supplied by someone before export. Order: `{a: x} ⊑ {a!: x} ⊑ {a?: x}`. **(real, tour "Structs", with output)**

```cue
A: {
	foo!:  int    // required
	bar?:  string // optional
	baz:   float  // regular
	quux?: _|_    // cannot be specified
}
A: {bar: "42", baz: 42.0}
```

```text
$ cue export file.cue
A.foo: field is required but not present:
    ./file.cue:2:2
```

A conflict on an optional field is not an error; it forbids the field (from the logic "¬P from P → ⊥"). **(real, spec "Field constraints")**

```cue
{foo?: 1} & {foo?: 2}   // {foo?: _|_} // No error
{foo?: 1} & {foo: 2}    // _|_
```

### Pattern constraints are "for all fields matching"

`[pattern]: v` unifies `v` into every field whose label unifies with `pattern`; it declares no field. **(real, spec "Pattern and default constraints")**

```cue
nameMap: [string]: {
    firstName: string
    nickName:  *firstName | string
}
nameMap: hank: firstName: "Hank"   // nameMap: hank: {firstName: "Hank", nickName: "Hank"}
```

### Open and closed structs; definitions close recursively

Structs are open by default, so a misspelled field silently becomes a new field. `close(...)` closes one value; referencing a definition (`#Name`) closes it recursively; `...` reopens a level. **(real, master spec "Closed structs", checked)**

```cue
A: close({
    field1: string
    field2: string
})
A1: A & {
    feild1: string
} // => error: feild1: field not allowed

#E: {
    e: {}
    ...
}
E1: #E & {
    e: feild1: string
} // => error: e.feild1: field not allowed
```

`E1` shows the recursion: `#E` allows extra fields at its own level but `e` stays closed.

### Embedding and the spread operator (v0.18)

Since language version v0.18.0, embedding a closed value inside a struct closes that struct, exactly as `&` would; the postfix spread `x...` embeds without the closedness. This is how one schema is extended into another. **(real, master spec "Spread Operator")**

```cue
#Animal: genus!: string

#Dog: { #Animal..., genus: "canis", says: "bark" }
#Cat: { #Animal..., genus: "felis", says: "meow" }

// Use #AnyAnimal in schema to allow any value that derives from #Animal.
#AnyAnimal: { #Animal..., ... }
```

**(real, v0.18.0 release notes)**

```cue
#A: {a: int}
x: {
	#A     // x is now closed to #A's fields
	b: 1   // error: field not allowed
}
y: {
	#A...  // spread leaves y open
	b: 1
}
```

### Hidden fields and package scope

`_x` fields are not exported and are scoped to the package (`_x` in another package is a different field); `_#X` is a hidden definition. Quoted `"_x"` is a regular field. **(real, tour "Hidden fields")**

```cue
_foo:   2   // hidden, package-scoped
"_foo": 3   // regular field named _foo, exported
```

### Closedness is still moving

Closedness is the one concept CUE has redefined repeatedly. In 2026 alone: v0.18.0 made strict embedding the language default (old modules are rewritten by `cue fix --exp=explicitopen`), made closedness "follow what a reference denotes rather than where it is evaluated", made selecting through a regular field that holds a definition keep the definition's closedness, made "an ellipsis in an embedding" open only its own struct, and the openlists experiment proposes closing lists the way structs are closed. **(real, v0.18.0 release notes)**

```cue
#D: s: {a: 1}
d: #D
x: #D.s & {extra: 1} // error: field not allowed
y: d.s & {extra: 1}  // now also an error
```

The openlists proposal names two remaining "rough edges": `close()` is a builtin whose argument "does not carry the recursive closedness a definition gives its contents", and "closedness belongs to values, not names". The evaluator still carries internal operators `__closeAll` and `__reclose` that `cue fix` inserts when it cannot express a migration in surface syntax.

## 6. Unification replaces inheritance and override

### A concrete value is final

The design rule, from The Logic of CUE: "if one sees a concrete value for a field, it is guaranteed that this will be the final result … an instance may never violate the constraints of its parent." Overrides (GCL, Jsonnet, HCL, Kustomize) break this: "finding a declaration for a concrete field value does not guarantee a final answer, because another concrete value that occurs elsewhere can override it." A disagreement is reported with both positions. **(real, "How CUE enables configuration")**

```text
$ cue vet -c check.cue .github/workflows/deploy-to-ecs.yml -d 'Workflow'
jobs.deploy."runs-on": conflicting values "ubuntu-latest" and "ubuntu-20.04":
    .github/workflows/deploy-to-ecs.yml:22:14
    ./check.cue:6:3
    ./check.cue:7:16
```

Defaults are "CUE's equivalent of inheritance, specifically the kind that allows instances to override any value of its parent", and they appear syntactically as non-concrete values, so the "what you see is final" rule still holds.

### Order independence across fields, files and packages

The same field may be declared any number of times, anywhere in the package; all declarations unify. **(real, tour "Order irrelevance" and "Packages")**

```cue
a: {X: 1, O: int}
a: {X: int, O: 2}   // a: {X: 1, O: 2}
```

```cue
// file a.cue
package config
foo:  bar/2 - 1
bar!: int
// file b.cue
package config
bar: 200            // cue export: {"foo": 99, "bar": 200}
```

### Templates instead of base classes

A pattern constraint mixes a template into every member, and further constraints can target a subset by pattern; nothing needs to be ordered. **(real, tour "Templates")**

```cue
job: [Name=_]: {
	name:     Name
	command:  string | *"exec \(Name)"
	replicas: uint | *1
}
job: [#DB]: replicas: >=3
#DB: "postgres" | "mysql" | =~"db$"

job: postgres: replicas: 5
job: nginx: replicas: 2
```

For contrast, the same "base plus override" in an inheritance language (Jsonnet `+`, Pkl `amends`) is on [contrast](contrast.md).

## 7. References, scopes and cycles

### A reference is a copy, re-evaluated in place

"The value of a reference is a copy of the expression associated with the field that it is bound to, with any references within that expression bound to the respective copies." This is late binding: the referenced expression is re-evaluated in the context of the reference. **(real, spec "References")**

```cue
a: {
    place:    string
    greeting: "Hello, \(place)!"
}
b: a & { place: "world" }
c: a & { place: "you" }
d: b.greeting  // "Hello, world!"
e: c.greeting  // "Hello, you!"
```

This is what makes templates work, and it is also the root cause of exponential evaluation ([runtime](runtime.md#3-why-evaluation-can-be-exponential)).

### Reference cycles are solved by idempotence

`a: b, b: a` means "equal", and a cycle unified with a concrete value takes that value. **(real, tour "Cycles", with output)**

```cue
x: 200
x: y + 100
y: x - 100
a: b + 100
b: a - 100
```

```text
$ cue eval file.cue
x: 200
y: 100
a: b + 100
b: a - 100
```

The spec rule: in `a & e` with `a` an atom, "we can assume the result to be `a` and postpone validating `a == e` until after all references in `e` have been resolved." This is a small amount of backward inference without a solver; it does not solve equations in general.

### Structural cycles and recursive types

A node that references an ancestor is a **structural cycle** (an occurs check). It is an error unless some conjunct of the node is non-cyclic, which is how recursive types are written: the recursion must sit under a disjunction. **(real, master spec "Structural cycles", checked)**

```cue
a: b: a              // error: a.b: structural cycle

#List: {
    head: 1
    tail: #List      // error: #List.tail: structural cycle
}

#List: {
    head: _
    tail: null | #List   // fine: a list of arbitrary length
}
MyList: #List & { head: 1, tail: { head: 2 }}
```

Recursive types therefore exist only as constraints on finite data; there is no recursive *computation* over them (see [§8](#8-no-functions-until-2026-what-replaces-them)).

## 8. No functions (until 2026): what replaces them

### The "function pattern": a struct with inputs and an output

Users have long simulated functions with structs and unification. **(real, functions proposal 4484)**

```cue
sum: {
    a:   int
    b:   int
    out: a + b
}
result: (sum & {a: 1, b: 2}).out
```

The proposal lists the drawbacks: "there is no positional calling, the 'call' is verbose, the parameters and the result are not distinguished from ordinary fields, there is no arity checking, and error messages point at struct internals rather than at a call."

### Comprehensions and builtins

`for`/`if`/`let` comprehensions generate list elements and fields ([metaprogramming](metaprogramming.md#1-comprehensions)); the standard library (`list`, `strings`, `math`, `regexp`, `encoding/*`, `net`, `time`, `uuid`, `crypto/*`, …) is implemented in Go and is the only source of non-trivial computation.

### The `functions` experiment (v0.18)

Enabled per file with `@experiment(functions)`; status "preview since v0.18.0", spec change "proposed". Parameters come in five forms; a body after the final `:`; a literal without a body is a **function type**. **(real, functions proposal 4484)**

```cue
@experiment(functions)

Sum: func(a: int, b: int) -> int: a + b
p: Sum(1, 2)       // 3, by position
l: Sum(a: 1, b: 2) // 3, or by name

add: func(a: int, b: int = 10) -> int: a + b
x:   int | *5
d: add(1)    // 11
s: add(1, x) // 6: x's own default applies, not b's

f: add(1, ...)   // partial application: a function of b
```

Parameter defaults (`= d`) are deliberately *not* disjunction defaults: the first design reused `*`, and "when they differed both canceled, leaving a bare disjunction and an incomplete result instead of the caller's value". Errors are call-shaped. **(real, `cue/testdata/functions/native.txtar`)**

```cue
fn: func(a: int, b: int) -> int: a + b
tooMany:          fn(1, 2, 3)          // "too many positional arguments"
unknownLabeled:   fn(a: 1, b: 2, c: 3) // "unknown argument c"
duplicateArg:     fn(1, a: 2)          // "argument a provided by position and label"
```

### Recursion is a structural cycle

"Recursion, direct or mutual, does not terminate in finite structure and results in a structural cycle error … CUE remains non-Turing-complete." Calls may nest; re-entering the same call is the cycle. Fixed-point combinators are caught too, because fresh closures of the same literal capturing equal arguments count as the same function. **(real, `native.txtar`)**

```cue
fibonacci: {
    fib: func(n: int) -> int: fib(n-1) + fib(n-2)
    out: fib(5) @test(err, code=structural_cycle, contains="structural cycle")
}
selfApply: {
    w:     func(x: _): x(x)
    omega: w(w) @test(err, code=structural_cycle, contains="structural cycle")
}
```

### Variance: callers covariant, implementations contravariant

Unifying a function value with a function type "tightens" it: callers may only pass what every signature admits (covariant, like `&` on data). After the rc.3 "function contracts" revision the implementation is also checked contravariantly where it meets the signature, whether or not it is called. **(real, function contracts proposal)**

```cue
#f: func(x: int) -> int
#f: func(x: number) -> int: 2   // admitted: it accepts every int
a: #f(1)                        // 2
b: #f(1.5)                      // _|_: conflicting values 1.5 and int

f: func(x: number) -> string
f: func(x: int) -> string: "int"
// f: parameter x of function accepts int, but its signature requires number
```

The accompanying "theory addendum" argues that `&` cannot give TypeScript-style overloading: since `x & y ⊑ x`, "nothing added elsewhere with `&` can turn a concrete `2` into a `3`", so selecting the more specific body on overlapping domains is ruled out by the lattice. Two distinct function bodies no longer unify. Function values are opaque: "unifying it with any other value, including a different function value, results in `_|_`."

Referring to one parameter from another's constraint (`func(x: int, y: >x)`) is reserved as an error to keep "dependent parameter types" possible later.

## 9. Hermeticity and termination

Evaluation reads only the files named, imported packages, embedded files (`@embed`, opt-in per file with `@extern(embed)`) and values injected with `@tag` on the command line; the standard library has no I/O outside the tooling layer ([effects](effects.md)). "One of CUE's core concepts is that evaluations should be *repeatable*: given the same input, the same output should be produced" (injection how-to).

Termination is argued, not proved: without recursion and with finite data, comprehensions iterate over finite structs and lists, and structural cycles are cut by an occurs check. The functions proposal states the intent ("CUE remains non-Turing-complete"). We found no formal termination proof, and the evaluator has had hangs fixed in nearly every 2026 release ("two long-standing hangs on self-referencing configurations", v0.17.1; "a hang when comparing the length of an inline struct built by a comprehension", v0.18.1). Termination also says nothing about cost: [runtime](runtime.md#3-why-evaluation-can-be-exponential) shows exponential cases.

## 10. What is checked when

### Incomplete versus concrete

A value is **incomplete** if it is valid but some operation still needs a concrete operand. Incomplete CUE "can be evaluated … but it can't be exported". **(real, "Working with incomplete CUE")**

```cue
connectionString: "\(system)://\(user):\(password)@\(host):\(port)/\(database)"
system:   "postgres"
password: string
// …
```

```text
$ cue export database.cue
password: incomplete value string:
    ./database.cue:10:11
connectionString: invalid interpolation: non-concrete value string (type string):
    ./database.cue:3:19
    ./database.cue:10:11
```

### Which command checks what

| Command | Requires concreteness | Checks closedness and conflicts | Output |
| --- | --- | --- | --- |
| `cue eval` | No (`-c` to require) | Yes | CUE, possibly with `_|_` and residual expressions (`-i`) |
| `cue vet` | Yes by default (`-c=false` to relax) | Yes, also against data files with `-d` | Errors only |
| `cue export` | Yes | Yes | JSON/YAML/TOML/text; definitions, hidden and optional fields dropped |
| `cue def` | No | Yes | Consolidated CUE, or JSON Schema/OpenAPI with `--out` |

The cut-off between "type error" and "missing data" is therefore not in the language but in the command. A misspelled required field is an incomplete error that `cue eval` accepts.

### Errors name every contributing position

Because a conflict is between conjuncts, errors list all of them, typically the data position first and each constraint after. **(real, "How CUE enables data validation")**

```text
$ cue vet -c policy.cue schema.proto schema.json data.yml -d '#ExampleType'
aBool: conflicting values "this is not a boolean value" and bool (mismatched types string and bool):
    ./data.yml:4:8
    ./schema.proto:5:3
anInt: incompatible integer bounds >99.0 and <100:
    ./schema.json:14:22
    ./policy.cue:9:10
```

The last line shows two constraints from different files and formats (JSON Schema and CUE) colliding before any data reaches them.

## 11. Generics, type classes, dependent types and ownership

| Feature | CUE |
| --- | --- |
| Parametric polymorphism | None. A "generic" schema is an open value unified with something more specific (with `#List: {head: _, tail: null | #List}`, unifying `{head: int}` constrains only the first node; there is no `#List(int)`; our reading, not run). The functions proposal sketches `append: func(list: [..._T], elem: _T, _T: *_ | _)` as a possible future "approximation of generics" |
| Type classes / interfaces | None. Structural compatibility by unification; function types (2026) describe external code |
| Nominal types | None. Definitions are names for values; two definitions with the same content are interchangeable |
| Dependent types | Only value-dependent constraints between fields of one struct (`max?: int & >min`) and computed labels; no Π-types, no indexed families, no proofs |
| Refinement types | Everything is a refinement: `int & >=0 & <100`, `string & =~"^[a-z]+$"`, `strings.MaxRunes(62)`. Checked by evaluating on concrete data, never proved for all values |
| Ownership, linearity | None; values are immutable and freely shared ([memory](memory.md)) |

## 12. Soundness and known holes

"Soundness" for CUE means: if evaluation produces a concrete value without `_|_`, that value is an instance of every constraint that applied. The known gaps are semantic surprises and implementation defects rather than an escape hatch like `any`.

| Hole | What happens | Status |
| --- | --- | --- |
| Errors swallowed by disjunction defaults | `*expr | fallback` hides every error in `expr`, including typos | `try` experiment (v0.16 preview) adds `try { foo?[a?.b]? } else { … }`; `Predicates` (v0.19 preview on master) adds `exists`, `isValid`, `isConcrete` "replacing the historical `!= _|_` pattern" |
| Optional-field conflicts are silent | `{foo?: 1} & {foo?: 2}` is `{foo?: _|_}`, not an error; the spec comment admits it "may lead to confusing results, especially in definitions, when tightening an optional field leads to unintentionally discarding it" | By design |
| Default cancellation | Two different defaults on one field silently leave it non-concrete | By design; surfaces later as "incomplete" |
| Closedness semantics changed between versions | The same file meant different things under v0.17 and v0.18 | Per-module language version + `cue fix` |
| `&&`/`||` evaluated both sides | Errors in an irrelevant operand propagated, contrary to the spec's "the right operand is evaluated conditionally" | `shortcircuit` experiment (v0.17), stable at v0.19 |
| Inexact integer arithmetic | Integer `+ - *` rounded beyond 34 digits | Fixed in v0.18.0 |
| Evaluator bugs | `evalv2` "is affected by dozens of bugs which would have been very difficult to fix incrementally"; every 2026 release fixes hangs, panics, spurious structural cycles and closedness regressions | Ongoing; Unity corpus as regression net |
| Subsumption incomplete | Allowed to return false negatives; regex constraints compared syntactically | See [verification](verification.md#limits-of-the-implementation) |

## 13. Our goals in CUE

### Literal types

Free, and never widened. **(sketch)**

```cue
#Method: "GET" | "POST" | "PUT" | "DELETE"
#Route: {method: #Method, path: =~"^/"}
r: #Route & {method: "GET", path: "/users"}
bad: #Route & {method: "get", path: "/users"}   // 4 errors in empty disjunction
```

### Refinements

Bounds, regexes and validators compose by `&` and simplify where the evaluator knows how (`>=3 & <=10 & >=5` is `>=5 & <=10`; two regexes are kept side by side). **(sketch)**

```cue
import "strings"
#BucketName: string & =~"^[a-z0-9.-]+$" & strings.MinRunes(3) & strings.MaxRunes(63) & !~"\\.\\."
#Port:       int & >0 & <=65535
```

### A "Partial" of a schema

Often no operator is needed: an incomplete value *is* a partial object, and `cue vet -c=false` or `cue eval` accept it. Making every field optional explicitly needs a comprehension, which only sees regular fields: "For structs, `for` iterates over all non-optional regular fields" (spec), so fields already marked `!` or `?` are not visited. **(sketch; behaviour of `for` over a definition inferred from the spec, not run)**

```cue
#User: {
	name:  string
	email: =~"@"
	age:   int & >=0
}
#PartialUser: {
	for k, v in #User {
		(k)?: v
	}
}
patch: #PartialUser & {email: "a@b.c"}   // ok: name and age absent
```

### Deriving one schema from another

Narrowing is `&`; extending is spread plus new fields (v0.18); "omit" has no operator and must be rebuilt with a comprehension over regular fields. **(sketch)**

```cue
#Admin:    #User & {age: >=18}                 // narrowing
#Employee: {#User..., employeeId: string}      // extension (strict embedding needs ...)
#Public: {                                     // omit email
	for k, v in #User if k != "email" {
		(k): v
	}
}
```

### Validating data against a schema

The CLI does this for JSON, YAML, TOML and text without code. **(real, tour "Validation", with output)**

```cue
#Language: {
	Name: =~"^\\p{Lu}"
	Tag:  string
}
languages: [...#Language]
```

```text
$ cue vet -c file.cue data.yaml
languages.1.Name: invalid value "dutch" (out of bound =~"^\\p{Lu}"):
    ./file.cue:4:8
    ./data.yaml:4:11
```

### Generating JSON/YAML

`cue export` emits the concrete regular fields; definitions, hidden fields, optional fields and attributes vanish, and bytes become base64. **(real, "How CUE enables boilerplate removal", abridged)**

```cue
app: [Name=_]: #App & _defaults & {name: strings.ToTitle(Name)}
_defaults: {
	memory:   *512 | 1024 | 2048
	port:     *8080 | 80
	security: *"high" | "medium" | "low"
}
app: gamma: port: 80
```

```text
$ cue export --out yaml
app:
  gamma:
    name: Gamma
    memory: 512
    port: 80
    security: high
```

## Scorecard

| Feature | Rating | Why |
| --- | --- | --- |
| Literal types | **Strong** | Every concrete value is its own type; unions of literals are plain disjunctions; nothing widens |
| Refinements | **Strong (checked), None (proved)** | Bounds, regexes, validators and cross-field constraints compose by `&`; checked only on concrete values |
| Unions / sum types | **Strong, untagged** | `|` over anything; discrimination by unification; exponential when nested |
| Records | **Strong** | Width subtyping built in; optional/required/regular; patterns; open/closed |
| Derived structural types | **Partial** | Narrow and extend by unification and spread; map over fields only via comprehensions over regular fields |
| Parametric polymorphism | **None** | Open values instead of type parameters |
| Dependent types | **Minimal** | Constraints may reference sibling fields; no Π-types; dependent parameters reserved in the functions design |
| Functions | **Experimental (2026)** | Non-recursive, typed by constraints, variance-checked |
| Termination | **By design, unproved** | No recursion; structural-cycle occurs check; hangs still being fixed |
| Soundness | **Value-level, implementation-limited** | No escape hatch, but silent error swallowing by defaults and optional conflicts, and evaluator bugs |
| Ownership / linearity | **None** | Immutable values |

## What to take (options)

| Option | Gain | Cost |
| --- | --- | --- |
| Make literal, refinement and record types points of one lattice with `&` as meet | One concept; `satisfies`-like checks and literal preservation without extra syntax | Type inference collapses into evaluation; needs a separate story for static checking before data arrives |
| Width subtyping plus explicit closedness (`...` as the "open" marker, closed records by default for named schemas) | Catches typos; maps to JSON Schema `additionalProperties` | Closedness interacts with every other feature; CUE took 8 years and several breaking changes |
| Optional / required / regular as three field states ordered `{a: x} ⊑ {a!: x} ⊑ {a?: x}` | "Must be supplied by someone" is expressible for multi-party configs (Alchemy props filled by bindings) | A third state for users to learn |
| Parameter defaults declared on signatures (`b: int = 10`) separate from value defaults | Avoids default cancellation | Two default mechanisms |
| Recursion only under a disjunction (`tail: null | #List`) for recursive data shapes | Rules out infinite values without a positivity checker | Only finite data; no recursive functions |
| Typed errors as positions of every conflicting conjunct | Excellent error locality for multi-file config | Only meaningful when conflicts are between declarations, not computations |

## What to leave (options)

| CUE choice | Why not for a dependently typed infrastructure language |
| --- | --- |
| No separation between type checking and evaluation | Alchemy needs plan-time guarantees before deploy-time values exist; CUE can only say "incomplete" |
| `*a | b` as error fallback | Swallows real errors; CUE itself is replacing it with `try` and predicates |
| Disjoint `int`/`float` with decimal floats only | Configuration-friendly, but programs need IEEE floats and fixed-width integers with faithful SMT theories |
| Recursion forbidden | A general language needs recursion with termination checking |
| Opaque function values that never unify | Fine for describing foreign code; a language that wants code reflection and closure shipping needs functions to be inspectable |

## Questions raised

1. Can a dependently typed language keep CUE's "types are values" for its record and literal fragment, and put Π-types, inductive types and proofs above it?
2. Should "incomplete" be a first-class state (a record with unresolved fields that still type-checks), or should holes be ordinary typed variables?
3. If unification is the combinator for Alchemy resource props, how are deploy-time values (ARNs known only after create) represented: as incomplete CUE-like values, or as typed `Output<T>`?
4. Function variance: is CUE's split (covariant callers, contravariant implementation check) the right model when function types also unify?

## Sources

All read 2026-12-20.

- CUE spec, master (read in full; checked examples; "Closed structs", "Subsumption of structs", "Embedding", "Spread Operator", "`self`", "Structural cycles"): https://github.com/cue-lang/cue/blob/master/doc/ref/spec.md
- CUE spec on the site (read in full; "Values", "Default values", "Bounds", "Field constraints", "References", "Cycles"): https://cuelang.org/docs/reference/spec/
- The Logic of CUE (read in full): https://cuelang.org/docs/concept/the-logic-of-cue/
- Language tour, every page (examples and outputs): https://cuelang.org/docs/tour/
- How CUE enables configuration / data validation / boilerplate removal; working with incomplete CUE; how CUE works with OpenAPI (outputs, errors): https://cuelang.org/docs/concept/
- Release notes v0.17.0, v0.17.1, v0.18.0, v0.18.1 (closedness changes, exact arithmetic, shortcircuit, hangs): https://github.com/cue-lang/cue/releases
- Proposals: functions https://github.com/cue-lang/proposal/blob/main/designs/language/4484-functions.md (read in full), function contracts https://github.com/cue-lang/proposal/blob/main/designs/language/4484-function-contracts.md (sections 1–4), theory addendum https://github.com/cue-lang/proposal/blob/main/designs/language/4484-theory-addendum.md (sections 1–3), openlists https://github.com/cue-lang/proposal/blob/main/designs/language/4500-openlists.md (background), try https://github.com/cue-lang/proposal/blob/main/designs/language/4019-try.md (objective and background), required fields v2 (referenced by the spec).
- Experiment registry `internal/cueexperiment/file.go` (experiment stages, `Predicates`): https://github.com/cue-lang/cue/blob/master/internal/cueexperiment/file.go
- Function tests `cue/testdata/functions/native.txtar` and `tighten.txtar` (error texts, recursion cases): https://github.com/cue-lang/cue/tree/master/cue/testdata/functions
- "Trying the explicitopen experiment": https://cuelang.org/docs/howto/try-explicitopen-experiment/
- Injection how-to (repeatability quote): https://cuelang.org/docs/howto/inject-value-into-evaluation-using-tag-attribute/
