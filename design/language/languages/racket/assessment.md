# Racket: assessment

The research assessment: status, what to take and leave, open questions, sources. For the code-first tour see [overview](overview.md); for the syntax see [syntax](syntax.md).

| | |
| --- | --- |
| What | A language-oriented programming language: a Scheme descendant whose macro system, module system and `#lang` protocol let any module define its own syntax and semantics. Typed Racket, Rosette, Rhombus, Scribble and the teaching languages are all languages built this way |
| Version read | Racket 9.3 (released 2026-08-13; still the current release on [download.racket-lang.org](https://download.racket-lang.org/) on 2026-12-20); Rhombus 1.1 (2026-08-17); Rosette 4 |
| Who | PLT: Matthew Flatt (Utah), Robby Findler (Northwestern), Matthias Felleisen (Northeastern), Sam Tobin-Hochstadt (Indiana), and many contributors; the Racket Programming Language Foundation |
| History | Started 1995 as PLT Scheme (MzScheme interpreter + GUI toolkit, to host the DrScheme teaching IDE); renamed Racket in 2010; macro expander rewritten in Racket and set-of-scopes hygiene in 2016 (v6.3); Racket CS on Chez Scheme default since 8.0 and the only distributed build since August 2025; parallel threads in 9.0 (Nov 2025) |
| Related | [design](../../design.md), [concepts](../../concepts.md), [perspectives/metaprogramming](../../perspectives/metaprogramming.md) |

Racket is in this study as the reference for metaprogramming. Its macros are hygienic by construction (identifiers carry *sets of scopes*), compile-time code runs at separate *phases* with separate module instances so compilation is reproducible, and a module's `#lang` line selects both its parser and its initial bindings, so a language is a library that other modules import. On top of that machinery sit a sound gradual type system with occurrence typing (Typed Racket), a solver-aided language that turns interpreters into verifiers (Rosette), and a conventional-syntax language with the same macro power (Rhombus). The runtime offers delimited, multi-shot continuations and hierarchical resource control (custodians), compiled through Chez Scheme to machine code.

Snippets are **(real)** when copied or lightly abridged from a cited source and **(sketch)** when written for these pages and not run.

---

## Current status (2026-12-20)

| Item | Status |
| --- | --- |
| Racket | 9.3 (Aug 2026): Markdown docs from `raco setup`, `#lang` teaching languages at parity, `define-runtime-lib`, faster background Check Syntax. 9.2 (May 2026): `match` non-linear-pattern fix and Typed Racket `asin`/`acos` soundness fix (both may break code), Unicode 17, internal "ffi2". 9.1 (Feb 2026): per-language-family docs, curved Check Syntax arrows. 9.0 (Nov 2025): parallel threads |
| Implementations | Racket CS (Chez Scheme) is the only distributed build; Racket BC maintained |
| Rhombus | 1.0 (2026-06-22), 1.1 (2026-08-17) |
| Security | Infrastructure compromise announced 2026-10-13: a snapshot build machine ran a crypto miner; no installers or catalogs changed; signing keys rotated ([tooling](tooling.md#the-2026-infrastructure-compromise)) |
| Community | RacketCon 2026 (Oakland, Oct 3–4); Discourse and Discord |

---

## One representative program

A macro and its use, from the front page. `time-it` is exported like a function but receives its argument unevaluated, as syntax. **(real, racket-lang.org)**

```racket
#lang racket
(provide time-it)
(require (for-syntax syntax/parse))
(define-syntax (time-it stx)
  (syntax-parse stx
    [(_ task)
     #'(thunk-time-it (λ () task))]))
(define (thunk-time-it task)
  (define before (cim))
  (define answer (task))
  (define delta  (- (cim) before))
  (printf "time: ~a ms\n" delta)
  answer)
(define cim current-inexact-milliseconds)
```

`(require (for-syntax syntax/parse))` imports a library at *phase 1*, the compile time of this module, because the macro's body runs in the compiler; `#'(...)` is a syntax template whose `thunk-time-it` refers to this module's definition wherever the macro is used.

---

## Core ideas

### 1. Macros are compiler extensions with hygiene by sets of scopes

Every binding form and macro use adds a fresh scope; a reference resolves to the binding whose scope set is the largest subset of its own. → [metaprogramming §5](metaprogramming.md#5-hygiene-from-first-principles-sets-of-scopes)

```racket
(define-syntax-rule (swap x y) (let ([tmp x]) (set! x y) (set! y tmp)))
(let ([tmp 5] [other 6]) (swap tmp other) (list tmp other))   ; '(6 5)
```

### 2. Phases separate compile time from run time, per module instance

A module used at compile time is instantiated afresh for each module expansion, and compile-time effects are discarded: the *separate compilation guarantee*. **(real, Guide §16.2.5)** → [metaprogramming §6](metaprogramming.md#6-the-phase-tower)

```racket
(require (for-syntax "utils.rkt"))   ; utils.rkt's run-time code, shifted to phase 1
```

### 3. `#lang`: a language is a library

The module language supplies every initial binding, including the implicit `#%module-begin`, `#%app` and `#%datum`; a reader can parse any text. → [metaprogramming §7](metaprogramming.md#7-languages-lang-readers-and-interposition-points)

```racket
(provide (rename-out [1-arg-app #%app] [no-literals #%datum]))   ; redefine application and literals
```

### 4. `syntax-parse`: grammars with generated error messages

Syntax classes name grammar categories; the matcher reports the failure that made the most progress. → [metaprogramming §2.6](metaprogramming.md#26-syntax-parse-syntax-classes-and-generated-error-messages)

```text
mylet: expected binding pair
  at: a
  in: (mylet (a 1) (+ a 2))
```

### 5. Contracts with blame, and sound gradual typing

Higher-order contracts check values at module boundaries and name the guilty party; Typed Racket uses them to interoperate soundly with untyped code, at a measured cost. **(sketch, abridged from Guide §7.3.6)** → [type-system](type-system.md)

```racket
(provide (contract-out [withdraw (->i ([acc account?] [amt (acc) (<=/c (balance acc))]) [r account?])]))
```

### 6. Occurrence typing

Predicates carry propositions that narrow types in branches, the design TypeScript's narrowing descends from. → [type-system §4.2](type-system.md#42-occurrence-typing)

```racket
> string?
- : (-> Any Boolean : String)
```

### 7. Delimited, multi-shot continuations in a production runtime

Prompts with tags, composable continuations, continuation marks and `dynamic-wind`; exceptions and parameters are defined on top. → [effects](effects.md)

```racket
> (saved-k (saved-k 0))
6
```

### 8. Custodians: kill everything below

A tree of owners for threads, ports, sockets and places, with per-owner memory limits. → [effects §7](effects.md#7-custodians-hierarchical-resource-management)

### 9. Solver-aided programming by lifting interpreters

Rosette runs an interpreter on symbolic inputs and hands the resulting formula to an SMT solver: write a DSL's interpreter, get its verifier and synthesizer. → [rosette](rosette.md)

```racket
> (verify (check-mid bvmid l h))
(model [l (bv #x394f0402 32)] [h (bv #x529e7c00 32)])
```

### 10. Macros without parentheses

Rhombus keeps all of the above with infix syntax: a shrubbery reader, extensible precedence parsing during expansion, binding spaces, static information. → [rhombus](rhombus.md)

```rhombus
macro '$left no_fail':
  'try:
     $left
     ~catch _: #false'
```

---

## Options to take

| Option | Page |
| --- | --- |
| Hygiene by sets of scopes; binding spaces as interned scopes | [metaprogramming §5](metaprogramming.md#5-hygiene-from-first-principles-sets-of-scopes) |
| Stage separation by module instances per phase, with compile-time internal effects discarded; explicit phase-shifting imports | [metaprogramming §6](metaprogramming.md#6-the-phase-tower) |
| A fixed `#lang` protocol with interposition points; whole-module passes through `#%module-begin` | [metaprogramming §7](metaprogramming.md#7-languages-lang-readers-and-interposition-points) |
| Static bindings as compile-time reflection on declarations | [metaprogramming §10](metaprogramming.md#10-compile-time-reflection-on-declarations) |
| Typing rules written as macros, axioms marked and listed | [metaprogramming §9](metaprogramming.md#9-turnstile-type-checking-as-macro-expansion) |
| Occurrence typing with user-declared propositions; blame at every run-time trust boundary; Deep/Shallow enforcement choice | [type-system](type-system.md#options-this-suggests) |
| Multi-shot delimited continuations as the control primitive; continuation marks for dynamic context; custodians for ownership | [effects](effects.md#options-this-suggests) |
| A verifier that is the language's interpreter run on symbolic values (Rosette's SVM), with a profiler for symbolic cost | [rosette §8.3](rosette.md#83-options-rosettes-design-suggests) |
| Closures shipped as (code identity, captured data) via defunctionalization, refusing dynamic context and mutable store | [runtime §6](runtime.md#6-serializable-closures-and-continuations) |
| A readable grouping layer plus macro-extensible infix parsing | [rhombus](rhombus.md#options-this-suggests) |
| Tools driven by binding provenance kept through macro expansion | [tooling](tooling.md#options-this-suggests) |

## Options to leave

| Racket choice | Why it may not fit the goals in [design.md](../../design.md) |
| --- | --- |
| Untyped core; types as an optional sister language | The goals want sound dependent types everywhere ([§6.1](../../design.md#61-refinements-and-dependent-types)); Typed Racket's refinements are experimental and linear-arithmetic only |
| Run-time enforcement at boundaries as the main soundness mechanism | Measured costs up to 105x in 2016 configurations ([type-system §6.2](type-system.md#62-the-measured-cost)) |
| Arbitrary, unbounded, I/O-capable compile-time code | Hermetic, cacheable compile time is a requirement ([§8](../../design.md#8-stages)); Racket isolates internal effects only |
| Mutable data, identity (`eq?`) and multiple equalities | [§1.1](../../design.md#11-javascripts-value-model) asks for no observable identity and one canonical form |
| Trust in macros and in the SMT solver; no kernel | [§9.2](../../design.md#92-trust) asks for a small kernel and recorded trust |
| Tracing GC and no ownership types | Native code without a GC is preferred ([§12](../../design.md#12-memory-model)) |
| Closure serialization by syntactic position, valid only for unchanged code | Content-addressed identity is a goal ([§13.1](../../design.md#131-identity)) |
| No maintained JavaScript target | A JS target is required |

## Questions this raises

1. **Stages.** Racket's phases isolate compile time within one build. Is the deploy stage a phase the compiler runs and isolates (Racket-style instances, discarded internal effects), or a separate program the compiler emits (Wing's preflight)? ([metaprogramming §6.7](metaprogramming.md#67-compared-with-scala-3-zig-lean-and-wing), [open question 13](../../design.md#open-question-13-implicit-or-explicit-stages))
2. **Native constructs or libraries.** Racket shows that classes, pattern matching, a type system and a solver-aided DSL can be libraries. Is `resource`, `aggregate` or JSX built into the compiler, or a `#lang`-style library with interposition points? ([open question 15](../../design.md#open-question-15-native-constructs-or-libraries))
3. **Kernel vs macros.** Turnstile+ checks dependent types *during* macro expansion with no independent kernel. Can a typing-rules-as-macros front end coexist with a small kernel that re-checks elaborated terms?
4. **Continuations.** Racket proves multi-shot delimited continuations are viable in production, and shows the costs (re-entry semantics, capture cost, serialization by whole-program transformation). Is that the right default, or one-shot with multi-shot only in the verifier? ([open question 11](../../design.md#open-question-11-continuations))
5. **Verifier architecture.** Should the verifier be the language's own interpreter run on symbolic values (Rosette), replacing hand-written semantics in `crates/symbolic`? ([rosette §8](rosette.md#8-rosette-and-this-projects-verifier))
6. **Surface syntax.** Rhombus shows macros do not require parentheses. Does the new language adopt a two-layer syntax (fixed grouping + extensible precedence)? ([open question 5](../../design.md#open-question-5-surface-syntax))

---

## Pages

- [assessment.md](assessment.md): this page; [overview.md](overview.md) is the code-first tour and [syntax.md](syntax.md) the syntax reference
- [type-system.md](type-system.md): tagged values, immutability defaults, structs, numbers, contracts (blame, `->i`, parametric and existential), Typed Racket (occurrence typing, unions, singletons, experimental refinements and dependent functions, row-polymorphic classes), Rhombus static information, Deep/Shallow/Optional and their measured costs, soundness holes
- [metaprogramming.md](metaprogramming.md): `define-syntax-rule` → `syntax-case` → `syntax-parse`, syntax objects, run-time code as data and `eval`, hygiene by sets of scopes, the phase tower and the separate compilation guarantee (vs Scala, Zig, Lean, Wing), `#lang` and interposition points, a typed `#lang` end to end, Turnstile and dependent types as macros, compile-time reflection on declarations, derivation, DSLs, debugging, scorecard
- [effects.md](effects.md): prompts, composable/full/escape continuations, `racket/control`, `dynamic-wind`, barriers, continuation marks, handlers as a library, exceptions, parameters, custodians, threads, Concurrent ML events, futures, places, parallel threads, wills
- [runtime.md](runtime.md): expander → linklets → schemify → Chez Scheme, CS vs BC, optimizations, performance evidence, targets (RacketScript), serializable closures and stateless servlets, FFI
- [verification.md](verification.md): contracts as evidence, Typed Racket soundness, Redex, Rosette, proofs as macros, testing
- [tooling.md](tooling.md): `raco`, packages, DrRacket Check Syntax, racket-langserver, Scribble, stability policy, the 2026 compromise
- [memory.md](memory.md): Chez's generational GC, immediates and boxing, closures, cycles and `shared`, weak boxes/ephemerons/wills, custodian accounting, continuations and the stack, places, unsafe ops and `malloc` modes, six Rosetta tasks
- [rosette.md](rosette.md) (extra): symbolic values, `verify`/`synthesize`/`solve`/`optimize`, the symbolic virtual machine and symbolic unions, theories and finitization, SymPro, Serval, options for `crates/symbolic`
- [rhombus.md](rhombus.md) (extra): shrubbery notation, enforestation, binding spaces, static information, status

## Sources

Per-page Sources sections list what was read for each page and to what extent. Primary sources for this folder, all fetched 2026-12-20:

- [racket-lang.org](https://racket-lang.org/), [download.racket-lang.org](https://download.racket-lang.org/), [blog.racket-lang.org](https://blog.racket-lang.org/) (index, release notes 8.17–9.3, Rhombus 1.0 and 1.1, parallel threads, infrastructure compromise).
- The Racket Guide (chapters 5–8, 10, 12, 14–21, 23), the Racket Reference (§1 language model, contracts, continuations, concurrency, memory, macros, custodians, inspectors), syntax/parse, the Typed Racket Guide (all pages) and selected Reference chapters, the Turnstile documentation, the Rosette Guide, the Rhombus Guide, Redex and web-server documentation, all at [docs.racket-lang.org](https://docs.racket-lang.org/).
- Chez Scheme 10 User's Guide (storage management, control).
- Papers (extent per page): Flatt ICFP 2002; Flatt POPL 2016; Flatt, Culpepper, Darais, Findler JFP 2012; Tobin-Hochstadt et al. PLDI 2011; Culpepper and Felleisen ICFP 2010; Chang, Knauth, Greenman POPL 2017; Chang, Ballantyne, Turner, Bowman POPL 2020; Felleisen et al. CACM 2018; Flatt et al. ICFP 2019; Findler and Felleisen ICFP 2002; Takikawa et al. POPL 2016; Greenman PLDI 2022; Flatt et al. OOPSLA 2023 (Rhombus); Torlak and Bodík Onward! 2013 and PLDI 2014; Bornholt and Torlak OOPSLA 2018; Nelson et al. SOSP 2019.

Not read or not verified: the full Racket Reference (only the chapters listed on each page); *Macros that Work Together* beyond its introduction; McCarthy's ICFP 2009 and OOPSLA 2010 papers (described from the web-server documentation); *How to Evaluate the Performance of Gradual Type Systems* (JFP 2019) and later gradual-typing optimizations; Ocelot; Rhombus's reference manual; no Racket, Rosette or Rhombus code was run.
