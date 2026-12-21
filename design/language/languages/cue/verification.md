# CUE: verification

CUE has no prover, no proof terms and no kernel. What it has is two kinds of checking that fall out of the lattice. The first is **checking by evaluation**: unifying constraints with concrete data either yields a value that is an instance of every constraint or yields bottom with the positions that disagree, which for finite configurations is a complete decision procedure ("proof by evaluation", with no symbolic reasoning over all inputs). The second is **subsumption**, the order itself, exposed as `Value.Subsume`: "is schema A at least as strict as schema B?", which the docs present as the test for backwards compatibility and which also answers policy containment. CUE's implementation of subsumption is deliberately incomplete (it may report false negatives) and approximates regular expressions syntactically. The 2026 functions design adds a compatibility rule for signatures that needs subsumption in *both* directions. This page covers both mechanisms, how they are used for policy, and where they stop.

Back to [overview](overview.md).

Snippets are **(real)** when copied from a cited source and **(sketch)** when written for this page.

## 1. Constraints checked by evaluation

### A policy is just more constraints

Schema, policy and data are unified; validation succeeds iff the meet is not bottom. "Unification permits the separation of validation concerns into *any number of aspects*" (data validation guide). **(real, "How CUE enables data validation", with output)**

```cue
// schema.cue
package validation
name!:   string
type!:   string
height?: int
```

```cue
// policy.cue
package validation
type?:   "dog" | "cat"
height?: >10
```

```text
$ cue vet -c . alex.json bryn.json charlie.yaml
type: 2 errors in empty disjunction:
type: conflicting values "cat" and "goldfish":
    ./bryn.json:3:13
    ./policy.cue:3:18
type: conflicting values "dog" and "goldfish":
    ./bryn.json:3:13
    ./policy.cue:3:10
height: invalid value 2 (out of bound >10):
    ./policy.cue:4:10
    ./bryn.json:4:15
```

### Constraints simplify, so contradictions surface early

Bounds and literals normalise under `&` (`>=3 & <=10 & >=5` to `>=5 & <=10`; `>=1 & <=1` to `1`), so two policies that cannot both hold become bottom before any data arrives, as JSON Schema and CUE did in this example. **(real, same guide)**

```text
anInt: incompatible integer bounds >99.0 and <100:
    ./schema.json:14:22
    ./policy.cue:9:10
```

The Logic of CUE contrasts this with assertion-based languages: "Where CUE simplifies constraints … GCL and Jsonnet do not (it would be quite complex), causing an ever-growing pile of assertions."

### What "checked" means

The check is for the values present. A schema is never proved satisfiable for all inputs, and constraints that need concrete operands (`replicaMem: memory/replicas & >=1024`) are only checked when the operands are concrete. The spec allows one static check: "If referencing a definition would always result in an error, implementations may report this inconsistency at the point of its declaration."

### Exhaustive search over small finite spaces

Disjunctions let a configuration enumerate alternatives and keep the consistent ones, which is a bounded search, not a proof. In the tour's building example, each floor is checked against two alternatives and the missing `hasExit` is inferred from whichever survives. **(real, tour "Disjunctions of structs", abridged)**

```cue
#Floor: {level: 0 | 1, hasExit: true} | {level: -3 | -2 | -1 | 2 | 3 | 4, hasExit: false}
floors: [...#Floor]
floors: [{level: -2}, {level: 0}]   // export: hasExit false, then true
```

## 2. Subsumption: is it at least as strict?

### The order is backwards compatibility

"For a newer version of an API to be backwards compatible with the previous version it must subsume it. In other words, the old version must be an instance of the new one. … a new version may not forbid what was allowed in the older version" (The Logic of CUE). Optional fields obey the same order: "an instance may change an optional field to required, but not remove it." **(real, master spec "Subsumption of structs")**

```
{a: 1}    ⊑ {a!: int}
{a!: 1}   ⊑ {a?: int}
{a?: 1}   ⋢ {a!: int}
{}        ⋢ {a!: _}
close({}) ⊑ {a?: int}
close({}) ⋢ {a!: int}
{b: 1}    ⋢ close({a?: int})
```

### The API

**(real, `cue/types.go`)**

```go
// Subsume reports nil when w is an instance of v or an error otherwise.
//
// Without options, the entire value is considered for subsumption, which means
// Subsume tests whether  v is a backwards compatible (newer) API version of w.
//
// Use the [Final] option to check subsumption if w is known to be final, and
// should be assumed to be closed.
//
// Use the [Raw] option to do a low-level subsumption, without taking defaults
// into account.
//
// It honors the [Final], [Raw], and [Schema] options.
func (v Value) Subsume(w Value, opts ...Option) error {
```

