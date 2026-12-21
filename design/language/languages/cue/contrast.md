# CUE in context: Dhall, Jsonnet, Pkl and KCL

Five configuration languages, five different answers to "how do typed configuration values compose?". CUE combines values by **unification** in a lattice (order-independent, no overrides). **Dhall** is a total, statically typed λ-calculus (a calculus of functions; every program terminates) whose imports can be pinned by the hash of their normal form. **Jsonnet** is an untyped, lazy language whose objects compose by **late-bound inheritance** (`+`, `self`, `super`, overriding). **Pkl** (Apple) has classes with typed properties, **type constraints** checked at evaluation, and **amending** (a derived object overrides parts of a parent). **KCL** (CNCF sandbox) has Python-like **schemas** with typed attributes, `check:` blocks, mixins and an explicit choice per assignment between union (`:`) and override (`=`). This extra page shows the same small typed configuration in each and records what each chose differently. It exists because CUE's design is easiest to see next to its neighbours.

Back to [overview](overview.md).

All five snippets of the shared example are **(sketch)**: written for this page from each language's documented syntax and not run. Snippets quoted from documentation are marked **(real)**.

## The shared example

A service has a `name` (non-empty), a `port` (1–65535, default 8080), `replicas` (at least 1, default 1) and an `env` (`"dev"` or `"prod"`); in `prod`, `replicas` must be at least 2. One instance, `api`, sets `env: "prod"` and `replicas: 3`; a second, `bad`, sets `env: "prod"` and nothing else and must be rejected.

## CUE: constraints unify

```cue
#Service: {
	name!:    string & !=""
	port:     int & >=1 & <=65535 | *8080
	replicas: int & >=1 | *1
	env!:     "dev" | "prod"
	if env == "prod" {
		replicas: >=2
	}
}
api: #Service & {name: "api", env: "prod", replicas: 3}
bad: #Service & {name: "bad", env: "prod"}
// bad.replicas: the default 1 conflicts with >=2, so the default is dropped,
// leaving `int & >=2`: export fails with "incomplete value" rather than a conflict.
```

The rule lives beside the fields and is just another constraint; the default silently yields to it and `bad` fails only at export, as an incomplete value. That subtlety (defaults that disappear rather than conflict) is characteristic.

## Dhall: total functions and types

```dhall
let Env = < dev | prod >

let Service =
      { Type = { name : Text, port : Natural, replicas : Natural, env : Env }
      , default = { port = 8080, replicas = 1 }
      }

let check =
      \(s : Service.Type) ->
        merge { dev = True, prod = Natural/isZero (Natural/subtract 1 s.replicas) == False } s.env

let api = Service::{ name = "api", env = Env.prod, replicas = 3 }

let _ = assert : check api === True

let bad = Service::{ name = "bad", env = Env.prod }

let _ = assert : check bad === True   -- type error: False is not True

in  api
```

Bounds and non-empty text are not types in Dhall (no refinement types), so the rules become a function plus an `assert` checked at type-checking time by normalisation; `bad` fails with a type error on its `assert`. Nothing checks `port` or `name` unless another `assert` is written. Every value has a type before any evaluation. The `::` record completion (`T::r` is sugar for `(T.default // r) : T.Type`, **real**, Dhall language tour) gives defaults by right-biased merge, i.e. by override.

## Jsonnet: late-bound inheritance and assertions

```jsonnet
local Service = {
  name: error 'name is required',
  port: 8080,
  replicas: 1,
  env: error 'env is required',
  assert std.isString(self.name) && self.name != '' : 'name must be non-empty',
  assert self.port >= 1 && self.port <= 65535 : 'port out of range',
  assert std.member(['dev', 'prod'], self.env) : 'bad env',
  assert self.env != 'prod' || self.replicas >= 2 : 'prod needs >= 2 replicas',
};
{
  api: Service { name: 'api', env: 'prod', replicas: 3 },
  bad: Service { name: 'bad', env: 'prod' },   // fails at manifestation: 'prod needs >= 2 replicas'
}
```

No types: everything is a runtime assertion, checked "when a field is indexed … and at manifestation" (spec). `Service { … }` is sugar for `Service + { … }`; the right side overrides, and `self` is late-bound so `self.replicas` sees the override. **(real, Jsonnet tutorial)**

