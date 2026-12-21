# PureScript: assessment

The research assessment: status, what to take and leave, open questions, sources. For the code-first tour see [overview](overview.md); for the syntax see [syntax](syntax.md).

| | |
| --- | --- |
| What | A strict, pure, Haskell-family language designed to compile to readable JavaScript, with row polymorphism for records and variants, and type-level programming over rows, `Symbol`s and `Int`s by type-class resolution |
| Version read | Compiler 0.15.17 (released 2026-11-13); `purescript/purescript` `master` at 2026-11-15; Spago 1.0.6; read 2026-12-20 |
| Who | Created by Phil Freeman ("I am the original developer of the PureScript compiler", PureScript by Example); maintained by a volunteer core team; compiler written in Haskell |
| License | BSD-3-Clause (compiler); libraries mostly BSD/MIT |
| Related | [design](../../design.md), [concepts](../../concepts.md), [TypeScript + effect](../typescript-effect/overview.md), [Ur/Web](../urweb/overview.md), [Haskell](../haskell/type-system.md), [Koka effects](../koka/effects.md) |

PureScript keeps JavaScript's evaluation model (strict, no runtime system) and gives it Haskell's syntax and type classes plus one thing Haskell lacks: **rows**, type-level label→type maps that type JavaScript objects exactly and are reused for open unions, effect sets and UI component slots. The compiler solves row relations (`Cons`, `Lacks`, `Union`, `Nub`, `RowToList`), type-level string operations and type-level integer arithmetic itself, and libraries build TypeScript-style mapped types, JSON codecs, typed routers and even type-level HTML parsers on top. It has no dependent types, no macros, no run-time reflection, no closure serialisation, and its once row-typed effect system was deliberately removed in 2018. It is the closest existing answer to "TypeScript's mapped types in a principled type system, on a JavaScript target", and also a record of what that approach costs.

Snippets across these pages are labelled **(real)** when copied or lightly abridged from a cited source and **(sketch)** when written for these pages. Nothing was compiled or run.

---

## Current status (2026-12-20)

