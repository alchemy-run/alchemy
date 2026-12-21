# Links

> A strict, statically typed functional language for web applications in which one program runs in the browser, on the server and in the database. Its idea: calls between tiers are ordinary calls, and the type system decides what can be shipped to SQL.

University of Edinburgh (Cooper, Lindley, Wadler, Yallop; now Cheney, Fowler, Lindley, Wadler and others) · first described 2006; current release 0.9.8 (2023-11-16), no release since · server code interpreted by an OCaml evaluator, client code compiled to JavaScript, queries compiled to SQL (PostgreSQL, MySQL, SQLite) · maintained research language: `master` last changed 2025-06, an Eio runtime branch active in 2026-12 but unmerged.

Snippets are **(real)** when copied or lightly abridged from the named source (the Links repository at `master` `7100e28` unless stated), **(sketch)** when written for this page and not run. Nothing here was run.

## The pitch in one program

A server function reads the database, a client function rebuilds the page, and a form wires them together. Nothing says how the three talk. **(real, `examples/factorial.links`, abridged)**

```links
fun lookupFactorials(n) server {                    # runs on the server
 var db = database "factorials";
 var factorials = table "factorials" with (i : Int, f : Int) from db;
 query {                                            # must compile to ONE SQL query, or it's a type error
   for (row <-- factorials)                         # <-- draws from a table, not a list
    where (row.i <= n)
    orderby (row.i)
     [(i=row.i, f=row.f)]
 }
}

fun response(s) client {                            # compiled to JavaScript, runs in the browser
 var n = stringToInt(s);
 replaceDocument(
  <html><body>
    <h1>Factorials up to {intToXml(n)}</h1>
    <table><tbody>{
     for ((i=i,f=f) <- lookupFactorials(n))         # a client→server call: an HTTP request underneath
      <tr><td>{intToXml(i)}</td><td>{intToXml(f)}</td></tr>
    }</tbody></table>
  </body></html>)
}

# No annotation: compiled for both tiers. l:name binds the field's value to t;
# l:onsubmit is Links code run on submit. (Inside XML, # is text, not a comment.)
fun request(s) {
  <html><body>
   <form l:onsubmit="{response(t)}">
    <input type="text" value="{s}" l:name="t"/>
    <input type="submit"/>
   </form>
  </body></html>
}

page <#>{request("")}</#>
```

The comprehension in `lookupFactorials` becomes `SELECT … WHERE i <= n ORDER BY i`; the type checker guarantees that translation is possible (a "flat" result of base-typed fields, no recursion or I/O inside). The browser half and the server half come from the same source, and `l:name="t"` is a scoped binding the compiler checks, not a string. In 2006 this was a single-language answer to what React Server Components, tRPC and Prisma split into three tools.

## What makes it different

### A function's location is one keyword, and calls across tiers look local

`client` or `server` after the parameter list pins where a function runs; unannotated functions are compiled for both and run wherever their caller is. **(real, `examples/dictionary/dictSuggest.links`)**

```links
fun completions(pre) server {
  var wordlist = table "wordlist" with (word : String, type : String, meaning : String)
                 from (database "dictionary");
  query [10] { for (w <-- wordlist) where (w.word =~ /^{pre}.*/) orderby (w.word) [w] }
}

fun suggest(pre) client {
  domReplaceChildren(format(completions(lowercase(pre))), getNodeById("suggestions"))
}
```

The JavaScript compiler replaced `completions`' body with a remote-call stub. Locations are run-time hints, not types: a misplaced call fails when it runs ([tiers §2](tiers.md#2-location-annotations)).

### A server-to-client call ships the server's continuation, so the server holds no state

The server cannot call the browser over HTTP, so Links ends the response with "run `showProgress`, then send me back this", where "this" is the server's serialised continuation (the rest of its computation). This is **resumption-passing style**. **(real, `examples/webserver/progress.links`, abridged)**

```links
fun showProgress(count, total) client {
 var percent = 100.0 *. intToFloat(count) /. intToFloat(total);
 replaceNode(<div id="bar" style="width:{floatToString(percent)}%">|</div>, getNodeById("bar"))
}

var one = 1;

fun compute(count, total) server {
 if (count < total) {
  showProgress(count, total);          # server → client → server, nothing kept on the server in between
  compute(count+one, total)
 } else "done counting to " ^^ intToString(total)
}
```

The runtime marshals the interpreter's frames into the HTTP response and resumes them when the browser posts them back. The cost: the payload is plain OCaml `Marshal` output with no MAC, and it names code by IR ids that change on redeploy ([tiers §4](tiers.md#4-a-call-from-server-to-client-resumption-passing)).

