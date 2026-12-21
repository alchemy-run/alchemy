# Links: assessment

The research assessment: status, what to take and leave, open questions, sources. For the code-first tour see [overview](overview.md); for the syntax see [syntax](syntax.md).

| | |
| --- | --- |
| What | A strict, statically typed functional language for web applications in which one program runs on the browser (as JavaScript), the server (interpreted) and the database (as SQL); also a research vehicle for row-typed effects, effect handlers, session types and language-integrated query |
| Version read | `master` at `7100e28` (2025-06-20); last release 0.9.8 (2023-11-16); unreleased `eio` branch (last commit 2026-12-13); `wasm` branch (2025-08). Read 2026-12-20 |
| Who | University of Edinburgh: Ezra Cooper, Sam Lindley, Philip Wadler, Jeremy Yallop (2006 paper); core team now listed as James Cheney, Simon Fowler, Vashti Galpin, Daniel Hillerström, Sam Lindley, Wilmer Ricciotti, Wenhao Tang, Philip Wadler |
| License / source | GPL-3.0 (`LICENSE`), https://github.com/links-lang/links, implemented in OCaml |
| Related | [design](../../design.md), [concepts](../../concepts.md), [Ur/Web](../urweb/typed-web.md), [Wing phases](../wing/phases.md), [Koka effects](../koka/effects.md) |

Links was designed in 2005–2006 to remove the "impedance mismatch" of web programming: one language for the browser, the server and the database, with types connecting them. Functions are annotated `client` or `server` (or left for both), calls between tiers look like ordinary calls, and database queries are comprehensions that the type system guarantees can become one SQL query. Its distinctive runtime idea is **resumption-passing style**: when the server calls the client, the server's continuation is serialised into the response, so the server keeps no session state. Over twenty years it became the place where Edinburgh's programming-language research was implemented: row-polymorphic effects (2012), effect handlers (2016), session types (2017), exceptions over distributed sessions (2019), first-class polymorphism (FreezeML, 2020), and control-flow linearity (2024).

## Status as of 2026-12-20

| | |
| --- | --- |
| Releases | 0.9.8 on opam and GitHub (2023-11-16). None since; the project site still shows 0.9.7 as latest |
| `master` | Last commit 2025-06-20, "Fix higher-order CPS (#1217)" |
| Active work | `eio` branch: the interpreter, web server and SPARQL client moved from Lwt to Eio on OCaml 5.3+, with fixes for overlapping requests, abandoned callbacks and WebSocket teardown; 25 commits ahead of `master`, last on 2026-12-13, unmerged |
| Experimental | `wasm` branch: WasmFX backend from a 2025 internship; unmerged |
| Users | Research and teaching; one published real-application case study (the IUPHAR/BPS Guide to Pharmacology front end, 2020) |
| Classification | Maintained research language: low-frequency releases, active branches, papers continuing |

