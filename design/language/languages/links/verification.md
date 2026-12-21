# Links: verification

Links has no prover, no contracts, no assertions about values in types, and no mechanised connection between its implementation and its theory. What it has is a long series of **core calculi with paper proofs** that each Links feature was modelled on before or after it was built: CoreLinks (rows, effects, database queries), the RPC calculus (client/server calls), FST and EGV (session types, deadlock freedom, exceptions), λρ_eff (handlers, with an abstract machine proved to match the semantics), `F°eff` (control-flow linearity), FreezeML (first-class polymorphism), and the query normalisation theorems. The static guarantees users get are type soundness modulo the holes on [type-system §13](type-system.md#13-soundness-and-known-holes), SQL translatability for tame flat queries, and protocol fidelity for session-typed channels (with control-flow linearity enabled). The evidence that the implementation matches is a test suite of about 1,400 cases. Back to [overview](overview.md).

Version read: Links `master` at `7100e28` (2025-06-20); `eio` branch (2026-12-13). Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not compiled.

---

## 1. What the types guarantee

| Guarantee | Scope | Source of the claim |
| --- | --- | --- |
| Well-typed programs do not go wrong | The type system's intent; broken by the holes listed on [type-system §13](type-system.md#13-soundness-and-known-holes) | 2006 paper ("if a program passes the compiler, you can be certain that it doesn't have any type errors (modulo any bugs in the compiler!)", quick-help) |
| A tame query of flat relation type becomes exactly one SQL query | `query`, `<--` comprehensions | Cooper 2009; Lindley & Cheney 2012; Cheney, Lindley, Wadler 2013 (theorem) |
| Nested query results become a fixed number of SQL queries | `query nested` | Cheney, Lindley, Wadler 2014 (shredding) |
| A session-typed endpoint follows its protocol and is used exactly once | Channels; multi-shot handlers only with `--track-control-flow-linearity` | Lindley & Morris 2017; Tang et al. 2024 |
| A message sent to a process has its mailbox type | `spawn`, `!`, `receive` | Cooper et al. 2006 §5 (translation into λ(fut)) |
| `l:name` variables are in scope in their form's handlers | XML forms | Cooper et al. 2006 §2.1 |
| Table writes only touch writable fields; inserts include needed fields | `insert`, `update` | Table types `TableHandle(r, w, n)` |

Nothing in the language states or checks a property of a value (a range, an invariant, a postcondition).

## 2. The calculi and their theorems

| Calculus | Paper | What is proved |
| --- | --- | --- |
| Typed message passing | FMCO 2006 §5 | "The transformation respects typing judgements" into λ(fut), so well-typed programs "do not go wrong" by results for λ(fut) |
| SQL rewrite rules | FMCO 2006 §4 | "The database rewrite rules are strongly normalising and confluent" (Proposition 1, by a size measure) |
| CoreLinks | TLDI 2012 | Call-by-value System F with rows, effect rows and subkinding; query normalisation to SQL for tame flat queries |
| T-LINQ | ICFP 2013 | "Every quoted term of flat type can be normalised to a term that is isomorphic to a single SQL query" (Scylla and Charybdis theorem) |
| Eff ↔ Quot | PEPM 2014 | Effects (Links) and quotation (LINQ) are equally expressive, by translations both ways |
| Higher-order relational queries | "Strongly Normalizing Higher-Order Relational Queries", FSCD 2020 | Strong normalisation, per the title (listed on the project site; not read) |
| RPC calculus; typed and polymorphic RPC calculi | PPDP 2009; SCP 2020; PPDP 2021 | Slicing compilation correctness; type soundness and correctness of monomorphisation |
| λρ_eff | TyDe 2016 | Small-step semantics for row-typed handlers and "a strong correspondence proof between the small-step and abstract machine semantics" |
| CPS for handlers | FSCD 2017, JFP 2020 | Correctness of the CPS translations used by the JavaScript backend |
| FST | Lindley & Morris 2017 | "FST, like GV but unlike LAST, is deadlock-free, deterministic, and terminating"; with recursion still deadlock-free; with access points only subject reduction and weak progress |
| EGV | POPL 2019 | Exceptions over asynchronous session channels; per later papers citing it, well-typed EGV programs are deadlock-free for tree-shaped configurations |
| `F°eff` | POPL 2024 | Syntactic type soundness and "a semantic linear safety property": no linear value is discarded or duplicated |
| FreezeML | PLDI 2020 | Sound and complete inference for first-class polymorphism (not read) |

All of these are pen-and-paper as far as the papers I read state; I found no proof-assistant development tied to Links' implementation. The POPL 2024 artifact (Zenodo 10120126) is the modified Links implementation, not a mechanisation.

## 3. Where the implementation departs from the theory

| Theory | Implementation |
| --- | --- |
| The RPC calculi type locations | Links treats them as run-time hints (Choi et al. 2020: "in Links, location attributes are hints that are used at run-time rather than part of the type") |
| `F°eff` makes multi-shot handlers safe for linear values | Implemented, but behind `--track-control-flow-linearity`, off by default |
| `Q°eff` infers control-flow linearity with qualified types | Not implemented |
| FST's linear types have principal types via annotations | Links defaults to unlimited and is incomplete ("at the cost of some completeness", Lindley & Morris 2017 §1.5.2) |
| Tame code terminates (queries inline everything) | `unsafe sig` lets a recursive function be typed tame; the prelude uses it for `map` and `concatMap` (`prelude.links`) |
| Serialised values are values of their type | Decoded from client-supplied JSON and OCaml `Marshal` without checks ([tiers §4.2](tiers.md#42-security-implications)) |

**(real, `tests/annotations.tests`)**

```links
Unsafe type annotations on recursive functions
unsafe sig f : (String) -> () fun f(x) { f(x) } f
stdout : fun : (String) -> ()
```

The recursive `f` would infer a `wild` (`~>`) arrow; `unsafe sig` accepts the tame `->` the programmer wrote.

## 4. Internal checking

Two compiler-internal checks catch implementation bugs rather than user bugs: `IrCheck` type-checks the IR after lowering (`core/irCheck.ml`), and a test configuration re-runs the type checker after the post-typing desugaring passes, which 0.9 made type-preserving (`tests/recheck_frontend_transformations.tests`, CHANGES.md 0.9).

## 5. Testing as evidence

The test harness runs Links expressions and files against expected stdout, stderr (as regexes) and exit codes. **(real, `tests/sessions.tests`)**

```
Non-linear use of linear function
sig h : ((a::Any) -e-@ a::Any, a::Any) -e-> a::Any fun h(f, x) {f(f(x))}
stderr : @..*
exit : 1
```

Many negative tests match only "some error" (`@..*`) or "Type error", so they do not pin which error is reported. On the `eio` branch, "`make tests` (1,381 passed, 22 ignored)", plus database suites per driver, native OCaml scheduler tests and a Chromium test of page discard (`HANDOVER.md`, Step 5). There is no property-based testing or fuzzing in the repository that I found.

## 6. Options this suggests

| Option | Evidence | Cost |
| --- | --- | --- |
| Design each feature as a small calculus with a proof, then implement | Links did this for a dozen features | The gap between calculus and implementation is real (locations, CFL default, `unsafe sig`) and nothing checks it |
| Prove a target-translation theorem (normal forms are one SQL query) | Users get a static "this will be one query" guarantee | The proof constrains the language (no recursion in queries) |
| Ship a soundness fix behind a flag | Compatibility with existing session programs | Two years later the default is still unsound |
| Mechanise the core and test the implementation against it | Not done in Links | Proof-assistant effort; the missing piece in Links' story |

## Sources

- Source (`master` at `7100e28`): `prelude.links` (`unsafe sig`), `tests/annotations.tests`, `tests/sessions.tests`, `tests/recheck_frontend_transformations.tests`, `core/irCheck.ml` (existence), `core/basicsettings.ml`, `CHANGES.md`; `eio` branch `HANDOVER.md`.
- Papers: FMCO 2006 (§4–§5) https://www.cl.cam.ac.uk/~jdy22/papers/links.pdf; TLDI 2012 https://homepages.inf.ed.ac.uk/slindley/papers/corelinks.pdf; ICFP 2013 https://homepages.inf.ed.ac.uk/slindley/papers/practical-theory-of-linq.pdf (§5.3); PEPM 2014 https://www.pure.ed.ac.uk/ws/files/12559505/Cheney_Lindley_et_al_2014_Effective_Quotation.pdf (abstract); TyDe 2016 https://homepages.inf.ed.ac.uk/slindley/papers/links-effect.pdf (abstract); FSCD 2017 https://homepages.inf.ed.ac.uk/slindley/papers/handlers-cps.pdf (abstract); Lindley & Morris 2017 https://homepages.inf.ed.ac.uk/slindley/papers/fst.pdf (§1.1, §1.5); POPL 2019 https://homepages.inf.ed.ac.uk/slindley/papers/zap.pdf; Choi et al. 2020 https://arxiv.org/abs/1910.10988 (abstract, introduction); POPL 2024 https://arxiv.org/abs/2307.09383 (abstract, §1).
- POPL 2024 artifact: https://zenodo.org/records/10120126 (description only).
- Project publication list: https://links-lang.org/ (FSCD 2020, FreezeML titles).
