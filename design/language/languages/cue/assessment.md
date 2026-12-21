# CUE: assessment

The research assessment: status, what to take and leave, open questions, sources. For the code-first tour see [overview](overview.md); for the syntax see [syntax](syntax.md).

CUE ("Configure, Unify, Execute") is a configuration and constraint language in which types, constraints, defaults and data are all values in one partially ordered set (a **lattice**: an order in which every two elements have a unique greatest lower bound and least upper bound), combined by one operation, **unification** (`&`, the greatest lower bound), which is commutative, associative and idempotent. Because of that, a schema, a policy, a default and a datum are the same kind of thing and can be written in any order, in any file, by different teams. It is the most type-theoretically distinctive configuration language we know of, and the closest existing answer to "typed infrastructure configuration with literal types, refinements and derived structural types". It is deliberately not a programming language: until a 2026 experiment it had no user functions, and recursion is still rejected. This page summarises the language and links to the deeper pages; a separate [contrast](contrast.md) page compares Dhall, Jsonnet, Pkl and KCL.

Back to [the language index](../../README.md).

| | |
| --- | --- |
| What | Constraint-based configuration language: JSON superset, types are values, one lattice, unification instead of inheritance |
| Version read | CUE v0.18.1 (released 2026-12-16, the latest tag); `cue-lang/cue` master at commit `9fa4058` (2026-12-20); the master spec `doc/ref/spec.md`; cuelang.org content (site pinned to v0.17.0) |
| Who makes it | Marcel van Lohuizen (author of the spec; earlier co-designer of Google's BCL/GCL), with Paul Jolly, Roger Peppe, Daniel Martí and others; CUE Labs (Zug; Sequoia- and OSS Capital-backed, out of stealth 2025-10-30) |
| License | Apache 2.0; CUE Labs now also ships its own signed build and "CUE Enterprise" |
| Implementation | One evaluator, written in Go (`cuelang.org/go`); used as a CLI (`cue`), a Go library, a C library (`libcue`, preview), Java via `libcue`, and a Wasm-compiled playground |
| Lineage | Typed feature structures (Carpenter 1992; LinGO/LKB, Copestake 2002) for the formalism; GCL/BCL at Google for the problem; Go for syntax and tooling |

Snippets on these pages are labelled **(real)** when copied or lightly abridged from a cited source (spec, docs pages that run their examples, test files, release notes, proposals), and **(sketch)** when written for these pages and not run. Real outputs and error messages come from the generated docs (which execute every example against CUE v0.17.0) or from the spec's checked examples on master.

## Current status (2026-12-20)

CUE is pre-1.0 but in heavy, fast development. The year 2026 changed the language more than any year since its release:

| Date | Release | What changed |
| --- | --- | --- |
| 2026-06-29 | v0.17.0 | `shortcircuit` experiment (`&&`/`||` stop evaluating the right side), `try` experiment renames, comprehensions wait for the fields they read, module replaces |
| 2026-07-16 | v0.17.1 | Regression fixes |
| 2026-08-04 → 2026-11-11 | v0.18.0-alpha/rc | `functions` experiment (function literals, types, calls), `openlists`, exact integer arithmetic, closedness reworked |
| 2026-11-24 | v0.18.0 | `explicitopen` and `aliasv2` become stable language (strict embedding, postfix `...` spread, postfix `~` aliases, `self`); first **long-term support** release; CUE Labs distribution |
| 2026-12-16 | v0.18.1 | Latest tag: regression fixes; builtin packages loaded once per process |

Master already carries a `Predicates` experiment for v0.19 (`exists`, `isValid`, `isConcrete`, `existsN`, `countN`) and makes `shortcircuit` stable at v0.19 ([type-system](type-system.md#12-soundness-and-known-holes)). The evaluator was rewritten between 2023 and 2025 (`evalv3`: opt-in in v0.9, default in v0.13, the old one deleted in v0.15), mainly for performance ([runtime](runtime.md#4-the-evaluator-rewrite-evalv3)). CUE Labs announced v0.18 as its first LTS line on 2026-11-24 without yet stating the support period, and promised "a CUE v1 roadmap" in the coming months.

## One representative program

Three files from three stakeholders: a schema, a policy, and deploy-time data, plus a YAML file from developers. Nothing says which wins; everything must hold at once. **(real, cuelang.org "How CUE enables configuration")**

```cue
// schema.cue — agreed by the whole team
package config
App: {
	name!:       string
	memory!:     int
	replicas!:   int
	replicaMem?: number
}
```

```cue
// policy.cue — management, product, operations
package config
App: {
	name!:      !~#"\."# // no dots
	memory:     >=1024 & <10240
	replicas:   >=2
	replicaMem: memory/replicas & >=1024
}
```

```yaml
# values.yml — application developers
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

The policy constrained a *derived* field (`memory/replicas`), and the error names both positions that disagree. The same files, with `replicas: 3`, export to JSON through `cue export`.

## Core ideas

### 1. Types are values; one lattice orders everything

`int`, `>=0`, `"tcp" | "udp"`, `{name: string}` and `42` are all values. `a & b` is their greatest lower bound; conflicts are bottom (`_|_`), which is also the error value. → [type-system](type-system.md#1-one-lattice-for-types-constraints-and-values)

```cue
// (real, spec "Bounds")
>=0 & <=7 & >=3 & <=10  // >=3 & <=7
2.5 & int & >1 & <5     // _|_
```

### 2. Unification replaces inheritance and override

A concrete value, once seen, is final: nothing elsewhere can change `replicas: 3` to `4`; it can only conflict. Defaults (`*1 | int`) are the single, disciplined exception. → [type-system](type-system.md#6-unification-replaces-inheritance-and-override)

### 3. Closedness is how a schema says "nothing else"

Structs are open; definitions (`#Name`) close recursively; `close()` and, since v0.18, strict embedding and the postfix spread `x...` control it. This is the part of the language that has changed most often. → [type-system](type-system.md#5-structs-fields-closedness-definitions)

### 4. Instead of functions: templates, comprehensions, builtins

`[Name=_]: {name: Name}` templates every field of a struct; `for`/`if`/`let` comprehensions generate fields and lists; the Go-implemented standard library supplies validators. Since v0.18 an experiment adds non-recursive function literals. → [type-system](type-system.md#8-no-functions-until-2026-what-replaces-them), [metaprogramming](metaprogramming.md)

### 5. Subsumption is backwards compatibility

`a ⊑ b` ("`a` is an instance of `b`") is the same relation as "the old API version is accepted by the new one", exposed as `Value.Subsume` in the Go API. → [verification](verification.md#2-subsumption-is-it-at-least-as-strict)

### 6. Effects live outside, in a dataflow "tooling layer"

Evaluation is hermetic. `_tool.cue` files declare tasks (`exec.Run`, `file.Read`, `http.Do`, and an experimental `http.Serve`) that `cue cmd` schedules by data dependency, re-evaluating the configuration as outputs arrive. → [effects](effects.md)

### 7. An interlingua for schemas

`cue import`/`cue def`/`cue vet` read and write JSON Schema, OpenAPI, Protobuf, Go types, YAML, TOML and more, losing precision only where the other format is weaker. → [metaprogramming](metaprogramming.md#6-code-generation-to-and-from-other-schema-languages)

## What to take (options)

| Idea | Why it is attractive | Cost |
| --- | --- | --- |
| One lattice for literals, refinements, record types and data | Literal types, bounds, regex constraints, enums, unions and "partial objects" become one concept; `>=3 & <=10 & >=5` simplifies to `>=5 & <=10` | Inference of "the type of" an expression is the value itself; no separate static phase to stand on |
| Unification as the only way to combine configuration | Order independence across files and teams; every concrete value you see is final | No overriding; defaults need a second, parallel lattice; requires care to avoid exponential disjunctions |
| Subsumption as a first-class query | Backwards-compatibility and policy-containment checks for free from the order | Exact subsumption is undecidable or expensive for regexes, cross-field constraints and comprehensions; CUE's implementation allows false negatives |
| Closed vs open records, with `...` as the open marker | Typos (`feild1`) caught; JSON Schema's `additionalProperties` maps directly | Eight years of semantic changes show this is hard to get right; see [type-system](type-system.md#closedness-is-still-moving) |
| Incomplete vs concrete as two checking modes | A schema with holes is a valid value; "export" demands concreteness | Two notions of "well-typed"; users must know which command checks which |
| Effects as dataflow tasks discovered by evaluation | Pure core; effects are data with dependencies, ordered without sequencing syntax | Only one level of staging; no effect types; hard to reason about which tasks run |
| Declared defaults for function parameters distinct from disjunction defaults | Fixes the "caller's default cancels callee's default" bug the first design had | Two default mechanisms in one language |
| Per-module language versions and `cue fix` migrations | Incompatible changes ship without breaking dependencies | A lot of migration machinery; old modules evaluated with old rules |

## What to leave (options)

| CUE choice | Why a language for Alchemy might not copy it | 
| --- | --- |
| No general functions or recursion (even the 2026 functions reject recursion) | A general-purpose dependently typed language needs recursion with termination checking, not a ban |
| Late-binding reference semantics ("a reference is a copy of the expression") | The root cause of exponential evaluation; structure sharing recovers linear time only in some cases ([runtime](runtime.md#3-why-evaluation-can-be-exponential)) |
| Disjunctions with defaults as the main abstraction tool | Expensive to evaluate, and `*a | b` silently swallows errors in `a` (the reason for the `try` proposal) |
| Arbitrary-precision decimals only, with `int` and `float` disjoint | Good for configuration; not a numeric tower for programs; exact integer arithmetic arrived only in v0.18 |
| One Go evaluator as the only implementation | Every consumer outside Go pays for cgo or a Wasm build; Grafana's Thema and Dagger hit this ([overview](#experience-reports)) |
| No static separation of schema checking from evaluation | Errors appear only when values flow; no editor-time "this field can never be satisfied" except by evaluating |

## Experience reports

**Dagger** (CI/CD engine) was built on CUE and announced the end of its CUE SDK on 2023-12-14. The official reason was adoption of the Go/Python/TypeScript SDKs; the founder later wrote on Hacker News: "We moved away from CUE because the number one complaint from our early users was having to learn CUE", with language bugs, including memory leaks reported upstream, second. **Timoni** (Kubernetes packages as CUE modules in OCI registries) and **Holos** (rendered Kubernetes manifests from CUE plus Helm/Kustomize) are active but pre-1.0. **Kubernetes validation** is CUE's best-documented use: `cue get go k8s.io/api/apps/v1` turns Go API types into definitions that then constrain configuration ([metaprogramming](metaprogramming.md#6-code-generation-to-and-from-other-schema-languages)). Grafana's CUE-based schema systems (scuemata, Thema, kindsys) appear archived; we found no primary statement of why (unverified). CUE Labs runs "Unity", a corpus of third-party CUE projects tested against every evaluator change.

## Questions it raises for us

1. **Could the new language's record and literal types *be* a lattice with unification as meet?** CUE shows the payoff (one concept for types, refinements, defaults, data) and the price (no separate static phase; closedness semantics that keep changing).
2. **Is "a concrete value is final" the right rule for Alchemy resource props?** It gives order-independent composition across files, but forbids the override patterns Alchemy users write today (spread-and-override props).
3. **Where should subsumption live?** As a kernel-checked relation with proofs (for IAM policy containment and schema evolution), or as CUE's best-effort check with false negatives?
4. **Does a dependently typed language need CUE-style "incomplete" values?** A record with holes that is still a valid value is close to a typed partial record or a refinement with unresolved variables.
5. **Should effects in the deploy stage be dataflow tasks like `cue cmd`,** scheduled by dependency, rather than sequenced effect handlers?
6. **Function variance under unification:** CUE's 2026 design keeps callers covariant and checks implementations contravariantly. Does a language with both subtyping and unification need the same split?

## Pages

- [assessment.md](assessment.md): this page; [overview.md](overview.md) is the code-first tour and [syntax.md](syntax.md) the syntax reference
- [type-system.md](type-system.md): the lattice, basic types and numbers, structs and lists, bounds and regex constraints, disjunctions and defaults, fields and closedness, unification versus override, references and cycles, functions (2026), hermeticity, checking modes, our goals in CUE, scorecard
- [metaprogramming.md](metaprogramming.md): comprehensions, templates, embedding and spread, attributes, injection and embedding of files, code generation to and from Go/OpenAPI/JSON Schema/Protobuf, the Go API as reflection, `cue trim`, scorecard against the six goals
- [effects.md](effects.md): purity of evaluation, errors as bottom, the tooling layer (`cue cmd`, tasks, `tools/flow`), `http.Serve`, the FFI proposals
- [runtime.md](runtime.md): the evaluator, late binding, structure sharing, `evalv3`, disjunction cost, numbers, embedding APIs, performance evidence
- [verification.md](verification.md): constraints as proofs-by-evaluation, subsumption, schema evolution, policy, function compatibility, limits
- [tooling.md](tooling.md): `cue` commands, modules and the OCI registry, language versions and `cue fix`, LSP, formatter, playground, stability policy
- [memory.md](memory.md): CUE has no user memory model; the evaluator's memory: structure sharing, buffer pools, blow-ups
- [contrast.md](contrast.md) (extra page): Dhall, Jsonnet, Pkl and KCL, each expressing the same small typed configuration

Related in this set: [typescript-effect](../typescript-effect/type-system.md) (literal, union and intersection types), [wing](../wing/phases.md) (infrastructure vs runtime phases), [nix](../nix/modules.md) (the NixOS module system, another merge-based configuration language), [cedar](../cedar/overview.md) (a policy language with an SMT-backed analyser), [lean4](../lean4/overview.md).

## Sources

All read 2026-12-20.

- CUE language specification, master: https://github.com/cue-lang/cue/blob/master/doc/ref/spec.md (read in full; examples checked by `go test ./doc/ref`), and the site version https://cuelang.org/docs/reference/spec/ (read in full; older text).
- "The Logic of CUE": https://cuelang.org/docs/concept/the-logic-of-cue/ (read in full; lattice, defaults, inheritance, cycles, references to Carpenter and Copestake).
- `doc/ref/impl.md` (typed feature structures, graph unification references): https://github.com/cue-lang/cue/blob/master/doc/ref/impl.md
- Concept guides, read in full: how CUE enables configuration / data validation / boilerplate removal; working with incomplete CUE; CUE language versions; upgrading to evalv3; how CUE works with Go, JSON Schema, OpenAPI, Protocol Buffers: https://cuelang.org/docs/concept/
- Language tour, all pages: https://cuelang.org/docs/tour/
- Release notes v0.17.0, v0.18.0, v0.18.1 and the releases list: https://github.com/cue-lang/cue/releases (status table, 2026 changes).
- "CUE for the Long Term" (CUE Labs, 2026-11-24): https://cue.dev/blog/the-cue-labs-distribution/ (LTS, distribution, licensing).
- Go Time #163 with van Lohuizen, Jolly and Peppe: https://changelog.com/gotime/163 (GCL/BCL history, via search summary); CUE Labs press release (2025-10-30): https://www.prnewswire.com/news-releases/sequoia-backed-cue-labs-the-company-behind-widely-adopted-cue-open-source-project-emerges-from-stealth-to-tackle-multi-billion-dollar-configuration-challenge-302599632.html
- Dagger: https://dagger.io/blog/ending-cue-support/ and the founder's comment https://news.ycombinator.com/item?id=46265956
- Timoni https://github.com/stefanprodan/timoni and Holos https://holos.run/ (status via search summaries; not read in depth).
- Grafana Thema/kindsys: https://github.com/grafana/thema (status only; reason unverified).
- Source trees read from shallow clones of https://github.com/cue-lang/cue (master, 2026-12-20), https://github.com/cue-lang/cuelang.org (docs source and generated pages with real outputs) and https://github.com/cue-lang/proposal (design documents).

Not verified: the exact first public release date of CUE (the repository's copyright headers say 2018); the LTS support period (not yet announced); why Grafana archived its CUE schema framework.