Internally there are named profiles: `CUE` (the default), `Final` ("interpreting the subsumed value as data"), `API` ("used for APIs", ignoring closedness, selected by `cue.Schema()`), and `Simplify` (left defaults, used by `trim`). There is no `cue` subcommand for it; it is a Go API (we found no CLI use).

### Using it for schema evolution and policy containment

A compatibility gate between two versions of a schema, and a containment check that one policy is at least as strict as a baseline, are the same call with the arguments in the right order. **(sketch, Go)**

```go
ctx := cuecontext.New()
oldV := ctx.CompileString(`#Pet: {name!: string, age?: int & <100}`).LookupPath(cue.ParsePath("#Pet"))
newV := ctx.CompileString(`#Pet: {name!: string, age?: int & <150, tag?: string}`).LookupPath(cue.ParsePath("#Pet"))

// Backwards compatible: everything old accepted, new accepts.
if err := newV.Subsume(oldV, cue.Schema()); err != nil { /* breaking change */ }

// Policy containment: team policy at least as strict as the org baseline.
if err := baseline.Subsume(teamPolicy); err != nil { /* team policy allows more */ }
```

### Function signatures need both directions

The functions proposal shows that a single subsumption check is not enough for functions: "For matched parameters with old and new constraints `Pold` and `Pnew`, the input condition is `Pold ⊑ Pnew` … For result constraints it is `Rnew ⊑ Rold` … The two subsumption checks run in opposite directions, so compatibility is not subsumption of the entire illustrative frame." Its compatibility table: **(real, functions proposal 4484, abridged)**

| Change | Verdict |
| --- | --- |
| widen a parameter type (`int32` → `int`) | compatible |
| narrow the result (`int` → `int32`) | compatible |
| add an optional or defaulted parameter without shifting existing positions | compatible |
| change a default's value | compatible by the rule; a lint should flag it |
| rename a named or name-only parameter | breaking |
| reorder positional parameters | breaking |
| widen the result | breaking |

It is candid about the limit: "A compatibility check tells you your callers still typecheck; it does not prove every call still succeeds", and "The experimental function-subsumption implementation is not yet a complete implementation of this compatibility check." The function contracts revision moves part of this into unification itself (implementations checked contravariantly where they meet a signature, [type-system](type-system.md#variance-callers-covariant-implementations-contravariant)).

### Limits of the implementation

Subsumption is allowed to say "no" when the answer is "yes". **(real, `internal/core/subsume/subsume.go` and `value.go`)**

```go
inexact bool // If true, the result could be a false negative.
```

```go
// A Disjunction subsumes another Disjunction if all values of y are
// subsumed by any of the values of x, and default values in y are
// subsumed by the default values of x.
//
// This assumes that overlapping ranges in x are merged. If this is not the
// case, subsumes will return a false negative, which is allowed.
```

```go
case adt.MatchOp, adt.NotMatchOp:
	// these are just approximations
	if y.Op == x.Op {
		return adt.BinOpBool(ctx, x, adt.EqualOp, xv, yv)
	}
```

So `=~"^[a-z]+$"` is only known to subsume another regex constraint if the two patterns are textually equal; regular-language inclusion is not computed. Disjunctions are compared arm by arm. Cross-field constraints, comprehensions and builtin validators have no symbolic subsumption at all (a validator like `strings.MaxRunes(62)` can only be compared with an equal call). v0.18 fixed "panics and a stack overflow in `Subsume`" and further bugs in `Allows`, `Subsume` and `Unify`. Our reading of the code is that the opposite error is not allowed: a "yes" must be correct, since `cue trim` uses the `Simplify` profile to delete fields ("It is guaranteed that the resulting files give the same output as before the removal", though trim also says "There is currently no verification step").

## 3. Policy use

CUE is used as a policy language in the narrow sense of "these values must hold": the configuration, data-validation and JSON Schema guides all present policy as additional constraint files owned by other teams. There is no deny/permit semantics, no principals or actions, and no analysis beyond subsumption. For contrast, Cedar (in this set, [cedar](../cedar/overview.md)) is a policy language with a decidable fragment designed for an SMT-backed analyser; CUE's lattice gives containment checks only where its subsumption is exact (bounds, literals, structs, closedness, optionality).

## 4. Tests

There is no assertion construct beyond constraints. Projects test configuration by unifying expected values (`x: f(1) & 3`) or with `cue vet` in CI. The CUE repository's own test format (`.txtar` files with `@test(eq, …)` and `@test(err, code=…, contains=…)` attributes) is internal; the spec on master marks code blocks `cue vet` and `cue ! vet` and checks the claimed outcomes (`// => error: …`) with `go test ./doc/ref`, so the spec's examples are executable evidence.

