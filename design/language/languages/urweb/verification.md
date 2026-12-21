# Ur/Web: verification

Ur/Web has no proofs in the language: no theorem statements, no contracts, no refinement types, no proof terms (even disjointness proofs are written as `!` and found by the compiler). Its verification story is three things. First, a set of security and well-formedness properties that hold *by construction* for every program that type-checks and does not use the FFI. Second, a small Coq formalization of a core calculus (Featherweight Ur) whose semantics is given by elaboration into Coq's logic. Third, UrFlow (OSDI 2010), a static checker that proves an application respects access-control and information-flow policies written as SQL queries, using symbolic execution and an SMT-style prover; it shipped as an undocumented experimental compiler flag. A fourth, later piece (Sqlcache, POPL 2017) is an optimisation whose soundness depends on the same typed view of SQL.

Back to [overview](overview.md).

Snippets are **(real)** when copied from the manual, the OSDI 2010 paper, `tests/policy.ur`, or `basis.urs`; **(sketch)** otherwise.

---

## 1. What the types guarantee by construction

| Property | Mechanism | Holds unless |
| --- | --- | --- |
| No code injection (SQL, HTML, JS) | HTML, SQL, URLs, CSS, MIME types are abstract types; strings enter only via escaping functions or policy-checked `bless` | FFI; `lessSafeFfi`; compiler bugs |
| HTML "valid" | Tag contexts and attribute records ([typed-web.md](typed-web.md#2-typed-html)) | Coarse: `<ul><div/></ul>` passes |
| No dead intra-application links | Links are calls to named functions; the compiler assigns URLs | URLs to external sites are only policy-checked |
| Forms match handlers | `use`/`bind` rows and `join` | — |
| Queries match the schema | `sql_table`, `sql_exp` indices; start-up schema check | Schema changed after start-up |
| Correct marshalling | Generated serialisers for links, RPC, SQL, cookies | Old clients calling a changed RPC signature |
| GET handlers have no side effects | Reachability analysis (`Effectize`) | `safeGet`, `benignEffectful` |
| CSRF on cookie-reading effectful handlers | Compiler-inserted signatures | `noXsrfProtection` |
| Atomic requests | Serialisable transactions + retry | Non-PostgreSQL backends; `NULL`-rollback FFI actions |

The manual frames the limit itself ([typed-web.md](typed-web.md#9-csrf-and-injection-safety-by-construction)): "Ur/Web doesn't guarantee 'any code that compiles is secure.'" Authorization (who may read or change which row) is not covered by the types. That gap is what UrFlow targeted.

The guarantees are auditable at one place **(real, manual §"Security Model")**: "The warranty can be voided using the foreign function interface (FFI; see next section), but it is easy to check if that interface is being used, solely by inspecting .urp files."

## 2. What is not verified

- **No user-level proofs or contracts.** There is no way to state that a function returns a sorted list, or that a page handler preserves an invariant.
- **No verified compiler.** The 55,000-line SML compiler, including its heuristic optimisations, is trusted. Edward Yang's 2012 example of inlining moving a server-only call into client code shows optimisations can change which programs work ([typed-web.md](typed-web.md#10-tiering-one-source-two-targets)).
- **No proof that full Ur is sound.** Only Featherweight Ur is formalized.
- **Testing.** The 2018 release notes mention "Selenium-based automatic testing" of the compiler; there is no testing framework in the language.

## 3. Featherweight Ur in Coq

The PLDI 2010 paper defines Featherweight Ur (kinds `Type | Name | k → k | {k}`, constructors with `$`, `++`, `map` and guarded types, expressions with records, concatenation, projection, removal and guarded abstraction) and gives its semantics by translation into the Calculus of Inductive Constructions **(real, PLDI'10 §3.3)**: "Rather than defining an operational semantics for Featherweight Ur, we give an elaborative semantics, translating Featherweight Ur programs into terms of the Calculus of Inductive Constructions ... A derivation c ≡ c′ is compiled to a proof that c and c′ have equal denotations ... since we give our semantics elaboratively, there is no need to prove a separate type soundness theorem. The translation is implemented in Coq and outputs native Coq terms directly, so we get type preservation by construction ... This formalization also inherits other properties of CIC, like strong normalization, that do not hold of the full Ur language."

The development is `src/coq/` (`Syntax.v`, `Semantics.v`, `Name.v`, `Axioms.v`) and "has only been tested with Coq version 8.3pl2" (`src/coq/README`); it assumes functional extensionality (`Axiom ext_eq` in `Axioms.v`). It validates the record laws that the type checker uses as definitional equalities ([metaprogramming.md](metaprogramming.md#what-normalisation-the-checker-performs)).

The point of the elaborative approach for a designer: the same laws that a dependently typed language would prove by induction (map fusion, map over `++`) are justified once, in a model, and then applied by the checker automatically with no proof terms in programs.

## 4. UrFlow: static checking of SQL policies

### Policies are queries

A **policy** is an SQL query over the schema, marked with what it authorises. `sendClient` queries bound what may be shown to the user; `mayInsert`, `mayUpdate`, `mayDelete` bound database changes. The predicate `known(e)` means the client already knows `e` (it appears in the program text, a cookie, a form field or a URL argument). The forms are in `Basis` **(real)**:

```ur
type sql_policy
val sendClient : tables ::: {{Type}} -> exps ::: {Type} -> [tables ~ exps] => sql_query [] [] tables exps -> sql_policy
val sendOwnIds : sql_sequence -> sql_policy
val mayInsert : fs ::: {Type} -> tables ::: {{Type}} -> [[New] ~ tables] => sql_query [] [] ([New = fs] ++ tables) [] -> sql_policy
val mayDelete : fs ::: {Type} -> tables ::: {{Type}} -> [[Old] ~ tables] => sql_query [] [] ([Old = fs] ++ tables) [] -> sql_policy
val mayUpdate : fs ::: {Type} -> tables ::: {{Type}} -> [[Old, New] ~ tables] => sql_query [] [] ([Old = fs, New = fs] ++ tables) [] -> sql_policy
val also : sql_policy -> sql_policy -> sql_policy
```

The paper's example: users may read their own user row and their own secrets, given they know the password **(real, OSDI'10 §2)**:

```ur
table user : { Id : int, Nam : string, Pass : string }
table secret : { Id : int, User : int, Data : string }
cookie login : { Id : int, Pass : string }

policy sendClient (SELECT * FROM user WHERE known(user.Pass))

policy sendClient (SELECT *
                   FROM secret, user
                   WHERE secret.User = user.Id
                     AND known(user.Pass))

policy mayInsert (SELECT *
                  FROM secret AS New, user
                  WHERE New.User = user.Id
                    AND known(user.Pass)
                    AND known(New.Data))
```

A test in the compiler tree uses the same forms (**real, `tests/policy.ur`**):

```ur
(* The weight is sensitive information; you must know the secret. *)
policy sendClient (SELECT fruit.Weight, fruit.Secret
                   FROM fruit
                   WHERE known(fruit.Secret))
```

### What is checked

**(real, OSDI'10 §2.1)** For any execution of an approved program: "1. Whenever a write command sends some value v to the client, v is built from the set of values that are known or allowed. 2. Whenever the program branches based on the value v of some test expression, such that the branch chosen influences what might be sent to the client later, v is built from the set of values that are known or allowed." A value is *allowed* if some `sendClient` query, run in the current database state, could return it. Every `INSERT`/`UPDATE`/`DELETE` must match a modification policy.

If `userId` were changed to always return user 17, the checker reports the leak with the symbolic state **(real, OSDI'10 §2)**:

```
User learns: r.Secret.Data
Hypotheses: secret(x1),
            r = {Secret = {Id = x1.Id, Data = x1.Data}},
            x1.User = 17
```

### How it is checked

- **Symbolic execution over all paths**, in the style of ESC (Extended Static Checking): program states are sets of first-order predicates; `case` forks paths; SQL queries add table-membership and `WHERE` predicates; contradictory paths are pruned.
- **Loops without invariants.** Query loops in web apps mostly write output and do not change state between iterations, so "it is sound to traverse each loop body just once" after deleting facts about tables and cookies the body may modify. Recursive functions get a similar summary.
- **A custom prover.** An E-graph (the congruence-closure data structure of Nelson–Oppen provers such as Simplify) over two kinds of function symbols, record fields and union tags, with nodes marked `known`. It decides equality, `known`, and "can `e` be built from allowed values by record and tag operations". Primary-key facts merge rows ("if r and r′ agree on the values of R's key columns ... assert r = r′"). Policies are matched against states by trying at most one instantiation per policy.
- **No annotations in programs.** "requiring no program annotations (beyond the policies themselves) and adding no run-time overhead" (abstract).

### Results and limits

**(real, OSDI'10 Figure 2)**

| Application | Program (LoC) | Policies (LoC) | Check (s) |
| --- | --- | --- | --- |
| Secret | 138 | 24 | 0.02 |
| Poll | 196 | 50 | 0.035 |
| User DB | 84 | 8 | — |
| Calendar | 255 | 46 | 0.28 |
| Forum | 412 | 134 | 17.68 |
| Gradebook | 342 | 61 | 1.49 |

The SIF version of the Calendar case study, by comparison, has "17 such downgrades" (trusted declassification annotations) in 1,779 lines.

Stated limits (OSDI'10 §§3, 7, 8): only `SELECT`/`FROM`/`WHERE` with comma joins (no outer joins, grouping, aggregation beyond `COUNT(*)`, `EXCEPT`); implicit flows through SQL `WHERE` clauses are not tracked ("a checked program may leak information about the existence of rows"); exponential path explosion is possible and was observed even where only two paths are feasible; no cryptography reasoning; a forgotten `WHERE` in a *policy* silently authorises too much. The prototype was about 2,200 lines of SML.

Status: the checker lives on as `src/iflow.sml` (2,184 lines), enabled by `-iflow`. The manual: "There are also two experimental compiler extensions enabled with flags -iflow and -sqlcache. They are intentionally not documented further here, to indicate just how very experimental they are!" No later publication extends it. Nectry's 2026 research page lists the OSDI paper as the source of "Security policies are mathematically verified before deployment" ([overview.md](assessment.md#current-status-2026-12-20)); whether Nectry's product uses `iflow` or a successor is not public (**unverified**).

## 5. Sqlcache: an optimisation that relies on typed SQL

Sqlcache (POPL 2017, Ziv Scully and Adam Chlipala) adds query-result caching with automatic invalidation, "the first automatic compiler optimization that introduces caching soundly, preserving transactional semantics and requiring no program annotations". It is possible because queries and updates are typed values the compiler can analyse, not strings. It is enabled by the undocumented `-sqlcache` flag (`src/sqlcache.sml`, 1,732 lines).

## 6. Comparison with this repository's goals

| Goal | Ur/Web |
| --- | --- |
| A small trusted kernel | No; the compiler is trusted. The Coq model covers a core calculus only |
| SMT-backed checking of user properties | Only in UrFlow, for one property class (information flow and access control over SQL), with policies in SQL |
| Laws checked on every edit | No laws in the language; the record laws are built into the checker |
| Properties by construction from types | Yes, strongly: injection, link, form and query validity |
| Policies derived from programs (IAM analogue) | Inverse direction: the programmer writes policies, the checker proves the program within them. Least privilege is not inferred |

UrFlow is the closest prior work in this set to checking "may this code touch this resource" statically against a declarative policy, with no program annotations.

## Options this suggests

| Option | Gain | Cost |
| --- | --- | --- |
| Make security properties type-level facts of the standard library (abstract syntax types for every language you emit) | Whole vulnerability classes disappear with no proofs | Every new target syntax needs a typed encoding |
| Give the type theory meaning by elaboration into a proof assistant | Soundness of the core for free; laws justified once | Only the core; the real compiler is not covered |
| Policies as queries over the same schema, checked by symbolic execution + a small prover | Developers write SQL, not logic; no program annotations | Fragment of SQL only; path explosion; implicit flows partly unchecked |
| Experimental checkers behind flags | Research without breaking users | They were never finished or documented |

## Sources

- Ur/Web manual (`doc/manual.tex`): introduction (guarantees), Security Model, experimental flags.
- PLDI 2010 paper §3 (Featherweight Ur, elaborative semantics), read in full.
- A. Chlipala, "Static Checking of Dynamically-Varying Security Policies in Database-Backed Applications", OSDI 2010, http://adam.chlipala.net/papers/UrFlowOSDI10/UrFlowOSDI10.pdf (text extracted, read in full): policy language, checked property, symbolic evaluation, prover, discussion, evaluation table.
- Live demo index of the UrFlow case studies, http://www.impredicative.com/ur/scdv/ (linked from the resources page; not opened).
- `lib/ur/basis.urs` ("Information flow security" section), `tests/policy.ur`, `src/iflow.sml`, `src/sqlcache.sml`, `src/coq/` (README, `Axioms.v`).
- Z. Scully, A. Chlipala, "A Program Optimization for Automatic Database Result Caching", POPL 2017 (abstract and introduction).
- CHANGELOG (20180616 entry: Selenium-based testing).
- Nectry research page, https://nectry.com/research/ (fetched 2026-12-20).