```jsonnet
local Base = { f: 2, g: self.f + 100, };
Derived: Base + { f: 5, old_f: super.f, old_g: super.g, },
// "f": 5, "g": 105, "old_f": 2, "old_g": 105
```

## Pkl: classes, constraints, amends

```pkl
class Service {
  name: String(!isEmpty)
  port: Int(isBetween(1, 65535)) = 8080
  replicas: Int(this >= 1) = 1
  env: "dev"|"prod"
  hidden prodReplicas = (_) -> if (env == "prod" && replicas < 2) throw("prod needs >= 2 replicas") else true
  check: Boolean(prodReplicas) = true
}
api: Service = new { name = "api"; env = "prod"; replicas = 3 }
bad: Service = new { name = "bad"; env = "prod" }
```

The cross-field rule needs a workaround (a constraint on a helper property; the tutorial's own `AcmeCICD` uses the same trick with a hidden lambda that throws). Constraint failures name both declaration and use site. **(real, Pkl tutorial "Filling out a Template")**

```text
–– Pkl Error ––
Type constraint `this >= 3` violated.
Value: 1

225 | timeout: Int(this >= 3)?
                   ^^^^^^^^^
at AcmeCICD#timeout (file:///Users/me/tutorial/AcmeCICD.pkl, line 8)

3 | timeout = 1
              ^
at cicd#timeout (file:///Users/me/tutorial/cicd.pkl, line 3)
```

Amending overrides values and late-binds dependent ones. **(real, Pkl language reference)**

```pkl
penguin {
  eggIncubation = 40.d
  adultWeightInGrams = eggIncubation.value * 100
}
madeUpBird = (penguin) {
  eggIncubation = 11.d
}
adultWeightInGrams = madeUpBird.adultWeightInGrams   // 1100
```

## KCL: schemas with check blocks

```python
schema Service:
    name: str
    port: int = 8080
    replicas: int = 1
    env: "dev" | "prod"

    check:
        len(name) > 0, "name must be non-empty"
        port >= 1 and port <= 65535, "port out of range"
        replicas >= 1
        replicas >= 2 if env == "prod", "prod needs >= 2 replicas"

api = Service {name = "api", env = "prod", replicas = 3}
bad = Service {name = "bad", env = "prod"}
```

`check:` expressions are evaluated "in any order", and a false one is an error with the optional message. **(real, KCL schema spec)**

```python
schema employee(person):
    bankCard: int
    gender: str
    check:
        len(str(bankCard)) == 16
        gender in ['male', 'female'], "The gender {} is unsupported".format(gender)
```

KCL makes the composition operator explicit per assignment: `:` unions into the existing value, `=` overrides it, `+=` inserts into a list; "for list, dict and schema attributes, config data is added by union instead of reassignment" (spec, via our reading of the schema page).

## What each chose differently

**Dhall** chose a *total, typed λ-calculus*. Functions, generics (`forall (a : Type) -> …`) and unions with `merge` are ordinary; recursion is impossible, so "If an expression type-checks then evaluating that expression always succeeds in a finite amount of time" (safety guarantees page), though "a 'finite amount of time' can still be very long". Its most distinctive idea is **imports by semantic hash**: `https://… sha256:…` pins the hash "of an expression's normal form", so "any change to an expression (even via transitive dependencies) will be detected and rejected", while refactoring, whitespace and comments do not change the hash. That is content addressing by meaning, the property our codebase-store goal asks for, which CUE does not have. What Dhall lacks is CUE's lattice: no refinements, no partial values, defaults by right-biased merge.

**Jsonnet** chose *untyped, lazy object inheritance*. Composition is `+` with late-bound `self` and `super`, so any field can be overridden from anywhere; hidden fields (`::`) and `+:` (extend a nested field) give fine control; checks are runtime `assert`s, "decoupled from their fields" (The Logic of CUE). It is the model CUE was designed against: van Lohuizen's GCL, its ancestor, had the same inheritance, and CUE's "a concrete value is final" rule exists to rule it out.

**Pkl** chose *classes with constraints and amends*. Properties have types refined by predicates (`Int(isBetween(0, 1023))`, `Listing<Bird>(isDistinctBy((it) -> it.name))`), typed objects cannot gain properties while `Dynamic` ones can, and amending overrides with late binding. It is closer to a conventional OO type system with refinement predicates checked at evaluation, and it has real functions and methods. Status: pre-1.0, 0.33 current per its docs (0.32 released 2026-07-08).

**KCL** chose *schemas with rules plus explicit union/override*. Schemas are classes with single inheritance, mixins and protocols; `check:` blocks hold invariants; config values beat defaults in a documented evaluation order ("defaulting, config union, templating, statements, mixins, then checks"); assignments pick union or override explicitly. Status: CNCF sandbox since 2023, v0.13.x in autumn 2026.

| | CUE | Dhall | Jsonnet | Pkl | KCL |
| --- | --- | --- | --- | --- | --- |
| Static types | No separate phase; values are types | Yes, a total polymorphic λ-calculus | None | Yes (checked during evaluation) | Yes (schemas, checked at evaluation) |
| Refinements | Yes, first-class (`>=1`, regex, validators) | No | Runtime asserts | Type constraints `T(pred)` | `check:` blocks |
| Composition | Unification (no override) | Functions; `//` right-biased merge | `+` inheritance with override | Amending (override) | `:` union or `=` override, chosen per assignment |
| Defaults | Disjunction defaults, cancel on conflict | `T::{…}` completion | Field values in base object | Property defaults | Attribute defaults |
| Functions | Experimental (2026), non-recursive | Yes, total | Yes, Turing-complete | Yes (lambdas, methods) | Yes (lambdas) |
| Termination | By design, unproved | Proved by the type theory | No | No | No |
| Imports | Modules via OCI + MVS | URLs, files, env; frozen by normal-form hash | Files | Modules, packages | Modules |
| Subsumption / compatibility check | Yes (`Value.Subsume`) | Type equivalence only | No | No | No |

## What to take (options)

| From | Option | Cost |
| --- | --- | --- |
| Dhall | Import pinning by the hash of the normal form (semantic integrity) | Needs a canonical normal form, i.e. a terminating normaliser |
| Dhall | Totality as a guarantee about evaluation, stated with its limit ("finite" can be "very long") | Recursion only through eliminators (`List/fold`) |
| CUE | Refinements and literals as the same thing as types | See [type-system](type-system.md) |
| Pkl | Constraint errors that print both declaration and use site with carets | Implementation effort only |
| KCL | Make union vs override an explicit choice per assignment | Two operators to learn; override reintroduces order dependence |
| Jsonnet | `+:` style "extend the nested field" as a named operation | Only meaningful with overriding |

## Sources

All read 2026-12-20.

- Dhall: Safety guarantees https://docs.dhall-lang.org/discussions/Safety-guarantees.html (totality, semantic hashes), Language tour https://docs.dhall-lang.org/tutorials/Language-Tour.html (record completion, merge, `assert`, frozen imports); status from GitHub releases (standard v23.1.0, 2025-01-16) and Stackage (dhall-haskell 1.42.3) via search summary.
- Jsonnet: specification https://jsonnet.org/ref/spec.html (laziness, inheritance, hidden fields, asserts, no static types), tutorial https://jsonnet.org/learning/tutorial.html; status v0.22.0 (2026-03-24) via search summary of https://github.com/google/go-jsonnet/releases.
- Pkl: language reference https://pkl-lang.org/main/current/language-reference/index.html (classes, constraints, amends, late binding, Typed vs Dynamic; first 100,000 characters read), tutorial parts 1–3 https://pkl-lang.org/main/current/language-tutorial/ (AcmeCICD error text); release notes 0.31 and 0.32 via search summary.
- KCL: schema spec https://www.kcl-lang.io/docs/reference/lang/spec/schema (schemas, check blocks, mixins, union vs override, evaluation order); v0.13.0 release blog https://www.kcl-lang.io/blog/2026-09-25-kcl-0.13.0-release (via search summary).
- CUE's view of GCL/Jsonnet: The Logic of CUE https://cuelang.org/docs/concept/the-logic-of-cue/
