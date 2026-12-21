# Ur/Web: runtime and compilation

The Ur/Web compiler (about 55,000 lines of Standard ML in 2015 per the POPL paper; `src/*.sml`, `src/c/urweb.c` and `lib/js/urweb.js` together are about 66,000 lines in the 2024 tree) is a whole-program optimiser in the style of MLton. It removes modules, polymorphism and first-class functions at compile time by inlining and specialisation, translates the result to C with no garbage collector, and links it with a small C runtime into a standalone web server (or a CGI, FastCGI or static-page generator). Client-side code from the same program is compiled to JavaScript and runs on the browser's GC. Because the server side must end up first-order and monomorphic, some well-typed programs do not compile ("heuristic compilation"). Domain-specific optimisations (fusing HTML generation into direct buffer writes, turning queries into prepared statements, skipping transaction set-up when a handler does at most one query) put Ur/Web near the top of the TechEmpower benchmarks between 2014 and 2015 and in the middle of the field in the final round (2025).

Back to [overview](overview.md).

Snippets are **(real)** when copied or abridged from the manual, the ICFP 2015 paper, or compiler/runtime source; **(sketch)** otherwise.

---

## 1. Targets

| Target | Produced by | Memory | Runs |
| --- | --- | --- | --- |
| Native server (C → `cc`) | Cjrize + C printer | Per-thread region heap, no GC ([memory.md](memory.md)) | Page handlers, form actions, RPC endpoints, tasks |
| Browser (JavaScript) | `JsComp` + `lib/js/urweb.js` (3,400 lines) | Browser GC | Event handlers, signals, client threads |
| SQL | `sql` directive | Database | `CREATE TABLE/SEQUENCE/VIEW` script for the declared schema |

There is no interpreter, no REPL and no Wasm target. The `static` protocol runs the server binary once per URL to produce static pages.

## 2. The pipeline