### "Can become SQL" is an effect in the type

Code that cannot run inside a database (recursion, I/O, most primitives) carries the **`wild`** effect; `->` is a tame arrow, `~>` a wild one. A query must be tame and return a flat relation, and then it normalises to exactly one SQL query, even when the predicate is a function passed in at run time. **(real, `doc/old/quick-help.pod`, "Database abstraction", and REPL output from "Kinds and subkinding")**

```links
fun selectedShops(pred) {
  for (p <-- parlors) where (pred(p)) e        # pred is inlined into the SQL WHERE clause
}

links> fun (e) {query {e}};
fun : ([(|a::Base)]) -> [(|a::Base)]           # a::Base: fields of base type only, so the result is flat
```

Passing a recursive predicate is rejected at the call site. The error template in the type checker reads "Using the recursive variable `f` makes this term wild … but the currently allowed effects are …" (**real**, `core/typeSugar.ml`). One real application ran 2 SQL queries where its Java original ran 8,995 ([tiers §8](tiers.md#8-the-database-tier-translation-guaranteed-by-an-effect)).

### Records and variants are structural rows, and a label can be declared absent

Records and polymorphic variants need no declaration; a **row variable** (`|r`) stands for "any other fields", and `l-` says "field `l` is not here". **(real, `tests/records.tests` and `examples/extensible-case.links`)**

```links
fun foo(x) { x.a } (foo((a="a", b=2)), foo((a=1, c=3)))
# ("a", 1) : (String, Int)

((x = 3) with x = "four")                      # update may change a field's type
# (x = "four") : (x:String)

# sig add_A : (([|A- |a|]) -> String) -> ([|A:()|a|]) -> String
fun add_A(f) (e) {
  switch (e) {
    case A -> "A"
    case -A as x -> f(x)                       # "anything but A": x's type has A absent
  }
}
```

The same row machinery types effects and session choices. There is no `keyof` or mapped type: rows say "at least these" and "not this", nothing more ([type-system §4](type-system.md#4-rows-records-variants-and-effects-share-one-mechanism)).

### Effect handlers, deep or shallow, resumable many times

User-defined operations live in the same effect row as `wild`. `do Op` performs one; a handler clause `case <Op => k>` receives the continuation `k`, which it may call zero, one or several times. **(real, `examples/handlers/choose.links`)**

```links
fun choice() {
  var x = if (do Choose()) { 2 } else { 4 };
  var y = if (do Choose()) { 8 } else { 16 };
  x + y
}

sig enumerate : (Comp(a, {Choose:Bool |e})) -> Comp([a], {Choose{_} |e})
fun enumerate(m)() {
  handle(m()) {
    case <Choose => k> -> k(true) ++ k(false)  # resume twice: explore both branches
    case x -> [x]
  }
}
```

`enumerate(choice)()` gives `[10, 18, 12, 20]` (worked by hand). `Choose{_}` in the result means "maybe still present", which is how a handler removes an operation from the row. Handlers need `--enable-handlers`, and shallow handlers do not compile to JavaScript ([effects §4](effects.md#4-handlers-deep-shallow-parameterised)).

### Channels carry their protocol in their type

A **session type** describes a conversation: `?Int` receive, `!Int` send, `[&| … |&]` offer a choice, `End` finish; `~Calc` is the other side's view. Endpoints are linear (must be used exactly once), so each step rebinds `s`. **(real, `examples/sessions/calc.links`)**

```links
typename Calc = [&|Add:?Int.?Int.!Int.End, Mul:?Int.?Int.!Int.End|&];

sig calc : (Calc) ~> ()
fun calc(s) {
  offer (s) {
    case Add(s) -> var (x,s) = receive(s); var (y,s) = receive(s); var s = send(x+y,s); close(s)
    case Mul(s) -> var (x,s) = receive(s); var (y,s) = receive(s); var s = send(x*y,s); close(s)
  }
}

sig user : (~Calc) ~> Int
fun user(s) {
  var s = select Mul s;
  var (x, s) = receive(send(6, send(7, s)));
  close(s);
  x
}

user(fork (calc))
```

Sending in the wrong order, skipping `close`, or reusing an old `s` is a type error. Channels work across client and server over WebSockets, and a disconnected peer cancels its channels ([effects §7](effects.md#7-session-types)).

### Linear channels and multi-shot continuations were unsound together; the fix is opt-in

Resuming a continuation twice reuses every channel it captured. Links is where this was found (a segmentation fault in the POPL 2024 paper's example), and where **control-flow linearity** fixed it: an operation marked `=@` has a continuation that must be resumed exactly once. **(real, wiki "Control-flow linearity", with `--track-control-flow-linearity`)**

```links
links> fun g1() {xlin; if (lindo Choose) 42 else 84};
g1 = fun : () {Choose:() =@ Bool|_::Lin}-> Int

links> handle (g1()) {case <Choose =@ r> -> r(true) + r(false)};
<stdin>:1: Type error: Variable r has linear type
    `(Bool) {}~@ Int'
but is used 2 times.
```

The check is proved sound on paper and implemented, but off by default on `master` and on the 2026 `eio` branch ([effects §8](effects.md#8-linear-values-meet-multi-shot-continuations)).

### HTML is a literal, and forms compose as typed values

XML is written as XML, with `{…}` escaping back to Links; the value has type `Xml`. A **formlet** is a form fragment plus the code that turns its fields into a typed value, and formlets nest. **(real, `doc/old/quick-help.pod`, "Formlets")**

```links
fun dateFormlet(msg) {
  formlet <#>
    {stringToXml(msg)} <br />
    Day:   {inputInt -> day}
    Month: {inputInt -> month}
    Year:  {inputInt -> year}
  </#>
  yields { Date(day, month, year) }
}

formlet
  <table><tr>
    <td>{dateFormlet("Arrival") -> arrival}</td>
    <td>{dateFormlet("Departure") -> departure}</td>
  </tr></table>
yields Itinerary(arrival, departure)
```

Field names are generated, never written; `dateFormlet : (String) -> Formlet([|Date:(Int, Int, Int)|])`. The `Xml` type does not track element structure ([metaprogramming §5](metaprogramming.md#5-xml-literals-typed-embedded-syntax)).

### Processes have typed mailboxes and can live on either tier

Erlang-style processes: `spawn { … }` returns a process id typed by what its mailbox accepts, `pid ! msg` sends, `receive { case … }` takes the next message. `spawnClient` starts one in the browser. **(real, wiki "Model-View-Update", the "vanilla Links" version, abridged; `getProp`, `setProp` and `reverseString` are defined there)**

```links
fun mainPage() {
  fun handleEvents() {
    receive {
      case UpdateLabel ->
        setProp("label", "innerHTML", reverseString(getProp("toReverse", "value")));
        handleEvents()
    }
  }
  var evtHandler = spawnClient { handleEvents() };
  page <html><body>
    <input type="text" id="toReverse" l:onkeyup="{evtHandler ! UpdateLabel}"></input>
    <div id="label"></div>
  </body></html>
}
```

Sending `evtHandler` a message it has no case for is a type error, not a dropped message ([effects §6](effects.md#6-concurrency-processes-and-mailboxes)).

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| One source for browser, server and database | `client`/`server` annotations, CPS JavaScript, run-time SQL generation | Tier mistakes surface at run time; the server is an interpreter |
| A compile-time "this is one SQL query" guarantee, with higher-order query abstraction | `wild` effect, `Base` subkind, a normalisation theorem | No recursion or most primitives inside queries; flat results unless `query nested` |
| No server session state for server→client calls | The continuation travels in the page | Unauthenticated, unversioned payloads |
| Structural records and variants without declarations | Rémy-style rows with presence and absence | Error messages mention rows and presence variables |
| User-defined effects with multi-shot handlers | Effect rows plus deep/shallow/parameterised handlers | A flag to enable; shallow handlers server-only |
| Typed protocols between processes, including client↔server | Linear session types | Rebinding every endpoint; soundness with handlers is opt-in |
| Typed, composable forms | Formlets as an applicative | `Xml` itself is untyped beyond `Xml` |
| Each feature backed by a paper calculus with proofs | Two decades of Edinburgh research | Paper proofs only; the OCaml implementation is tested, not checked against them |

## Where it falls short

- Locations are not in types, so a DOM call on the server or a server-only primitive on the client is found at run time ([tiers §2](tiers.md#2-location-annotations)).
- Serialised continuations and closure environments are unauthenticated `Marshal`/JSON, and a database value sent to the client includes its connection string ([tiers §4.2](tiers.md#42-security-implications)).
- In-flight continuations name code by IR ids, so any redeploy can break or misdirect them ([tiers §4.3](tiers.md#43-versions-and-redeploys)).
- The fix for multi-shot handlers duplicating channels exists but is off by default ([effects §8](effects.md#8-linear-values-meet-multi-shot-continuations)).
- Handlers, session exceptions, switch functions and query normalisers are switched by flags and settings files, so program meaning depends on configuration ([tooling §2](tooling.md#2-configuration)).
- No overloading (`+.` for floats), no arrays, no type classes, and `Int` differs between tiers ([type-system §1](type-system.md#1-values-and-data)).
- The interpreted server built pages about 5× slower than Java in the one case study ([runtime §9](runtime.md#9-performance-evidence)).
- No release since 2023-11, a manual with many `TODO` pages, no language server ([tooling §7](tooling.md#7-documentation), [§8](tooling.md#8-project-status-and-activity)).

## Try reading this

A dictionary editor: a table with a read-only key, server functions that query and update it, client functions that edit the page, and a client-side process that serialises user actions. **(real, `examples/dictionary/dictSuggestUpdate.links`, abridged and reflowed: styles, `deleteDef`, `addForm` and some markup removed)**

```links
var defsTable =
  table "definitions" with (id:String, word:String, meaning:String)
  where id readonly from database "dictionary";

fun newDef(def) server { insert defsTable values (word, meaning) [def] }
fun updateDef(def) server {
  update (d <-- defsTable) where (d.id == def.id) set (meaning=def.meaning)
}
fun completions(s) server {
  if (s == "") []
  else query [10] {
    for (def <-- defsTable) where (def.word =~ /^{s}.*/) orderby (def.word) [def]
  }
}

fun redraw(xml, defId) { domReplaceChildren(xml, getNodeById("def:" ^^ defId)) }

mutual {
  fun editDef(def) client {
    redraw(
      <form method="POST"
         l:onsubmit="{ var def = (id=def.id, word=w, meaning=m); updateDef(def);
                       redraw(formatDef(def), def.id) }">
        <input l:name="w" value="{def.word}"/>
        <textarea l:name="m" rows="5" cols="80">{stringToXml(def.meaning)}</textarea>
        <button type="submit">Update</button>
      </form>,
      def.id)
  }
  fun formatDef(def) { <span l:onclick="{editDef(def)}">{stringToXml(def.meaning)}</span> }
}

fun format(defs) {
  <table>{ for (def <- defs)
     <tr><td>{stringToXml(def.word)}</td><td id="def:{def.id}">{formatDef(def)}</td></tr> }
  </table>
}
fun suggest(s) client { domReplaceChildren(format(completions(s)), getNodeById("suggestions")) }

fun main() {
  var manager = spawnClient {
    fun receiver(s) {
      receive {
        case Suggest(s) -> suggest(s); receiver(s)
        case NewDef(def) -> newDef(def); if (s <> "") suggest(s) else (); receiver(s)
      }
    }
    receiver("")
  };
  page
   <html><body>
     <form l:onkeyup="{manager!Suggest(s)}">Search: <input type="text" l:name="s"/></form>
     <div id="suggestions"/>
   </body></html>
}
main()
```

Things to notice: no type annotations anywhere (all inferred, including the table's three row types), `mutual { … }` for the two functions that call each other, `insert … values (word, meaning)` checked against the table's writable row (`id` is read-only), and no test: Links programs are tested by the repository's own expected-output harness, not an in-language test construct.

## Where to go next

| Page | What it answers |
| --- | --- |
| [syntax](syntax.md) | Every construct of the surface syntax, with code |
| [assessment](assessment.md) | Status, what to take and leave, open questions, sources |
| [tiers](tiers.md) | Location annotations, RPC, resumption passing, what crosses tiers, security and redeploys, the database tier, formlets, MVU, comparisons with Ur/Web, Wing and React Server Components |
| [type-system](type-system.md) | Rows with absence, polymorphic variants, FreezeML, kinds and subkinds, linearity, session types, modules, soundness holes |
| [metaprogramming](metaprogramming.md) | What is absent, derived table rows, query as quotation by types, XML literals, formlets, embedded forms |
| [effects](effects.md) | Effect rows, `wild` and `hear`, handlers, errors and session exceptions, processes, session types, control-flow linearity |
| [runtime](runtime.md) | Pipeline and IR, the CEK interpreter, CPS JavaScript, the WasmFX branch, serialisation, performance evidence |
| [memory](memory.md) | Host GCs, where suspended state lives, runtime-managed lifetimes, linearity for channels, six small tasks |
| [verification](verification.md) | What the types guarantee, the calculi and theorems, where the implementation departs, testing |
| [tooling](tooling.md) | opam, settings and flags, REPL, web server, editors, tests, documentation, project status |