| | |
| --- | --- |
| Latest compiler | 0.15.17, 2026-11-13 (npm `latest`); `0.15.18-3` prerelease on npm 2026-11-15 with no unreleased changelog entries in the repository |
| Cadence | 0.15.0 (2022-04) through 0.15.15 (2024-02) every few months; then 13 months to 0.15.16 (2026-03); 8 months to 0.15.17 |
| Next major | migration guides promise 0.16 changes (drop `IsSymbol`, drop the FFI JS parser); no 0.16 release or schedule found |
| Build tool | Spago 1.0.6 (2026-11-29), registry-backed; Spago legacy deprecated |
| Package sets | released daily; sets tagged `psc-0.15.17-2026121x` exist for this month |
| Ecosystem activity | Halogen 7.1.0 (2026-10-11), Deku (commits 2026-10), simple-json (2026-11); `purs-backend-es` last release 2025-01; routing-duplex, record-extra, Payload quiet since 2022–2023 |
| Backends | JavaScript first-party; Erlang (`purerl`, `backend-erl`), Chez Scheme (`purescm`), Lua (alpha), Go/C++ (0.14-era) community ([runtime](runtime.md#1-targets-at-a-glance)) |

PureScript is maintained and stable rather than evolving quickly. The 2026 releases are small (attached `derive` clauses, a `zshr` bug fix, IDE speed). See [tooling](tooling.md#8-release-cadence-and-project-health).

## History

| Year | Event | Source |
| --- | --- | --- |
| 2013–2014 | started by Freeman "in response to my experience with JavaScript … attempting to keep the semantics of JavaScript, while enjoying the syntax and type system of a language like Haskell"; 0.5.0 in 2014-04 | book ch. 1; changelog |
| 2014–2018 | `Eff` monad indexed by a row of effects | `purescript-eff` |
| 2017 | duplicate labels in rows (0.11.0) | changelog |
| 2018 | 0.12: `Eff` row removed in favour of `Effect`; instance chains; `Prim.Row`/`RowList`/`Symbol` solvers; qualified `do` (0.12.2) | changelog, issue #3080 |
| 2019 | 0.13: new CST parser | changelog |
| 2021 | 0.14: polykinds, `Coercible`, roles | changelog |
| 2022 | 0.15: ES modules, type-level `Int`, `Reflectable`, `purs bundle` removed | changelog |
| 2023 | 0.15.10: visible type applications | changelog |
| 2024 | Spago 1.0 and the registry replace Spago legacy/Bower | documentation |
| 2026 | 0.15.16, 0.15.17 | npm |

## One representative program

A typed HTTP API with Payload: the URL template is a type-level string, parsed by type classes at compile time; the handler's argument type must match the parameters it declares; routing, decoding and a client are derived from the one spec. **(real, `purescript-payload` README)**

```purescript
import Prelude
import Effect (Effect)
import Effect.Aff (Aff)
import Payload.Server as Payload
import Payload.Spec (Spec(Spec), GET)

type Message =
  { id :: Int
  , text :: String }

spec :: Spec {
  getMessages :: GET "/users/<id>/messages?limit=<limit>" {
    params :: { id :: Int },
    query :: { limit :: Int },
    response :: Array Message
  }
}
spec = Spec

getMessages :: { params :: { id :: Int }, query :: { limit :: Int } } -> Aff (Array Message)
getMessages {params: {id}, query: {limit}} = pure
  [{ id: 1, text: "Hey " <> show id}, { id: 2, text: "Limit " <> show limit }]

handlers = { getMessages }

main :: Effect Unit
main = Payload.launch spec handlers
```

Everything an infrastructure language cares about is visible here: records as structural types, a type-level DSL, `Aff` for async effects, and code derived from types. So are the limits: the library is "experimental, in flux", the parse runs one character per instance resolution, and nothing tells the type system what `main` may do at run time.

## Core ideas

### 1. Rows are one kind, reused everywhere

Records, `Variant`s, `Run` effect sets and Halogen slots are all indexed by rows; row polymorphism is inferred. → [type-system §6](type-system.md#6-rows)

```purescript
addProps o = o.foo + o.bar + 1
-- inferred:  forall r. { foo :: Int, bar :: Int | r } -> Int        (real, language reference)
```

### 2. The compiler solves row, `Symbol` and `Int` relations

`Cons`, `Lacks`, `Union`, `Nub`, `RowToList`, `Symbol.Append`/`Cons`/`Compare`, `Int.Add`/`Mul`/`Compare`/`ToString` are built in, with functional dependencies in the useful directions. → [type-system §6.5](type-system.md#65-compiler-solved-row-constraints)

### 3. Type classes are the only compile-time computation

Fundeps make classes into type-level functions; instance chains make `if`/`match`; `Fail` makes custom errors. There are no macros. → [metaprogramming §1](metaprogramming.md#1-type-level-computation)

```purescript
class IsEqual (l :: Type) (r :: Type) (o :: Boolean) | l r -> o
instance isEqualRefl :: IsEqual x x True
else instance isEqualContra :: IsEqual l r False          -- (real, 0.12.0 changelog)
```

### 4. Representation-transparent compilation to JavaScript

Records are objects, newtypes vanish, `Effect` is a thunk, type classes are dictionary arguments, and every function is curried. A separate optimising backend inlines type-level code into object spreads. → [runtime](runtime.md)

### 5. Effects: untracked `Effect`/`Aff` in the platform, row-typed handlers as a library

The `Eff` row was removed because it was a phantom that cost unification errors; `purescript-run` brings back rows *with* handlers on a free monad. → [effects](effects.md)

### 6. Coherence by construction

No orphan instances, no overlapping instances (instance chains instead), and roles so that zero-cost `coerce` cannot forge dictionaries. → [type-system §7](type-system.md#7-type-classes)

## Typed HTML

PureScript has three mature approaches. Each checks *attributes per element* better than TSX does at the value level, and none gives an exact tree type.

**Halogen** (7.1.0) types each element by a closed row of its legal properties and events; a property is a value of `IProp (name :: T | r) i` that only unifies with elements whose row contains `name :: T`. **(real, Halogen guide ch. 1 and `Halogen/HTML/Elements.purs`)**

```purescript
type Node r w i = Array (IProp r i) -> Array (HTML w i) -> HTML w i
type Leaf r w i = Array (IProp r i) -> HTML w i

div :: forall w i. Node I.HTMLdiv w i
input :: forall w i. Leaf I.HTMLinput w i

placeholder :: forall r i. String -> IProp (placeholder :: String | r) i

-- ERROR: Could not match type ( placeholder :: String | r )
-- with type ( accessKey :: String, class :: String, ... )
html = HH.div [ HP.placeholder "blah" ] [ ]
```

**react-basic-dom** passes props as a record and checks it is a *subset* of the element's props with `Union`. **(real, `React/Basic/DOM/Generated.purs`)**

```purescript
div
  :: forall attrs attrs_
   . Union attrs attrs_ Props_div
  => Record attrs
  -> JSX
```

**Deku** parses an HTML template written as a type-level string and checks that the record supplied fills exactly its `~hole~`s. **(real, Deku README)**

```purescript
(Proxy :: _ "<p>Now you're a Deku ~adj~</p>") ~~
  { adj: text (counter <#> mod 2 >>> eq 0 >>> if _ then "newb" else "master") }
```

| Check | TSX (`JSX.IntrinsicElements`) | Halogen | react-basic-dom | Deku `pursx` |
| --- | --- | --- | --- | --- |
| Attribute legal for this element | yes | yes (row unification) | yes (`Union`) | for typed elements yes; template attributes are strings |
| Attribute value type | yes | yes (e.g. `ButtonType` sum, `CSSPixel`) | yes | partly |
| Element may have children | `children` prop type | `Leaf` vs `Node` only | `children :: Array JSX` prop | parsed |
| Which children (content model) | no | no (`Array (HTML w i)`) | no (`JSX`) | no |
| Tag balance in templates | n/a | n/a | n/a | yes, type-level stack |
| Result type | `JSX.Element` | `HTML w i` (opaque) | `JSX` (opaque) | `Nut` (opaque) |
| Event handler types | yes | yes, and the action type `i` | yes | yes |
| Child components | — | typed slots row (`H.Slot query output id`) | — | — |
| Compile cost | low | moderate | high with 100+ props (Discourse) | high for long templates |

Missing properties are added by the user in one line (`sandbox = HH.prop (HH.PropName "sandbox")`), and the Halogen guide asks for help keeping its element rows in sync with "a living standard" (issue #685). Ur/Web goes further on context (where a fragment may appear, which form fields it defines): [Ur/Web typed web](../urweb/typed-web.md).

## Neighbours

Brief, from general knowledge rather than research for these pages:

| Language | Relation to PureScript |
| --- | --- |
| Elm | also Haskell-like on JS, but no type classes, no rows beyond extensible records, ports instead of FFI; a framework-language |
| ReScript | OCaml-derived, structural object types, very fast compiler, emits `.d.ts` via genType; no type classes or higher-kinded types |
| Gleam | JS and Erlang targets like PureScript's backends; no type classes, no rows |
| Haskell | the parent: lazy, GHC extensions, type families and Template Haskell, none of which PureScript has ([Haskell](../haskell/type-system.md)) |
| Ur/Web | row-typed records with automatic disjointness proofs and typed HTML/SQL, native server + JS client; cannot inspect names ([Ur/Web](../urweb/overview.md)) |
| TypeScript | mapped/conditional/template types evaluated directly by the checker, unsound by design ([TypeScript type system](../typescript-effect/type-system.md)) |

## What to take (as options)

| Idea | Why it is interesting | Cost recorded |
| --- | --- | --- |
| One row kind for records, variants, effect sets, capability sets | one mechanism, one set of solver relations; IAM-like capability rows and UI slots fall out | inference and error-message cost scales with row size |
| Solver-built row relations with fundeps in every direction (`Union`, `Cons`, `Lacks`, `Nub`, `RowToList`) | the minimum toolkit users actually need for mapped types | results only reachable through constraints |
| Inspectable type-level strings and integers | key remapping, URL templates, HTML templates checked at compile time | relational encoding is slow per character |
| Codecs both ways: from types (`simple-json`) and as values (`codec-argonaut`) | shows the trade-off between coherence and round-trip by construction | neither proves round-trip |
| A versioned, documented core IR (CoreFn JSON) | five independent backends with no compiler changes | untyped, so backends re-derive invariants |
| Roles + `Coercible` | zero-cost newtypes without breaking abstraction | one more concept for users |
| No orphans, instance chains instead of overlap | global coherence of instances | some instances need newtypes or must live in awkward modules |
| Immutable registry with SRI hashes and daily curated package sets | reproducible builds for a small ecosystem | package-level, not definition-level, addressing |

## What to leave (as options)

| Choice | Why it may not fit |
| --- | --- |
| JS value model as the semantics (`Int` wraps at 32 bits, UTF-16 `String` with lone surrogates, `__proto__` labels) | exactly the problems in [design §1.1](../../design.md#11-javascripts-value-model) |
| Phantom effect rows without handlers | removed by PureScript itself after four years ([effects §2](effects.md#2-the-eff-row-and-why-it-was-removed)) |
| No dependent types, no totality checking | no path to the verification goals |
| No macros, no reflection, no closure serialisation | every DSL becomes a type-level parser or an external generator; closures cannot cross stages |
| Untracked `Effect` | nothing in the type of `main` describes what it does, so permissions cannot be inferred |
| Dictionary passing left to an optional optimiser | type-level programs cost memory and time at run time |

## Questions it raises

1. **Can mapped types be *named*?** PureScript's mapped types are relations whose outputs appear only in constraints. In a dependent language they can be total functions on a row type (`map Maybe r`). Is a row a data type, a kind, or both?
2. **What makes an effect row worth having?** PureScript's experience says: handlers and per-label semantics. Alchemy's answer could be "each label is a capability that IAM is derived from". Is that operational meaning enough to avoid the `Eff` fate?
3. **Duplicate labels.** They exist for effect rows (`Run`). Are they wanted in records, or only in effect rows?
4. **Type-level text.** Payload and Deku parse strings one character per constraint. Should type-level strings be ordinary values in types (dependent `String`), with a normaliser instead of instance search?
5. **Typed HTML: attribute rows are easy; content models and exact trees are not.** Is the exact literal tree type ([design §1.6](../../design.md#16-additional-requirements-from-the-design-discussion)) affordable when Halogen's per-element rows already cost compile time?
6. **IR as the interop surface.** CoreFn made alternate backends cheap. Should the new language's core calculus be published and versioned the same way, with types kept?

## Pages

- [assessment.md](assessment.md): this page
- [type-system.md](type-system.md): values and their JS representations, numbers and text, ADTs and `Partial`, literal types (type level only), kinds/polykinds/VTA, rows and the row solvers, type classes (fundeps, instance chains, `Coercible`/roles, deriving), no dependent types, soundness holes
- [metaprogramming.md](metaprogramming.md): fundeps as functions, `RowToList`, instance chains, `Symbol`/`Int` programming (Payload, Deku), custom errors, TypeScript mapped types translated (`Partial`, `Pick`, `Omit`, remapping, filtering, routes, JSON codecs, printf, `Variant`), generics and deriving, optimiser output, pain points, reflection, scorecard
- [effects.md](effects.md): `Effect` as thunks, the removed `Eff` row and why, `Aff` (fibers, cancellation, `bracket`, parallelism), `Run` (algebraic effects on `Variant` functors, multi-shot), mtl capabilities, errors, `ST`
- [runtime.md](runtime.md): pipeline and CoreFn, dictionaries, data representation, currying, strictness and lazy recursive bindings, `purs-backend-es`, alternative backends, ES modules, FFI, TypeScript interop, serialisation, performance evidence
- [verification.md](verification.md): parametricity, `Partial`, roles, laws as documentation, QuickCheck and law checks, what is absent
- [tooling.md](tooling.md): `purs`, incremental builds without early cutoff, Spago 1.x, the registry and package sets, Pursuit type search, IDE/LSP, `purs-tidy`, release cadence and project health
- [memory.md](memory.md): host GC, copy-on-update records, `Record.Builder`, `ST` regions, closures, resources via `bracket`, the six Rosetta tasks

## Sources

- Compiler repository `purescript/purescript` (`master` at 2026-11-15): `README.md`, `CHANGELOG.md` (all releases 0.5–0.15.17), `VERSIONING_POLICY.md`, source files cited on each page. https://github.com/purescript/purescript
- npm registry metadata for `purescript` and related tools (release dates and dist-tags, fetched 2026-12-20). https://registry.npmjs.org/purescript
- Discourse announcement "PureScript 0.15.17" and package-set release tags (via search results, 2026-12-20). https://discourse.purescript.org/t/purescript-0-15-17/6249 ; https://github.com/purescript/package-sets/releases
- Documentation repository, read in full except the historical pre-0.5 changelog and most of the 130 error pages (read: EscapedSkolem, NoInstanceFound, TypesDoNotUnify, PropertyIsMissing, AdditionalProperty, PossiblyInfiniteInstance). https://github.com/purescript/documentation
- PureScript by Example, community edition (`purescript-contrib/purescript-book`), chapters 1, 3–6, 8–11, 13, 14 read; 2, 7, 12 skimmed. https://book.purescript.org/
- Halogen guide (`docs/guide/01`–`05`) and `CHANGELOG.md`. https://github.com/purescript-halogen/purescript-halogen
- `purescript-react-basic-dom` (`React/Basic/DOM/Generated.purs`). https://github.com/purescript-react/purescript-react-basic-dom
- `purescript-deku` README and `deku-core` sources. https://github.com/mikesol/purescript-deku
- `purescript-payload` README and `Internal/UrlParsing.purs`. https://github.com/hoodunit/purescript-payload
- Compiler issue #3080 and PureScript-Resources "Why did PureScript go from Eff to Effect?". https://github.com/purescript/purescript/issues/3080 ; https://purescript-resources.readthedocs.io/en/latest/eff-to-effect.html
- Library repositories listed on each page (record, typelevel-prelude, heterogeneous, variant, run, aff, effect, st, arrays, simple-json, codec-argonaut, routing-duplex, record-extra, backend-optimizer, spago, registry-dev, purs-tidy, quickcheck-laws, node-fs, nullable). All cloned shallow, read-only, 2026-12-20.
- Background papers (lineage only): Leijen 2005 "Extensible records with scoped labels"; Gaster & Jones 1996; Leijen 2014 "Koka: Programming with Row Polymorphic Effect Types".

**Not verified:** the exact current state of compiler issue #29 (TypeScript declarations); whether `purescript-native`'s C++ runtime uses reference counting; Pursuit's live package pages (blocked by a bot challenge); `purescript-checked-exceptions` signatures; neighbour-language claims in the table above (general knowledge); claims marked as reported numbers on [metaprogramming §6](metaprogramming.md#6-what-is-pleasant-what-is-painful).
