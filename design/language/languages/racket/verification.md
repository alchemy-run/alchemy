# Racket: verification

Racket has no proof kernel. Its evidence comes in four forms: *contracts with blame* (run-time checks that say which component broke a promise), *Typed Racket's soundness* (enforced at typed/untyped boundaries by those same contracts), *Redex* (executable language semantics with random testing), and *Rosette* (bounded verification and synthesis by symbolic evaluation and SMT). Research systems built on Racket go further (Turnstile+'s Cur proof assistant, Serval's verifiers for systems code), but they are not part of the standard distribution's guarantees. Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not run.

---

## 1. What Racket can claim

| Evidence | Strength | Scope |
| --- | --- | --- |
| Safe primitives | Every safe operation checks its arguments; no undefined behavior without `unsafe` or the FFI | Whole language |
| Contracts | A violation is detected when the offending value is *used*, with the blamed party named | Values crossing contract boundaries |
| Typed Racket (Deep) | Type soundness plus "complete monitoring" across typed/untyped boundaries (PLDI 2022) | Typed modules and the values they exchange |
| Rosette `verify` returning `(unsat)` | No assertion fails for any input, *within the finitization bounds* | Code in the lifted subset |
| Redex `redex-check` | No counterexample in N random attempts | A model, not the implementation |
| Turnstile+ `print-assumptions` | Lists axioms a term relies on | Research prototypes |

---

## 2. Contracts as run-time evidence

A contract violation is a *verdict with an author*: the message says which module promised what, what was produced, and whom to blame, "assuming the contract is correct" ([type-system §3.2](type-system.md#32-blame)). Findler and Felleisen's λCON calculus established that higher-order contract monitoring is well defined and that blame goes to the right party (*Contracts for Higher-Order Functions*, ICFP 2002). The practical points for verification:

| Property | Consequence |
| --- | --- |
| Checks happen at boundaries | An internal bug is found only when it crosses one |
| Higher-order checks are delayed | A bad function argument is caught when the function is called, not when it is passed |
| Dependent contracts (`->i`) can state functional properties | `withdraw`'s result balance ≥ old balance − amount ([type-system §3.3](type-system.md#33-dependent-contracts)) |
| Contracts generate data | `contract-random-generate` and `contract-exercise` build values from flat contracts and call contracted functions with them (Reference, "Random generation") |

So contracts double as specifications for property tests. They cannot establish that a property holds for all inputs.

---

## 3. Typed Racket soundness

Deep Typed Racket guarantees that a typed module never sees a value that violates its types; untyped code is checked at the boundary. Greenman's PLDI 2022 paper proves type soundness and *complete monitoring* (every boundary crossing is checked) for Deep types, and first-order type soundness for Shallow types, in one mixed language. Holes come from wrong base-type environments: Racket 9.2 corrected `asin`/`acos`, whose types "allowed unsound results" ([type-system §7](type-system.md#7-soundness-and-known-holes)). The refinement extension (`#:with-refinements`) adds a linear-integer-arithmetic decision procedure inside the type checker, so some bounds checks are proved statically; it is experimental.

---

## 4. Redex: executable semantics

PLT Redex is "a domain-specific language for specifying reduction semantics, plus a suite of tools for working with the semantics" (Findler, Klein, Fetscher, Felleisen). A user writes a grammar, metafunctions, judgment forms and reduction relations; Redex runs them, renders traces and typesets them for papers. Its random testing checks properties against generated terms. **(real, Redex reference, Testing)**

```racket
> (redex-check
   empty-lang
   ((number_1 ...)
    (number_2 ...))
   (equal? (reverse (append (term (number_1 ...))
                            (term (number_2 ...))))
           (append (reverse (term (number_1 ...)))
                   (reverse (term (number_2 ...))))))
redex-check: counterexample found after 11 attempts:
((+inf.0) (0))
```

Generation can be ad hoc random, in-order enumeration, uniform-at-random over an enumeration, or "satisfying" a judgment form or metafunction (`#:satisfying`), which generates only well-typed terms. Redex also ships a benchmark suite of buggy models for evaluating random testers. For a language project, Redex is the tool for checking a calculus before implementing it; it does not prove anything about the model or connect it to an implementation.

---

## 5. Rosette

Bounded verification, synthesis and angelic execution by lifting interpreters; Serval used it to verify CertiKOS and Komodo ports and found 18 bugs in Keystone and Linux BPF JITs. Full treatment: [rosette](rosette.md).

---

## 6. Research: proofs as macros

Turnstile+ builds dependently typed languages and the Cur proof assistant (inductive types, tactics, termination checking) as Racket libraries. Trust is managed by convention and macros: axioms are tagged and listed by `print-assumptions`, a Z3-checked axiom form exists, and a `require/report` can refuse imports not written in the trusted core ([metaprogramming §9.3](metaprogramming.md#93-dependent-types-as-macros)). There is no separate kernel that re-checks terms.

---

## 7. Testing

`rackunit` is the standard unit-testing library; `raco test` runs `test` submodules (`module+ test`), which compile with the module but load only when tested. Property-based testing exists as packages (QuickCheck-style libraries; none read for this page). Contracts' random generators and Redex's `redex-check` cover generated-input testing in the distribution.

---

## Options this suggests

| Option | From | Cost |
| --- | --- | --- |
| Blame as the verdict format for every check that runs at run time (`extern` contracts, deserialized values, unproved refinements) | §2 | Wrappers on higher-order values |
| Contracts and refinements that double as generators for `Sampled` verdicts ([design.md §3](../../design.md#3-principles)) | §2, §4 | Generators exist only for flat contracts |
| A Redex-like executable spec of the core calculus, randomly tested against the implementation | §4 | A second semantics to maintain unless the spec *is* the implementation |
| Mark axioms and solver results in terms and list them per theorem | §6 | Only meaningful if imports cannot bypass the marking |

## Sources

All fetched 2026-12-20.

- [Redex documentation](https://docs.racket-lang.org/redex/index.html) (index, tutorial table of contents), [Redex testing reference](https://docs.racket-lang.org/redex/Testing.html) (`redex-check` section read).
- Findler and Felleisen, *Contracts for Higher-Order Functions*, ICFP 2002, [PDF](https://www2.ccs.neu.edu/racket/pubs/icfp2002-ff.pdf).
- Greenman, *Deep and Shallow Types for Gradual Languages*, PLDI 2022, [PDF](https://users.cs.utah.edu/~blg/publications/apples-to-apples/g-pldi-2022.pdf).
- Chang et al., *Dependent Type Systems as Macros*, POPL 2020, [PDF](https://www.ccs.neu.edu/home/stchang/pubs/cbtb-popl2020.pdf) §4.5.
- Racket Reference, [8 Contracts](https://docs.racket-lang.org/reference/contracts.html) ("Random generation" section skimmed); [Typed Racket Reference §15](https://docs.racket-lang.org/ts-reference/Experimental_Features.html); [Racket v9.2 notes](https://blog.racket-lang.org/2026/05/racket-v9-2.html).
- Rosette and Serval sources: see [rosette](rosette.md#sources).

Not read: rackunit's manual; third-party property-testing packages; Redex's long tutorial.