Sources for each row: [tooling §8](tooling.md#8-project-status-and-activity).

## One representative program

Server functions reach the database, a client function edits the page, and a server-to-client call works by shipping the server's continuation. **(real, `examples/webserver/progress.links`)**

```links
fun showProgress(count, total) client {
 var percent = 100.0 *. intToFloat(count) /. intToFloat(total);
 replaceNode(<div id="bar" style="width:{floatToString(percent)}%; background-color: black">|</div>,
             getNodeById("bar"))
}

var one = 1;
fun compute(count, total) server {
 if (count < total) {
  showProgress(count, total);          # server → client → server, with no server state in between
  compute(count+one, total)
 } else "done counting to " ^^ intToString(total)
}

fun showAnswer(answer) client {
 replaceNode(<div id="bar">{stringToXml(answer)}</div>, getNodeById("bar"))
}

fun mainPage(_) {
  page
   <html><body>
     <form l:onsubmit="{showAnswer(compute(0, stringToInt(n)))}">
      <input type="text" l:name="n"/>
      <input type="submit"/>
     </form>
     <div id="bar"/>
   </body></html>
}

fun main() { addRoute("/", mainPage); servePages() }
main()
```

## Core ideas

### 1. One program, three tiers, located by annotation

`client`/`server` say where a function must run; unannotated functions are compiled for both. Locations are run-time hints, not types. → [tiers §2](tiers.md#2-location-annotations)

```links
fun completions(s) server { … }
fun suggest(s) client { replaceChildren(format(completions(s)), getNodeById("suggestions")) }
```

### 2. Server state travels in the page

A server-to-client call ends the HTTP response with the server's serialised continuation; the browser posts it back. Defunctionalised frames, OCaml `Marshal`, no authentication. → [tiers §4](tiers.md#4-a-call-from-server-to-client-resumption-passing)

```
main ── {Call f} ──▶ f      ◀── {Call g, k} ──     ── {Continue r, k} ──▶ k(r)
```

### 3. "Can become SQL" is an effect

Code that cannot run in the database has the `wild` effect; a query must be tame and return a flat relation, and then normalises to one SQL query. Higher-order query abstraction is type-checked at the call site. → [tiers §8](tiers.md#8-the-database-tier-translation-guaranteed-by-an-effect), [metaprogramming §4](metaprogramming.md#4-language-integrated-query-quotation-by-types)

```links
links> fun (e) {query {e}};
fun : ([(|a::Base)]) -> [(|a::Base)]
```

### 4. One row system for records, variants, effects and protocols

Rémy-style rows with presence and absence (`l:A`, `l-`, `l{p}`), extended by subkinds (`Base`, `Session`, linearity). → [type-system §4](type-system.md#4-rows-records-variants-and-effects-share-one-mechanism)

```links
sig enumerate : (Comp(a, {Choose:Bool |e})) -> Comp([a], {Choose{_} |e})
```

### 5. Handlers, deep and shallow, multi-shot

User-defined operations in the effect row, handled by `handle`/`shallowhandle`, with parameterised handlers; deep handlers also compile to CPS JavaScript. → [effects §4](effects.md#4-handlers-deep-shallow-parameterised)

### 6. Session types, and what multi-shot does to them

Linear, first-class, row-polymorphic channels with location transparency across client and server. A multi-shot handler can duplicate a channel; control-flow linearity fixes it, behind a flag. → [effects §8](effects.md#8-linear-values-meet-multi-shot-continuations)

```links
links> handle (g1()) {case <Choose =@ r> -> r(true) + r(false)};
<stdin>:1: Type error: Variable r has linear type
    `(Bool) {}~@ Int'
but is used 2 times.
```

### 7. A theory paper per feature

Every feature has a core calculus with paper proofs; none is mechanised or checked against the OCaml implementation. → [verification](verification.md)

## What to take, as options

| Idea | Why it is relevant | Where it could go |
| --- | --- | --- |
| Translatability to a target as an effect (`wild`) | The same shape as "this closure may run on Lambda" or "this policy may be inferred": a row says what a piece of code needs, and a target accepts only rows it can serve | [design §11.2](../../design.md#112-iam-from-effect-rows), stages ([§8](../../design.md#8-stages)) |
| Normalisation with a subformula-property theorem | A static "this becomes exactly one query" guarantee, with higher-order abstraction | Dataframes, typed SQL, any compile-to-target DSL |
| One row mechanism for records, variants, effects, protocols | A single unifier and kind system covering structural data and effect rows | Records and effect rows in [design §5.5](../../design.md#55-records-rows-unions-literals) and [§7.1](../../design.md#71-rows) |
| Absence in rows (`Op-`, `l-`) | A negative capability: "this callback may not do X", "this field is not here" | IAM denial, `forbid` |
| Control-flow linearity | The proved fix for linear resources under multi-shot continuations | [Open question 11](../../design.md#open-question-11-continuations), [21](../../design.md#open-question-21-linearity) |
| Exceptions that cancel the continuation's linear values | Failure semantics for typed protocols across machines | Layers/resources across runtimes |
| Location-polymorphic RPC calculi (Choi et al.) | The typed version of Links' tiers, with monomorphising slicing | [Open question 13](../../design.md#open-question-13-implicit-or-explicit-stages) |
| Formlets as an applicative | Typed, composable forms without naming fields | [Typed DOM](../../design.md#114-typed-dom) |

## What to leave, as options

| Links choice | The cost it shows |
| --- | --- |
| Locations as run-time hints | Tier errors found at run time; nothing stops a database value or a server-only call reaching the client |
| Unauthenticated, unversioned serialised continuations and closure environments | Forgeable, readable, and invalidated by any redeploy; compare Next.js per-build keys ([tiers §4.2](tiers.md#42-security-implications)) |
| Closures as IR ids ("program fixed over time") | No answer for deploys; content-addressed ids are the alternative ([design §8.2](../../design.md#82-closure-serialization)) |
| Soundness fixes behind flags; features switched by a settings file | Program meaning depends on configuration |
| No overloading, no arrays, `Int` that differs between tiers | Ergonomic and semantic seams the 2006 paper already listed as future work |
| Coarse built-in effects (`wild` = all I/O and recursion) | Cannot say which I/O; handlers cannot intercept built-ins |
| Interpreted server | Page builds about 5× slower than Java in the one case study |

## Questions it raises

1. If a deployable closure must carry an effect row that a target accepts (Links' `wild` for SQL), what is the target-side check for Lambda, Workers, a browser, a database, and is it the same mechanism as IAM inference?
2. When a runtime value crosses machines, who authenticates it and which version of the code interprets it? Links answers neither; Next.js answers with per-build keys; Unison with hashes.
3. Should "where" (tiers) and "when" (stages) be one concept? Links has only "where"; Wing and Alchemy only "when".
4. Is a persistent per-client process model (Links 2019) compatible with serverless runtimes, or is the stateless continuation model the one that fits Lambda and Workers?
5. If multi-shot continuations and linear resources (sockets, leases, transactions) both exist, is control-flow linearity on by default, and how does it interact with Layers?
6. Links proves each calculus and tests the implementation. Is a mechanised core with a checked compiler the missing step?

## Pages

- [assessment.md](assessment.md): this page
- [tiers.md](tiers.md): location annotations, client→server RPC, server→client resumption passing and what is serialised, security and versioning of shipped state, values that may cross, pages and `spawnClient`, the persistent server and distribution, the database tier and `wild`, client concurrency, formlets, MVU, comparison with Ur/Web, Wing, Alchemy and React Server Components
- [type-system.md](type-system.md): values, records and rows with absence, polymorphic variants and extensible cases, FreezeML, kinds and subkinding, linearity, session types, modules, soundness holes
- [metaprogramming.md](metaprogramming.md): what is absent, derived table rows, language-integrated query as quotation by types, XML literals, formlets, embedded forms, scorecard
- [effects.md](effects.md): effect rows, `wild` and `hear`, deep/shallow/parameterised handlers, errors and session exceptions, processes and mailboxes, session types, control-flow linearity, resources
- [runtime.md](runtime.md): pipeline and IR, targets, the CEK interpreter, CPS JavaScript, the WasmFX branch, serialisation, performance evidence
- [verification.md](verification.md): what the types guarantee, the calculi and their theorems, where the implementation departs, testing
- [tooling.md](tooling.md): opam, settings and flags, REPL, web server, editors, tests, documentation, project status
- [memory.md](memory.md): host GCs, where suspended state lives, runtime-managed lifetimes, linearity for channels, multi-shot continuations, the six Rosetta tasks

## Sources

- Repository: https://github.com/links-lang/links (shallow clone of `master` at `7100e2891346b5bae483fe9a02791c900047388a`; files from branch `eio`), wiki https://github.com/links-lang/links/wiki (shallow clone, all 29 pages listed, most read in full).
- Project site: https://links-lang.org/ (description, team, grants, publication list, intern projects).
- GitHub API, 2026-12-20: releases, branches, commits, pull requests, issues.
- Papers cited throughout, listed on each page: FMCO 2006 (Links), APLAS 2008 (formlets), TLDI 2012 (row-based effects for databases), ICFP 2013 (practical LINQ), PEPM 2014 (effective quotation), SIGMOD 2014 (shredding), TyDe 2016 (liberating effects), FSCD 2017 and JFP 2020 (CPS for handlers), Lindley & Morris 2017 (lightweight functional session types), APLAS 2018 (shallow handlers), SCP 2018 (provenance), POPL 2019 (exceptional session types), SCP 2020 and PPDP 2021 (polymorphic RPC calculus), 2020 GtoPdb case study, POPL 2024 (soundly handling linearity), Chevalier 2025 (WebAssembly backend report).
- Not read: SELinks; FreezeML (PLDI 2020) beyond syntax; "Strongly Normalizing Higher-Order Relational Queries"; "Query Lifting"; "Comprehending Nulls"; "Language-Integrated Query for Temporal Data"; Cooper's 2009 thesis; the ML Workshop 2016 OCaml backend paper; Fowler's MVU-C paper beyond its abstract.
