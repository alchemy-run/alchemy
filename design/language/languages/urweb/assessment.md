# Ur/Web: assessment

The research assessment: status, what to take and leave, open questions, sources. For the code-first tour see [overview](overview.md); for the syntax see [syntax](syntax.md).

| | |
| --- | --- |
| What | Ur: a pure, strict, statically typed ML-family language whose type system is System Fω plus type-level records and names. Ur/Web: Ur plus a standard library and compiler for database-backed web applications, compiling one program to a native server (C, no GC) and browser JavaScript |
| Who | Adam Chlipala (Impredicative LLC, then MIT CSAIL); about a dozen outside contributors by 2015; today the substrate of Nectry, Chlipala's company |
| Version read | Release `20200209` (latest); `master` at commit `55a881f` (2024-03-08); manual dated 2020-02-09; read 2026-12-20 |
| Papers | PLDI 2010 (Ur), OSDI 2010 (UrFlow), POPL 2015 (Ur/Web model), ICFP 2015 (compiler), POPL 2017 (Sqlcache) |
| Related | [design](../../design.md), [concepts](../../concepts.md), [Wing phases](../wing/phases.md), [TypeScript + effect](../typescript-effect/overview.md) |

Ur/Web put several of this repository's goals into one statically typed language in 2010–2015: mapped types done with type-level records and a type-level `map` whose laws the checker applies automatically; typed HTML whose types track where a fragment may go and which form fields it defines, so a form's handler type is derived from the form; typed SQL checked against the declared schema, including aggregates and outer joins; links and RPCs as ordinary typed function calls; one source compiled to native server code without a garbage collector and to browser JavaScript; every server effect inside a database transaction that rolls back and retries as a unit; and a static checker for access-control policies written as SQL. It did this without dependent types and with no proof terms anywhere. It stayed small: one maintainer, a 2020 release, a mailing list silent since 2021, and its sharpest edges (which side code runs on, which programs compile) enforced by whole-program analyses outside the type system.

Snippets on these pages are labelled **(real)** when copied or abridged from the manual, tutorial, standard library, demos, compiler source or papers, and **(sketch)** otherwise. Nothing was compiled or run.

---

## Current status (2026-12-20)

| | |
| --- | --- |
| Releases | Latest `20200209`; earlier 20190217, 20180616, 20170720 |
| Upstream `master` | Last commit 2024-03-08; a few commits a year in 2021–2024 |
| Open contributions | About 20 pull requests from one contributor between 2024-11 and 2026-09 (build system, SQLite, SQL `IS NOT NULL`/`ABS`, `HttpOnly` cookies, a "Security Audit Fixes" branch, "Nectry F0001a"); none merged |
| Community | Mailing list last archived month August 2021; 853 GitHub stars; 84 open issues and PRs |
| Packaging | Homebrew current; Nix listed; **removed from Debian** since 2019 although the homepage still lists it |
| Commercial | BazQux Reader (RSS reader, paid users since 2014); Nectry (no-code business apps generated from typed Ur/Web components, with an LLM chat front end; site © 2026; its research page cites the four Ur/Web papers) |
| Benchmarks | TechEmpower entry maintained until December 2024; Round 23 (2025-02-24), the last before the project's sunset, places Ur/Web 49th of 518 on fortunes ([runtime.md](runtime.md#5-performance-evidence)) |

Ur/Web is not abandoned in the sense of unused; it is frozen upstream and evolving, if at all, inside a company.

## History