Intermediate languages and phases **(real, manual §"Compiler Phases" and ICFP'15 Figure 4)**:

```
.urp + .urs/.ur
  │ Parse
Source          (one AST of declarations, sugar mostly kept)
  │ Elaborate   (type inference; this is where nearly all user errors come from)
Elab → Expl     (every polymorphic use and class dictionary explicit; disjointness proofs dropped)
  │ Unnest      (lambda-lift named local functions to the top level)
  │ Corify      (remove modules: inline functors at application sites)
Core            (System Fω + records, no modules)
  │ Especialize (specialise functions to argument patterns, especially function arguments)
  │ Untangle, Shake (split recursive groups; delete unreachable code)
  │ Rpcify      (classify code as server/client; turn client→server calls into RPCs, CPS where needed)
  │ Tag         (give every link and form action a URL from its module path)
  │ Reduce      (inline, beta-reduce, simplify known cases)
  │ Unpoly      (specialise polymorphic functions to their uses)
  │ Specialize  (specialise parameterised datatypes)
  │ Monoize     (expand Basis: SQL and XML combinators become string code; names generated)
Mono            (monomorphic, impure: `write` appends to the page buffer)
  │ MonoOpt, MonoReduce (algebraic laws; effect-aware let inlining)
  │ Fuse        (push `write` into recursive functions that build output)
  │ Pathcheck   (no URL used twice)
  │ Cjrize      (fails if any first-class function remains)
Cjr             (a C subset with Ur/Web's data conventions)
  │ Prepare     (turn regular SQL strings into prepared statements)
C               → cc, linked with the runtime (src/c/*.c)
```

Each Core phase "eliminates higher order-ness" the way MLton does, but with "only simple syntactic dependency analysis and algebraic rewriting" instead of control-flow analysis (ICFP'15 §1). Self tail calls become `goto restart` loops in C (`src/cjr_print.sml`). All records become named C structs; all variants become unions; `option` of a pointer type is a nullable pointer.

### From Ur/Web to C: one handler

The ICFP paper's running example and its (beautified) output **(real, ICFP'15 Figures 1–2)**:

```ur
table message : { Category : string, Id : int, Text : string }

fun showCategory cat =
    messages <- queryX1 (SELECT message.Id, message.Text
                         FROM message
                         WHERE message.Category = {[cat]}
                         ORDER BY message.Id)
                        (fn r => <xml><li>#{[r.Id]}: {[r.Text]}</li></xml>);
    return <xml><body>
      <h1>Messages for: {[cat]}</h1>
      <ul> {messages} </ul>
    </body></xml>
```

```c
void initContext(context ctx) {
  createPreparedStatement(ctx, "stmt1",
    "SELECT Id, Text FROM message WHERE Category = ? ORDER BY Id");
}

void showCategory(context ctx, char* cat) {
  write(ctx, "<body>\n<h1>Messages for: ");
  escape_w(ctx, cat);
  write(ctx, "</h1>\n<ul> ");
  Cursor c = prepared(ctx, "stmt1", cat, NULL);
  if (has_error(c)) error(ctx, error_msg(c));
  Row r;
  while (r = next_row(c)) {
    write(ctx, "<li>#");
    stringifyInt_w(ctx, atoi(column(r, 0)));
    write(ctx, ": ");
    escape_w(ctx, column(r, 1));
    write(ctx, "</li>");
  }
  write(ctx, "\n</ul>\n</body>");
}
```

No HTML tree, no intermediate strings, no closure for the row function: the query moved to where its result is used (allowed because database reads commute with page writes, [effects.md](effects.md#9-effect-classification-inside-the-compiler)), `write(escape(e))` became `escape_w(e)`, and whitespace the browser would collapse was dropped.

### Page-handler classification

A reachability analysis over the call graph answers, per handler (ICFP'15 §3.7): does it need the client JavaScript runtime; does it need a message mailbox; is it read-only (start a `READ ONLY` transaction); does it touch the database at most once (skip separate `BEGIN`/`COMMIT`); can it read a cookie *and* cause a side effect (then require a CSRF signature); is a `GET`-reachable handler effectful (warn/error).

## 3. Heuristic compilation: well-typed but not compilable

The manual warns early (§"A Word of Warning on Heuristic Compilation"): "For server-side code, Ur/Web follows an unusual compilation model, where not all type-correct programs can be compiled successfully, especially when using functions as data not known until runtime." And in §"Compiler Phases": "Informally, programs fail to compile when they are 'too higher order.' ... This is a trade-off for producing very efficient executables. Compiled Ur/Web programs use native C representations and require no garbage collection."

Rules of thumb the manual gives:

| Pattern | Outcome |
| --- | --- |
| Function arguments before data arguments (`f g x`) | Especialize can specialise on the prefix |
| A tuple of a function and a counter | "would not lead to successful code generation; these should be split into separate arguments via currying" |
| Polymorphic recursion | "Unpoly will be insufficient to avoid later error messages about too much polymorphism" |
| Functions stored in data structures or SQL | Rejected |
| Client-side code | Exempt: "this warning only applies to server-side code, as client-side code runs in a normal JavaScript environment with garbage collection" |

The late-phase messages **(real strings, `src/cjrize.sml`, `src/monoize.sml`)**:

```
Anonymous function remains at code generation
Nested closure remains in code generation
Function isn't explicit at code generation
Polymorphic datatype needed too late
Unsupported expression
```

These arrive after type checking succeeded, point into compiler-generated code, and are the second-most reported difficulty after sidedness ([tooling.md](tooling.md#4-what-users-reported)). `-dumpSource` prints the last intermediate program before the failing phase.

## 4. The runtime system

### Server process

The default output is a multithreaded HTTP server (`-protocol http`); `cgi` (one process per request, no message passing), `fastcgi` (`URWEB_NUM_THREADS` threads, message passing requires a single process) and `static` are alternatives (manual §"Command-Line Compiler"). Each worker thread owns a **context** (`uw_context`): heap, page buffer, header buffer, script buffer, database connection, cleanup stack, transactional-action list. Resource limits are per request: `limit heap`, `page`, `script`, `time`, `inputs`, `deltas`, `transactionals` and more.

### Database backends

| Backend | Notes from the manual |
| --- | --- |
| PostgreSQL (default) | "best matches the design philosophy behind Ur"; serialisable transactions since 9.1; window functions and trigram search only here |
| MySQL | Needs InnoDB; "Ur/Web applications will exhibit bizarre behavior if you choose an engine that ignores transaction commands" |
| SQLite | No server process; database file size limit configurable |

### Client runtime

`lib/js/urweb.js` implements sources, signals, `<dyn>`, RPC over `XMLHttpRequest`, long polling for channels, cooperative threads and a small interpreter (`exec1`) for client code embedded in server-generated HTML. Named recursive functions used on the client are compiled to JavaScript functions in the page's script file; closures attached to elements (`onclick={…}`) are shipped as expression trees in the page and interpreted, so that server-generated pages can carry client code whose free variables are server values (read from `jscomp.sml` and `urweb.js`; how often each path is taken was not measured).

## 5. Performance evidence

| Source | Date | Claim | Trust |
| --- | --- | --- | --- |
| POPL'15 §4.1 | Round 9 (2014) | Fortunes test on the 40-thread server: "the best latency (2.1 ms) and the 4th-best throughput (about 110,000 requests per second)" among "about 70 different configurations of about 60 different frameworks"; "particularly poorly on a test with many database writes" | Third-party benchmark; author partly wrote the entry |
| ICFP'15 Table 1 | Round 10 (2015-04-21) | fortune 219k req/s, rank 2/103; db 154k, 7/154; query 10k, 23/151; update 0.4k, **85/102**; json 387k, 19/147; plaintext 603k, 21/109 | Same |
| FAQ | Round 11 (2015) | Fortunes 300k req/s, 0.8 ms; JSON 400k; 1 query 160k; 20 queries 10k; 20 query/update pairs 600 req/s, 2 s latency ("really falling over in the many-updates test") | Author's summary |
| TechEmpower Round 23 raw data (`ph.json`) | 2025-02-24 (final round; project sunset announced 2026-03-24) | Computed for this page from the raw results, best concurrency level per entry: fortune `urweb` 637,818 req/s, rank 49 of 518 entries (best: 1,327,379); db rank 99/554; query 165/535; update `urweb` 411/484 (`urweb-mysql` 281/484); json 232/540; plaintext 209/533 | Third-party; my ranking counts every entry variant and subtracts error counts, matching the better-web.org mirror's fortune figure (637,817, rank 49) |
| ICFP'15 §4.2 | 2015 | MIT PhD visit-weekend app (about 600 lines of app code on UPO, compiled to about 30,000 lines of C with about 100 prepared statements): about 1,000 req/s per user class at N = 100 users on 8 cores; resident memory about 10 MB in production, 2.4 GB in the heaviest load test | Author-run, one machine |
| ICFP'15 §5 | 2015 vs 2003 | "approximately 500× better throughput than a 2003 SMLserver application" on hello-world | Author calls it "a direct unfair comparison" |
| Homepage | undated | "the standalone web server generated for the demo uses less RAM than the bash shell" | Unquantified claim |
| ICFP'15 §6 | 2015 | Compile time: the Visit app "takes about 30 seconds to compile for production use" | Author-run |
| POPL'17 (Sqlcache) | 2017 | Automatic SQL result caching "in many cases enables an easy doubling or more of an application's throughput" | Experimental `-sqlcache` flag; manual says "intentionally not documented further" |

The update-heavy result has a stated cause: Ur/Web runs every request as a serialisable transaction and restarts on conflict, while most entries do not use transactions (ICFP'15 §4.1). The Round 23 ranks reflect a field that grew to over 500 entries with heavily tuned implementations (some labelled "unrealistic" by TechEmpower); Ur/Web's entry was last updated in December 2024 (Ubuntu base image).

## 6. Serialisation of values and closures

| What | How |
| --- | --- |
| Link and form-action arguments | Serialised into the URL, including free variables of local functions ([typed-web.md](typed-web.md#4-links-a-link-is-a-function-call)) |
| RPC arguments and results | Ur/Web's own serialisation format |
| Server values used in client code | Embedded into the page as JavaScript literals; types must be embeddable (`-explainEmbed`) |
| `serialized t` | String encoding for storing function-free values in SQL |
| Server-side sources | "All server-side storage of values inside sources uses string serializations of values" (manual) |
| Functions, XML, blobs | **Not** serialisable to URLs: "Functions are disallowed, since there is no obvious way to serialize them safely" (manual); XML because the server cannot trust client-provided HTML |
| Closures to the browser | Yes, as interpreted expression trees (§4); never from browser to server |

So Ur/Web ships closures in one direction (server → page), as data, without a content hash; it never ships code between servers or stores it.

## 7. FFI

An FFI module is a `.urs` signature plus `.urp` directives; the manual's rule is that a server-side value `Module.ident` is the C symbol `uw_Module_ident`, taking a `uw_context` first. A library's project file **(sketch, using the directives listed in manual §"The Foreign Function Interface")**:

```
ffi myLib                      # myLib.urs declares the interface
include myLib.h
link myLib.o
serverOnly MyLib.sendMail
effectful MyLib.sendMail
jsFunc MyLib.now=myNow         # client-side implementation
clientOnly MyLib.now
```

```c
uw_Basis_unit uw_MyLib_sendMail(uw_context ctx, uw_Basis_string to, uw_Basis_string body);   /* sketch */
```

Rules that keep the no-GC model sound: allocate with `uw_malloc` (request heap, never freed individually, never stored globally); register non-local effects with `uw_register_transactional`; use `uw_get_global`/`uw_set_global` with a `free` callback for per-context state ([memory.md](memory.md#12-escape-hatches)). JavaScript FFI functions see Ur records as objects with `_`-prefixed fields, `option` as nullable, other datatypes as `{n:"C", v:…}`, and HTML/SQL as strings; "it is your responsibility to maintain the appropriate code invariants, or you may reintroduce the code injection vulnerabilities that Ur/Web rules out." Records and complex datatypes are not generally usable from C ("it's not generally possible to work with Ur records or complex datatypes in C code").

`lessSafeFfi` allows `ffi foo : int -> int` declarations inside `.ur` files; it "breaks a crucial property" because auditing `.urp` files no longer finds every FFI use.

## 8. Memory

Server memory is a per-request bump-allocated heap with nested regions inferred from types, reset at the end of each request or on retry; there is no GC and no reference counting. Long-lived data lives in the SQL database. Clients use the JavaScript GC. Full treatment: [memory.md](memory.md).

## Options this suggests

| Option | Gain | Cost |
| --- | --- | --- |
| Whole-program defunctionalisation by inlining and specialisation, no closures at run time | C-like code, no GC, no closure allocation | Some well-typed programs do not compile; errors after type checking; whole-program compile times (30 s for a 600-line app plus libraries) |
| Domain-specific fusion (`write(escape e) → escape_w e`, fold-to-write) | Zero intermediate HTML | Only for patterns the optimiser knows |
| Automatic prepared statements from typed queries | Query plans cached with no programmer effort | Needs SQL to be a typed value, not a string |
| Handler classification by reachability | Read-only transactions, skipped set-up, targeted CSRF checks | Whole-program only |
| Two targets with different memory models (regions on the server, GC in JS) | Each side uses its natural runtime | Code that runs on both sides follows two sets of rules; the "too higher order" limit applies only to one |
| Client closures shipped as interpreted ASTs | Server can embed values and handlers in pages | A JS-level interpreter in the hot path (cost not measured) |
| Strict serialisable transactions by default | Simple semantics | Worst-case throughput on write contention (update test rank 411/484 in 2025) |

## Sources

- Ur/Web manual (`doc/manual.tex`), read in full: command line, protocols, backends, run-time options, limits, FFI, compiler phases.
- ICFP 2015 paper (read in full): pipeline, Figures 1–2 and 4, effect classes, Fuse, Prepare, regions, handler classification, Table 1 (Round 10), Visit application, SMLserver comparison, compile time.
- POPL 2015 paper §3–4: implementation size, Round 9 results, deployed applications.
- FAQ, http://www.impredicative.com/ur/faq.html: Round 11 table.
- TechEmpower Round 23 raw results, https://www.techempower.com/benchmarks/results/round23/ph.json (downloaded 2026-12-20; ranks computed for this page); mirror https://frameworkbenchmarks.better-web.org/ (fortune figure); sunset announcement, https://github.com/TechEmpower/FrameworkBenchmarks/issues/10932 (2026-03-24); Ur/Web entry history, `frameworks/Ur/urweb` in TechEmpower/FrameworkBenchmarks.
- Z. Scully and A. Chlipala, "A Program Optimization for Automatic Database Result Caching", POPL 2017, http://adam.chlipala.net/papers/SqlcachePOPL17/ (abstract and introduction).
- Source: `src/cjr_print.sml` (regions, `goto restart`), `src/cjrize.sml`, `src/monoize.sml`, `src/jscomp.sml`, `src/postgres.sml`, `src/c/urweb.c`, `lib/js/urweb.js`; line counts with `wc -l` on commit `55a881f`.