## 5. Trust

Everything is trusted: one evaluator, written in Go, with no independent checker and no formal semantics beyond the spec, `impl.md`'s definitions from typed feature structures (well-formedness: "for all nodes `q ∈ Q`, the substructure … is such that `E(υ(q)) ∈ 𝒞` and `C' ⊑ E(υ(q))`") and the theory addendum for functions. The functions proposal says plainly that its struct model "does not claim to prove the soundness of every function operation", and that "Function subsumption ignores a default's value … so it can report mutual subsumption for two types whose defaults make their meet bottom." Regression safety comes from Unity, a corpus of third-party CUE projects run against evaluator changes.

## 6. Limits

| Limit | Consequence |
| --- | --- |
| No quantification beyond pattern constraints (`[string]: T`) and comprehensions | "for all inputs, this policy implies that one" is only answerable by subsumption, where it is exact |
| No arithmetic reasoning | `replicaMem: memory/replicas & >=1024` is checked per value, never solved |
| Regex inclusion not computed | Policy containment over string patterns is mostly "unknown" |
| Performance cliffs | Large disjunctions and unshared references can be exponential ([runtime](runtime.md#3-why-evaluation-can-be-exponential)) |
| No proof objects | Results cannot be checked independently or cached as evidence |

## What to take (options)

| Option | Gain | Cost |
| --- | --- | --- |
| Make "at least as strict as" a first-class relation of the type language | Schema evolution and policy containment from one primitive | Needs exact decision procedures for the constraint fragment (bounds, enums, records are easy; regexes need automata; arithmetic needs SMT) |
| Opposite-direction compatibility for functions (inputs widen, results narrow) checked on signatures | The right rule for API evolution | Two checks, binding rules for names and positions |
| Allow false negatives but never false positives, and say so | Safe automated refactoring (`trim`) on top of an incomplete check | Users see "not compatible" for compatible changes |
| Executable spec examples with claimed outcomes | The spec cannot silently drift from the implementation | Only covers the examples written |

## What to leave (options)

| CUE choice | Why not |
| --- | --- |
| Validation only on concrete values | A verifying language wants properties for all inputs, discharged by a kernel or SMT |
| Syntactic regex comparison | IAM resource patterns and naming rules need real inclusion checks |
| A single trusted evaluator | Our requirements ask for a small kernel and recorded trust |

## Questions raised

1. Could IAM least-privilege be phrased as subsumption ("the inferred policy is an instance of the declared one") if the constraint language for resources and actions were restricted to fragments where subsumption is decidable (literals, prefixes, finite unions)?
2. Should schema evolution gates for Alchemy resources use CUE-style subsumption on props and outputs (inputs may widen, outputs may narrow)?
3. Where CUE answers "inexact", should our language fall back to SMT, or to a recorded assumption?

## Sources

All read 2026-12-20.

- The Logic of CUE ("Structs", "Relation to inheritance", "Reasoning and Inference"): https://cuelang.org/docs/concept/the-logic-of-cue/
- Spec, master: "Subsumption of structs", "Field constraints", "Definitions and hidden fields", notation for checked examples: https://github.com/cue-lang/cue/blob/master/doc/ref/spec.md
- `doc/ref/impl.md` (well-formedness, subsumption on typed feature structures): https://github.com/cue-lang/cue/blob/master/doc/ref/impl.md
- "How CUE enables data validation" (policy files, outputs): https://cuelang.org/docs/concept/how-cue-enables-data-validation/
- Go API `cue/types.go` (`Subsume`, `Final`, `Schema`, `Raw`): https://github.com/cue-lang/cue/blob/master/cue/types.go
- `internal/core/subsume` (`subsume.go`, `value.go`, `vertex.go`, `structural.go`): https://github.com/cue-lang/cue/tree/master/internal/core/subsume
- Functions proposal ("Signature evolution and backwards compatibility", "Native implementation notes"): https://github.com/cue-lang/proposal/blob/main/designs/language/4484-functions.md
- Function contracts proposal (sections 1–4): https://github.com/cue-lang/proposal/blob/main/designs/language/4484-function-contracts.md
- `cue help trim`: https://cuelang.org/docs/reference/command/cue-help-trim/
- Release notes v0.18.0 (Subsume fixes): https://github.com/cue-lang/cue/releases/tag/v0.18.0
- Unity corpus mention: https://cuelang.org/docs/concept/faq/upgrading-from-evalv2-to-evalv3/