| Year | Event |
| --- | --- |
| 2006 | First open-source releases (POPL'15: "Open-source implementations of Ur/Web have been available since 2006") |
| 2010 | PLDI paper (type-level record computation); OSDI paper (UrFlow); talks at Emerging Languages Camp, Boston Lisp |
| 2011–2014 | Production users: BazQux Reader, a bitcoin mining pool ("At its peak in 2013, about 10% of global progress in bitcoin mining worked through this application"), a Namecoin exchange, Logitext |
| 2014–2015 | TechEmpower Rounds 9–11: 2nd–4th in fortunes; POPL and ICFP papers; MIT visit-weekend app built on UPO |
| 2015 | Moves from Mercurial and a Mantis tracker to GitHub (first GitHub issues December 2015) |
| 2017 | Sqlcache (POPL) |
| 2018 | Nectry poster at SPLASH ("Tricking End Users into Programming Practical Web Applications with Dependent Types") |
| 2019–2020 | UTF-8 strings, LSP server, last release |
| 2021 | Last mailing-list traffic; Nectry LLC registered |
| 2024–2026 | Unmerged outside PRs; Nectry product with LLM front end |

## One representative program

A chat room with typed tables, server push, client-side reactive rendering and RPC, all in one file **(real, `demo/chat.ur`, abridged)**:

```ur
structure Room = Broadcast.Make(struct type t = string end)   (* a functor: typed pub/sub over channels *)

sequence s
table t : { Id : int, Title : string, Room : Room.topic }
  PRIMARY KEY Id

fun chat id () =
    r <- oneRow (SELECT t.Title, t.Room FROM t WHERE t.Id = {[id]});   (* typed query; row : {T : {Title, Room}} *)
    ch <- Room.subscribe r.T.Room;                                     (* a channel owned by this page view *)
    newLine <- source "";                                              (* client-side mutable cell *)
    buf <- Buffer.create;
    let
        fun onload () =
            let fun listener () = s <- recv ch; Buffer.write buf s; listener ()   (* client thread *)
            in listener () end

        fun speak line =                                               (* server function; getRoom (a query) omitted *)
            room <- getRoom ();
            Room.send room line

        fun doSpeak () =                                               (* client code calling the server *)
            line <- get newLine;
            set newLine "";
            rpc (speak line)
    in
        return <xml><body onload={onload ()}>
          <h1>{[r.T.Title]}</h1>
          <button value="Send:" onclick={fn _ => doSpeak ()}/> <ctextbox source={newLine}/>
          <h2>Messages</h2>
          <dyn signal={Buffer.render buf}/>                             (* re-rendered when sources change *)
        </body></xml>
    end
```

`chat` runs on the server inside one SQL transaction. `onload`, `doSpeak` and `listener` run in the browser, compiled to JavaScript; the compiler decided that from what they call. `rpc (speak line)` is a typed remote call to a URL the compiler generated. `Room.send` queues messages that are delivered only if the transaction commits. The table `t` gets its database name from the module path, and the program's HTML, SQL and channel types are all checked before any of it runs.

---

## Core ideas

### 1. Type-level records with names as a kind

Field names have kind `Name`; `{K}` is the kind of finite maps from names to `K`; `$` makes a record type; `++` concatenates disjoint rows; `[r1 ~ r2]` states disjointness. → [type-system](type-system.md#1-kinds-constructors-values), [metaprogramming](metaprogramming.md#1-type-level-computation)

```ur
fun project [nm :: Name] [t ::: Type] [ts ::: {Type}] [[nm] ~ ts] (r : $([nm = t] ++ ts)) : t = r.nm
```

### 2. A type-level `map` whose laws the checker knows

Map fusion, map over concatenation, and associativity/commutativity of `++` are definitional equalities, so generic code needs no proof terms. → [metaprogramming](metaprogramming.md#what-normalisation-the-checker-performs)

```ur
fun concat [f :: Type -> Type] [r1 :: {Type}] [r2 :: {Type}] [r1 ~ r2]
           (r1 : $(map f r1)) (r2 : $(map f r2)) : $(map f (r1 ++ r2)) = r1 ++ r2
```

### 3. Folders: field order as an inferred value

Records are unordered; a `folder r` fixes an iteration order and is inferred from source order, so `fold` can build HTML, SQL or JSON field by field. → [metaprogramming](metaprogramming.md#3-folders-the-witness-of-field-order)

```ur
val f = mkTable {A = {Label = "A", Show = showInt}, B = {Label = "B", Show = showFloat}}
(* f : {A : int, B : float} -> string; r and the folder were reverse-engineered *)
```

### 4. Typed HTML forms: the handler's type comes from the form

`xml ctx use bind` records where a fragment may appear and which fields it reads and defines. → [typed-web](typed-web.md#form-fields-and-handlers)

```ur
<form><textbox{#A}/> <checkbox{#C}/> <submit action={handler}/></form>
(* handler : {A : string, C : bool} -> transaction page *)
```

### 5. Typed SQL as library combinators with row-typed scopes

`sql_exp tables aggOnly exps t` tracks the tables in scope and the columns usable only inside aggregates; query rows are computed from the `SELECT` list; outer joins make columns `option`. → [typed-web](typed-web.md#3-typed-sql)

```ur
queryX (SELECT t.Id, u.C FROM t LEFT JOIN u ON t.Id = u.Link) (fn r => …)   (* r.U.C : option string *)
```

### 6. One program, two targets, sides decided by analysis

Server code compiles to C, client code to JavaScript; `rpc`, links and form actions are typed calls to named functions with generated URLs. Sides are not in the types. → [typed-web](typed-web.md#10-tiering-one-source-two-targets)

```ur
<button onclick={fn _ => n <- rpc (increment ()); set src n}/>
```

### 7. Every server effect is a database transaction

`transaction` is the only effect; serialisation failures restart the request; messages and FFI actions are released at commit. → [effects](effects.md#2-server-transactions-are-database-transactions)

### 8. No GC on the server: a heap per request, regions by type

Pure code plus "all persistent state lives in SQL" lets the runtime reset a bump heap after each request and free pointer-free sub-computations early. → [memory](memory.md)

```c
begin_region(ctx); mapXprime_w(ctx, sort(...)); end_region(ctx);
```

### 9. Whole-program compilation that removes higher-order code

Functors, polymorphism and closures are specialised away; HTML generation is fused into buffer writes; queries become prepared statements. Some well-typed programs do not compile. → [runtime](runtime.md#2-the-pipeline)

### 10. Security by construction, plus a policy checker

No injection, CSRF signatures inserted automatically, GET without side effects; UrFlow proves access-control policies written as SQL queries. → [verification](verification.md)

```ur
policy sendClient (SELECT * FROM secret, user WHERE secret.User = user.Id AND known(user.Pass))
```

---

## What to take (as options)

- **Rows as a kind with built-in `map`/`++` laws** for mapped types without proof terms, and **reverse-engineering unification** so callers pass values and the row is recovered → [metaprogramming](metaprogramming.md#options-this-suggests)
- **Typed HTML by context + form-field rows** (smaller than exact tree types, and it links forms to handlers) → [typed-web](typed-web.md#options-this-suggests)
- **SQL scoping as type-level facts**, prepared statements and caching derived from typed queries → [typed-web](typed-web.md#3-typed-sql), [verification](verification.md#5-sqlcache-an-optimisation-that-relies-on-typed-sql)
- **Resources declared inside modules, named by module path, encapsulated by the module system** (a logical-ID scheme) → [typed-web](typed-web.md#8-names-from-module-paths-and-encapsulated-resources)
- **Transactional effects with automatic restart and commit-time release of external actions** → [effects](effects.md#options-this-suggests)
- **Request-scoped arenas with persistent state outside the heap**, as a no-GC model for request-scoped runtimes → [memory](memory.md#19-takeaways-as-options)
- **Policies as queries checked by symbolic execution** (UrFlow) as a template for checking resource access against declarative policies → [verification](verification.md#4-urflow-static-checking-of-sql-policies)

## What to leave (as options)

- **Sidedness outside the types**: the top user complaint; Wing's phase modifiers and Alchemy's `RuntimeContext` requirement put the same information in types → [typed-web](typed-web.md#10-tiering-one-source-two-targets)
- **"Well-typed but does not compile"**: closure and polymorphism elimination that can fail after type checking → [runtime](runtime.md#3-heuristic-compilation-well-typed-but-not-compilable)
- **Opaque names with no string form**: forces labels to be written twice; no key remapping → [metaprogramming](metaprogramming.md#6-typescript-mapped-types-translated)
- **Errors that print the encoding** (context rows, `map colMeta`, hidden constraints) → [metaprogramming](metaprogramming.md#7-error-messages-when-inference-fails)
- **Unbounded type-class search** that can loop; **heuristic inference** with no completeness statement → [type-system](type-system.md#11-inference-what-it-does-and-where-it-stops)
- **No deploy stage**: schema scripts run by hand, no migrations → [typed-web](typed-web.md#what-the-sql-typing-does-not-cover)

## Questions it raises

1. **Rows in a dependent language.** Ur gets mapped types *without* dependency and with automatic proofs because its row laws are fixed. If rows are ordinary data in a dependently typed core ([design §6.2](../../design.md#62-type-level-computation)), which of Ur's laws (map fusion, map over `++`, AC of `++`) must definitional equality include so that generic code stays proof-free?
2. **Names as values.** Ur keeps names opaque for parametricity. Design §8.3 leans towards "total but tracked" reflection. Could name-to-string be an effect (like `Reflect`) so `showRecord` needs no `names` argument while pure code stays parametric?
3. **Typed DOM size.** Ur's HTML types are constant-size because they track contexts, not trees. Is a context-plus-fields encoding an acceptable default, with exact tree types on request ([open question 17](../../design.md#open-question-17-typed-dom-ergonomics))?
4. **Tiers in the effect row.** Ur/Web's users wanted sidedness in types. Is "server", "client", "deploy" a set of effect labels on the row, and does `rpc` become a handler that removes `Server` from a client computation?
5. **Compilability as a type.** Can "no closure survives to run time" be a checked property (a mode or effect) instead of a late optimiser failure, so the no-GC target's restrictions are visible in signatures?
6. **Request arenas for Lambda/Workers.** A Lambda invocation is a request. Is Ur/Web's "reset the heap per invocation, long-lived state only in external stores" a viable default for the native target, with RC/GC only for the deploy stage?
7. **Transactions across services.** Ur/Web's atomicity rests on one serialisable SQL database. What is the analogue when a handler touches S3, a queue and a database with no shared transaction?
8. **Policies vs inferred IAM.** UrFlow checks code against hand-written policies; design §11.2 infers least policies from code. Is the checked direction a useful complement (a declared upper bound the inferred policy must stay inside)?

## Pages

- [assessment.md](assessment.md): this page; [overview.md](overview.md) is the code-first tour and [syntax.md](syntax.md) the syntax reference
- [type-system.md](type-system.md): kinds, records, variants, classes, impredicativity, modules, absence of dependent/refinement/literal types, inference, soundness
- [metaprogramming.md](metaprogramming.md): type-level records and `map`, laws, disjointness, folders, generic tables/forms/CRUD/JSON, UPO, TypeScript mapped types translated, error messages, scorecard
- [typed-web.md](typed-web.md): typed HTML and forms, typed SQL, links, RPC, FRP, channels, encapsulated resources, CSRF, tiering compared with Links, Wing and Alchemy
- [effects.md](effects.md): the `transaction` monad, transactional retry, errors, server and client concurrency, signals, resources
- [runtime.md](runtime.md): compiler pipeline, heuristic compilation, generated C, runtime, backends, benchmarks, serialisation, FFI
- [memory.md](memory.md): request heaps, regions by type, grow-by-restart, closures, the six Rosetta tasks
- [verification.md](verification.md): guarantees by construction, Featherweight Ur in Coq, UrFlow, Sqlcache
- [tooling.md](tooling.md): build, packages, daemon, LSP, user-reported pain points, project health, why it stayed niche

## Sources

Read in full:
- Ur/Web reference manual, `doc/manual.tex` at https://github.com/urweb/urweb commit `55a881f` (same text as http://www.impredicative.com/ur/manual.pdf, dated 2020-02-09).
- Tutorial chapters `doc/intro.ur`, `doc/tlc.ur` (http://www.impredicative.com/ur/tutorial/).
- Standard library signatures `lib/ur/basis.urs`, `lib/ur/top.urs`, and `top.ur`; `json.urs`; `list.urs` (signatures).
- Demo sources `demo/*.ur(s)` used on these pages and the demo commentary `demo/prose`, `demo/more/prose`.
- A. Chlipala, "Ur: Statically-Typed Metaprogramming with Type-Level Record Computation", PLDI 2010, http://adam.chlipala.net/papers/UrPLDI10/UrPLDI10.pdf.
- A. Chlipala, "Static Checking of Dynamically-Varying Security Policies in Database-Backed Applications", OSDI 2010, http://adam.chlipala.net/papers/UrFlowOSDI10/UrFlowOSDI10.pdf.
- A. Chlipala, "Ur/Web: A Simple Model for Programming the Web", POPL 2015, http://adam.chlipala.net/papers/UrWebPOPL15/UrWebPOPL15.pdf.
- A. Chlipala, "An Optimizing Compiler for a Purely Functional Web-Application Language", ICFP 2015, http://adam.chlipala.net/papers/UrWebICFP15/UrWebICFP15.pdf.

Read in part:
- Z. Scully, A. Chlipala, "A Program Optimization for Automatic Database Result Caching", POPL 2017 (abstract, introduction).
- Compiler and runtime source (files named on each page): `src/elab_err.sml`, `elaborate.sml`, `cjr_print.sml`, `cjrize.sml`, `monoize.sml`, `jscomp.sml`, `sidecheck.sml`, `effectize.sml`, `postgres.sml`, `urweb.grm`, `src/c/urweb.c`, `src/c/request.c`, `lib/js/urweb.js`, `src/coq/`.
- UPO, https://github.com/achlipala/upo: README, `ui.urs`, `editableTable.urs`, `smartTable.urs`.
- Project site frames `main.html`, `resources.html`, `libraries.html`, `users.html`, `faq.html` under http://www.impredicative.com/ur/; mailing-list archive index; thread msg02090–msg02097 (August 2015) on mail-archive.com.
- GitHub API (2026-12-20): commits, releases, issues and PRs including #263–#291.
- E. Z. Yang, blog posts on Ur/Web records and the server/client split (2012), http://blog.ezyang.com/.
- Nectry, https://nectry.com/research/; SPLASH 2018 poster listing; search-result summaries of a 2023 LinkedIn article and OpenCorporates record (not opened).
- TechEmpower Round 23 raw results and sunset announcement (see [runtime.md](runtime.md#sources)).

Not read: the POPL 2017 paper beyond its introduction; the RADICAL'10 and Emerging Languages Camp slides; mailing-list archives beyond the one thread and the index; the OSDI talk; the Links papers (Links is described here only through Ur/Web's own related-work sections); Nectry's product.
