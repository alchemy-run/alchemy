# Links: tiers (client, server, database)

Links lets one program run on three machines. A function marked `client` runs in the browser (compiled to JavaScript), a function marked `server` runs on the server (interpreted by an OCaml evaluator), and a comprehension over a table runs in the database (normalised to one SQL query). A call from one tier to another looks like an ordinary call. Underneath, a client-to-server call is an HTTP request, and a server-to-client call is implemented by serialising the server's continuation into the HTTP response and resuming it when the browser posts it back, so the server holds no state between requests (the 2006 design). Locations are runtime hints, not types; translatability to SQL is a type (the `wild` effect). Since 2019 Links also runs a persistent server with WebSockets, location-transparent process IDs and session-typed channels. This is the page that matters most for a language with deploy-time and run-time stages. Back to [overview](overview.md).

Version read: Links `master` at `7100e28` (2025-06-20, last commit; release 0.9.8 of 2023-11-16) and the unreleased `eio` branch (25 commits ahead, last commit 2026-12-13). Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not compiled. Nothing was run.

---

## 1. One program, three tiers

The dictionary example from the Links repository: two `server` functions touch the database, one `client` function edits the page, and nothing says how they talk. **(real, `examples/dictionary/dictSuggestUpdate.links`, abridged)**

```links
var defsTable =
  table "definitions"
  with (id:String, word:String, meaning:String)
  where id readonly from database "dictionary";

fun completions(s) server {
  if (s == "") []
  else {
    query [10] {
      for (def <-- defsTable)
       where (def.word =~ /^{s}.*/)
       orderby (def.word)
        [def]
    }
  }
}

fun updateDef(def) server {
  update (d <-- defsTable)
   where (d.id == def.id)
    set (meaning=def.meaning)
}

fun editDef(def) client {
  redraw(
    <form method="POST"
       l:onsubmit="{ var def = (id=def.id, word=w, meaning=m); updateDef(def);
                     redraw(formatDef(def), def.id) }">
      <input l:name="w" value="{def.word}"/>
      <textarea l:name="m">{stringToXml(def.meaning)}</textarea>
      <button type="submit">Update</button>
    </form>,
    def.id)
}
```

The 2006 paper gives the SQL the `completions` comprehension becomes; `=~ /s.*/` turns into `LIKE`, `take(10, …)` into `LIMIT`. **(real, Cooper et al. 2006 §2.1)**

```sql
SELECT def.meaning AS meaning, def.word AS word
FROM definitions AS def
WHERE def.word LIKE '{s}%'
ORDER BY def.word ASC
LIMIT 10 OFFSET 0
```

| Tier | What runs there | How it gets there |
| --- | --- | --- |
| Browser | `client` functions, unannotated functions called from client code, event handlers, `spawnClient` processes | Whole program compiled to CPS JavaScript and sent with the page |
| Server | `server` functions, unannotated functions called from server code, the page generator | IR interpreted by `core/evalir.ml` |
| Database | A `query { … }` block or a comprehension with a `<--` generator | Normalised and printed as SQL at run time; the effect system guarantees it is possible |

## 2. Location annotations

A **location annotation** (`client` or `server` after the parameter list) says "this function must run there". The 2006 paper: "If a top-level function definition does not have a location annotation then it will be compiled for both the client and the server" (Cooper et al. 2006 §2.1). Since 0.9.7 annotations are also allowed on local and anonymous functions (CHANGES.md).

The location lives in the IR, not in the function's type. **(real, `core/commonTypes.ml`)**

```ocaml
module Location = struct
  type t = Client | Server | Unknown
```

The interpreter turns a reference to a `client` function into a by-name client function value; everything else is a server function pointer. **(real, `core/evalir.ml`)**

```ocaml
let lookup_fun_def f =
  match lookup_fun f with
  | Some (_finfo, _, None, location) ->
    begin match location with
    | Location.Server | Location.Unknown -> Some (`FunctionPtr (f, None))
    | Location.Client -> Some (`ClientFunction (Js.var_name_var f))
    end
```

The JavaScript compiler replaces the body of every `server` function with a remote-call stub. **(real, `core/irtojs.ml`, abridged)**

```ocaml
match fn_location with
| Location.Client | Location.Unknown ->
    snd (generate_computation body_env fn_body (K.reflect (Code.Var __kappa)))
| Location.Server -> return (generate_remote_call f xs_names (Code.Dict []))
```

Built-in primitives carry their own location (`` `Client``, `` `Server``, or both), and server-only primitives called from client code get the same stub (`prim_server_calls` in `irtojs.ml`). Because location is not a type, a mistake is found at run time. Calling a client function from server code outside a browser request fails like this. **(real, `core/evalir.ml`)**

```ocaml
if not(Settings.get webs_running) then
  raise (Errors.forbidden_client_call name "outside of web mode");
if not(RequestData.is_ajax_call (RequestData.get_cgi_parameters req_data)) then
  raise (Errors.forbidden_client_call name "before server page is ready");
```

The Polymorphic RPC Calculus paper states the same point: "in Links, location attributes are hints that are used at run-time rather than part of the type as in the typed RPC calculus" (Choi, Cheney, Fowler, Lindley, SCP 2020). That calculus and its typed slicing compilation (PPDP 2021) put locations in function types (`Unit -s-> String`) with location polymorphism and monomorphisation. Those calculi are not implemented in Links as read.

| Question | Links' answer |
| --- | --- |
| Where does an unannotated function run? | Wherever its caller runs; it is compiled for both |
| Can the checker reject "client code reads the database"? | No. A server primitive called on the client becomes an RPC |
| Can the checker reject "server code touches the DOM"? | No. It fails at run time (`ForbiddenClientCall`) or with "Cannot make alien call on the server" (`tests/alien.tests`) |
| Is location inferred? | No; annotated, and defaulted to "both" |

## 3. A call from client to server

A client-to-server call is an HTTP POST naming the function by its integer IR variable, with JSON arguments and, for a closure, its JSON environment. The server decides how to run it from those three fields. **(real, `core/webif.ml`, abridged)**

```ocaml
let parse_remote_call (valenv, _, _) cgi_args =
  let fname = Utility.base64decode (assoc "__name" cgi_args) in
  let args = Utility.base64decode (assoc "__args" cgi_args) in
  let args = Value.untuple (U.Value.load (Yojson.Basic.from_string args)) in
  let fvs = U.Value.load (Yojson.Basic.from_string
              (Utility.base64decode (assoc "__env" cgi_args))) in
  let i_fname = int_of_string fname in
  let func,args =
    match Lib.is_primitive_var i_fname, fvs with
    | true, `Record [] -> `PrimitiveFunction (Lib.primitive_name i_fname, Some i_fname), args
    | false, `Record [] -> …  `FunctionPtr (i_fname, None), args
    | _ -> `FunctionPtr (i_fname, Some fvs), args
  in
  RemoteCall (func, valenv, args)
```

`U` is `Serialisation.UnsafeJsonSerialiser`. In this code the request names any function or primitive by id; I found no check that the id is a `server` function the client program could have called. The result goes back as base64 JSON.

## 4. A call from server to client: resumption passing

The server cannot call the browser: HTTP only lets the browser ask. Links makes `server f` → `client g` → back to `f` work by ending the HTTP response with "call `g` with these arguments, then resume this continuation", and the browser posts the result together with the continuation. The paper calls this **resumption-passing style**: continuation-passing style (every function takes "the rest of the computation" as an extra argument) where the server's rest-of-computation travels to the client as data. **(real, Cooper et al. 2006, Fig. 11, redrawn)**

```
 source language: call/return            implementation: request/response
 ───────────────────────────────          ────────────────────────────────────────────
 Client          Server                    Client                          Server
 main ──call f──▶ f                        main ── {Call f} ─────────────▶ f
                  │──call g──▶ (client g)       ◀── {Call g, k} ──────────  (server keeps nothing)
                  │◀─return r─              g runs
 main ◀─return s─ f                        ──── {Continue r, k} ────────▶ k(r)
                                           main ◀── {Return s} ──────────
```

The stub on the server side aborts the request with a "call package". **(real, `core/evalir.ml`, abridged)**

```ocaml
let serialize_call_to_client req_data ((continuation : continuation), name, args) =
  ...
  Json.jsonize_call st (Serialisation.MarshalSerialiser.Continuation.save continuation) name args

let client_call req_data name cont args =
  ...
  let call_package = Utility.base64encode @@ serialize_call_to_client req_data (cont, name, args) in
  Proc.abort ("text/plain", call_package)
```

The package is `{__continuation, __name, __args}` (`core/json.ml`, `jsonize_call`). The browser evaluates the named function, then posts `__continuation=…&__result=…` (`lib/js/jslib.js`, around line 1149), and the server resumes. **(real, `core/webif.ml`)**

```ocaml
| ClientReturn (cont, arg) ->
    Proc.resolve_external_processes arg;
    Eval.apply_cont cont valenv arg >>= fun (_, result) -> ...
```

The 2006 progress bar uses this: the server loop calls a client function on every iteration, and "no state whatsoever is maintained on the server when computation is moved to the client". **(real, `examples/webserver/progress.links`)**

```links
fun showProgress(count, total) client {
 var percent = 100.0 *. intToFloat(count) /. intToFloat(total);
 replaceNode(<div id="bar" style="width:{floatToString(percent)}%; background-color: black">|</div>,
             getNodeById("bar"))
}

fun compute(count, total) server {
 if (count < total) {
  showProgress(count, total);
  compute(count+one, total)
 } else "done counting to " ^^ intToString(total)
}
```

### 4.1 What a serialised continuation contains

The server interpreter's continuation is a list of **frames** (one per pending `let`, each a code pointer plus local variables). Serialisation keeps each frame's IR variable id and its non-global local environment; the code is not sent, and globals are reattached from the running program on load. **(real, `core/serialisation.ml`)**

```ocaml
type compressed_t = Ir.var * E.compressed_t       (* a frame: code id + locals *)

let compress frame =
  let (_, var, locals, _) = F.decompose frame in
  (var, E.compress locals)

let decompress ?(globals=Env.empty) (var, env) =
  let scope = Tables.find Tables.scopes var in
  let body = Tables.find Tables.cont_defs var in
  ...
```

Values inside are a closed set; functions are `FunctionPtr (var id, environment)`, client functions are names, and continuations nest. **(real, `core/serialisation.ml`, abridged)**

```ocaml
type compressed_t = [
  | compressed_primitive_value          (* Bool, Char, Float, Int, XML, String, Table, Database, DateTime *)
  | `Lens of string * string
  | `List of compressed_t list
  | `Record of (string * compressed_t) list
  | `Variant of string * compressed_t
  | `FunctionPtr of (Ir.var * compressed_t option)
  | `PrimitiveFunction of string
  | `ClientDomRef of int | `ClientFunction of string | `ClientClosure of int
  | `Continuation of K.compressed_t
  | `Resumption of K.compressed_r
  | `Alien ]
```

This is **defunctionalisation** (replacing each function value with a tag naming its code plus its free variables; Reynolds 1972). The paper names the assumption that makes it work: "we assume that the program itself is fixed over time. Then we can defunctionalize the continuation object, replacing functions with unique identifiers" (Cooper et al. 2006 §3.2).

The encoding on the wire is OCaml's `Marshal`, base64-encoded. **(real, `core/serialisation.ml`)**

```ocaml
module MarshalSerialiser : S = struct
  let marshal compress x =
    let cx = compress x in
    let pickle = Marshal.to_string cx [] in
    Debug.eval_l (lazy (if String.length pickle > 4096
             then Printf.fprintf stderr "Marshalled continuation larger than 4K\n%!"));
    Utility.base64encode pickle

  let unmarshal decompress s =
    let data = Marshal.from_string (Utility.base64decode s) 0 in
    decompress data
```

### 4.2 Security implications

The 2006 paper and the formlets paper ("we do not dwell on security issues") do not discuss what a hostile browser can do with these payloads. Reading the source, on `master` and on the `eio` branch:

| Payload | Where | What protects it | Consequence (my reading) |
| --- | --- | --- | --- |
| Server continuation (`__continuation`, `_k`) | `MarshalSerialiser` in `serialisation.ml`; loaded by `webif.ml` | Nothing found: no MAC, signature or encryption | The browser can replay, edit or forge a continuation. OCaml's manual warns that "marshaling is currently not type-safe" and "Anything can happen at run-time if the object in the file does not belong to the given type", so a forged payload is also a memory-safety exposure of the server |
| Closure environment of a server function sent to the client (event handlers, values) | `jsonize_value'` in `json.ml`, `"environment"` field | Plain JSON | Captured server values are visible to the user and come back editable (`__env` in §3) |
| Function to call (`__name`) | `parse_remote_call` | Integer id, no allow-list found | Any server function or primitive id can be named |
| A `Database` value reaching the client | `json_of_db` in `json.ml` | Nothing; the source comment says so | Driver, database name and the `args` string (`host:port:user:password`) are sent |

The comment in the source, above `json_of_db`: **(real, `core/json.ml`)**

```ocaml
(*
  SL:
    Having implemented jsonisation of database values, I'm now
    unsure if this is what we really want. From a security point
    of view it certainly isn't a very good idea to pass this kind of
    information to the client.
*)
```

The `eio` branch (2026-12) appends a one-use mailbox token to the marshalled continuation and adds per-document private keys released by a `pagehide` beacon, which bounds the lifetime of suspended callbacks and mailboxes (`HANDOVER.md`, "Abandoned HTTP-only callbacks"). The continuation itself is still `Marshal` output (`serialisation.ml` on `eio`, lines 316–351). A security-focused variant, SELinks (Corcoran, Swamy, Hicks), is listed on the project site as past work; it was not read.

For comparison, React Server Components' "use server" functions solve the same problem with keys. **(real, Next.js "Data security" guide, 2026-11)**

> the captured variables are sent to the client and back to the server when the action is invoked. To prevent sensitive data from being exposed to the client, Next.js automatically encrypts the closed-over variables. A new private key is generated for each action every time a Next.js application is built. This means actions can only be invoked for a specific build.

and Next.js gives each action "encrypted, non-deterministic IDs … periodically recalculated between builds". Ur/Web refuses to serialise functions into URLs at all ([Ur/Web typed web §4](../urweb/typed-web.md#4-links-a-link-is-a-function-call)).

### 4.3 Versions and redeploys

A serialised frame names code by IR variable id and is resolved against the running program's tables (`Tables.cont_defs`). Nothing in the payload names the program version. (analysis) A redeploy that renumbers IR variables therefore makes every in-flight continuation, closure environment and remote-call id either fail to load or, worse, resolve to different code; the "program fixed over time" assumption is exactly the assumption a deploy breaks. Next.js answers with per-build keys (old payloads are rejected); Unison with content hashes (old payloads keep their meaning); Links with neither.

## 5. Which values may cross

What crosses from server to client is decided by the JSON encoder at run time, not by a type. **(real, `core/json.ml`)**

```ocaml
let rec jsonize_value' : Value.t -> Yojson.Basic.t = function
  | `Lens dl -> json_of_lens dl
  | `PrimitiveFunction _ | `Resumption _ | `Continuation _ | `Socket _ as r ->
      raise (Errors.runtime_error ("Can't jsonize " ^ Value.string_of_value r));
  | `FunctionPtr (f, fvs) ->
    let (_, _, _, location) = Tables.find Tables.fun_defs f in
    let fields = [ ("func", `String (Js.var_name_var f)); ("location", jsonize_location location) ] in
    let fields' = match fvs with
      | None -> fields
      | Some fvs -> ("environment", jsonize_value' fvs) :: fields in
    lit ~tag:"FunctionPtr" fields'
  ...
```

| Value | Server → client | Client → server |
| --- | --- | --- |
| Int, Float, Bool, Char, String, records, variants, lists, XML | JSON | JSON |
| Server closure | `FunctionPtr` + JSON environment; the client runs its JS version, or RPCs it if `server` | Same, as `__env` |
| Client closure | By name or index | By name or index |
| Process id, access point, session endpoint | Location-tagged ids, routed by the server | Same |
| Table handle, database | JSON including connection string | JSON, reconnects on decode |
| Server continuation | Only as the opaque `__continuation` | Echoed back |
| Resumption (handler continuation), primitive function, socket | Run-time error "Can't jsonize" | — |

`Int` deserves a footnote: on the server it is an OCaml `int`, on the client a JavaScript number with integer division as `Math.floor(l / r)` (`irtojs.ml`, lines 409–431). The same expression can give different answers on the two tiers past 2⁵³.

## 6. Pages, event handlers and `spawnClient`

Since 0.6 pages are always generated on the server, and may embed event handlers and processes to run on the client. **(real, wiki "Web page generation")**

> In particular, they may include embedded event handlers implemented by processes which are spawned on the server, serialised, and sent to the server along with the body of the web page. In order to spawn a process on the server that needs to run on the client, use the `spawnClient` keyword in place of `spawn`.

("sent to the server" in the wiki means sent to the client.) An `l:on…` attribute is code that does not run when the XML is built; it becomes a handler closure, collected into the page's JSON state by `ResolveJsonState.add_value_information`. **(real, wiki "Model-View-Update", the "vanilla Links" version)**

```links
fun mainPage() {
  fun handleEvents() {
    receive {
      case UpdateLabel ->
        var value = getProp("toReverse", "value");
        setProp("label", "innerHTML", reverseString(value));
        handleEvents()
    }
  }
  var evtHandler = spawnClient { handleEvents() };
  page
    <html><body>
      <form><input type="text" id="toReverse" l:onkeyup="{evtHandler ! UpdateLabel}"></input></form>
      <div id="label"></div>
    </body></html>
}

fun main() {
  addRoute("/", fun(_) { mainPage() });
  servePages()
}
main()
```

`l:name` binds an input's value to a variable in scope of the form's `l:onsubmit`; the 2006 paper notes the check is static ("a static error is raised if a name is used outside of its scope") and that the mechanism "does not support any abstraction in building forms", which formlets (§10) fix.

## 7. The persistent server: processes, sockets, distribution

Fowler et al. (POPL 2019, §5) describe the move: "Earlier versions of Links invoked a fresh copy of the server per server request and communication between client and server was via RPC calls … Links now adopts a persistent application server model, incorporating client-server communication using session-typed channels." A process id names a process on either side; `spawnAt(here(), …)` and `spawnAt(there(), …)` choose. **(real, wiki "Distribution", abridged)**

```links
module Client {
  fun mainPage(serverPid) {
    var _ = spawnClient {
      fun loop(n) {
        var ourPid = self();
        if (n > 0) {
          serverPid ! Hi(ourPid);
          receive { case x -> print("Received hello!"); loop(n - 1) }
        } else { print("Done!") }
      }
      loop(5)
    };
    page <html><h1>Hi!</h1></html>
  }
}

module Server {
  fun go() {
    spawn { fun loop() { receive { case Hi(pid) -> pid ! Hello; loop() } } loop() }
  }
}

fun main() {
  var serverPid = Server.go();
  addRoute("/", fun (_, _) { Client.mainPage(serverPid) } );
  serveWebsockets();
  servePages()
}
main()
```

Session channels are location-transparent too: the server keeps `Endpoint ID ↦ Location` and `Client ID ↦ [Channel]`, routes client-to-client traffic through itself, and on a WebSocket close "all channels associated with the client are cancelled" so blocked peers raise exceptions (Fowler et al. 2019 §5.3). Their chat example types the whole protocol, including who may say what after joining. **(real, Fowler et al. 2019, Fig. 10)**

```links
typename ChatClient = !Nickname.
  [&| Join: ?(Topic, [Nickname], ClientReceive).ClientSend,
      Nope: End |&];
typename ClientReceive =
  [&| Join : ?Nickname.ClientReceive,
      Chat : ?(Nickname, Message).ClientReceive,
      NewTopic : ?Topic.ClientReceive,
      Leave : ?Nickname.ClientReceive |&];
typename ClientSend =
  [+| Chat : ?Message.ClientSend,
      Topic : ?Topic.ClientSend |+];
typename ChatServer = ~ChatClient;
```

There are now two models side by side: the stateless RPC/continuation path for page code and server-to-client calls, and the stateful process/channel path over WebSockets. The 2006 paper chose the first for scalability ("our implementation requires no server resources unless the server is actively doing work"); the 2019 paper chose the second to avoid "the inversion of control inherent in RPC-style systems". The `eio` branch notes the cost of keeping both: an HTTP-only client that abandons a callback "can remain until runtime shutdown" unless the browser's `pagehide` beacon arrives (`HANDOVER.md`).

## 8. The database tier: translation guaranteed by an effect

A comprehension (`for (x <- xs) body`, a loop whose body returns a list, concatenated) over a table (`<--`) or inside `query { … }` must become exactly one SQL query, or the program does not type-check. The rule is an effect: code that cannot run in SQL has the **`wild`** effect (general recursion, I/O, most primitives), and a query body must be **tame** (not wild) and return a flat relation. **(real, Lindley & Cheney, TLDI 2012, §1.3)**

```
filterEmployees =
  λp. query
    (for (e ← asList employees)
     where (p(e))
     [⟨name = e.name⟩])

filterEmployees(λe. (e.salary < 20000))          -- one SQL query
filterEmployees(λe. primes(e.salary) > 2000)     -- type error: primes is wild
```

In Links source, a straight arrow `->` is tame and a squiggly arrow `~>` is wild, so the types say what may be pushed into SQL. **(real, quick-help, "Kinds and subkinding")**

```links
links> fun (e) {query {e}};
fun : ([(|a::Base)]) -> [(|a::Base)]
```

`a::Base` is **subkinding**: a row variable that may only be instantiated with fields of base type (`Int`, `Bool`, `Float`, `Char`, `String`), so a query's result is a flat table. Why recursion is excluded: "the normalisation procedure necessarily reduces under lambdas and inlines everything. We cannot fully inline the call to primes without a concrete value for e.salary, which is only available after the database has been queried" (TLDI 2012 §1.3).

Table types carry three rows: readable, writable, needed on insert. **(real, quick-help, "Table constraints")**

```links
links>
  var t = table "people" with (id:Int, name:String, nationality:String)
                         where id readonly, nationality default from db;
t = (table people) :
  TableHandle((id:Int,name:String,nationality:String),
              (name:String,nationality:String),
              (name:String))
```

Nested results run as a fixed number of flat queries, one per collection type in the result ("query shredding", SIGMOD 2014). **(real, wiki "Nested query results")**

```links
query nested {
  for (d <-- departments)
  [(dept = d.name, emps = for (e <-- employees)
                          where(d.name == e.dept)
                          [e.name])]
}
```

The case study that reimplemented the IUPHAR/BPS Guide to Pharmacology front end in Links (13,812 lines, five months) measured the effect: the disease list took 2 queries in Links against 8,995 in the Java original, the ligand list 2 against 30,479; median page build time was higher in Links (465 ms against 86 ms on the object page) because the server is an interpreter (Fowler, Harding, Sharman, Cheney 2020, §4.2).

| Database feature | Status (CHANGES.md, wiki) |
| --- | --- |
| Flat queries with `where`, `orderby`, `take`/`drop` | Default |
| `query nested` (shredding) | Needs SQL:1999 `ROW_NUMBER`; PostgreSQL, recent SQLite/MySQL |
| Grouping and aggregation (set/bag mixing) | Experimental, `mixing_norm=on` (0.9.8) |
| Relational lenses (updatable views) | Flag `relational_lenses=true` (0.8+) |
| Temporal tables (`valid`, `vt_insert`, `tt_insert`) | 0.9.6+ |
| Provenance (`where`- and lineage-provenance) | Research extensions (Fehrenbach & Cheney 2018) |

## 9. Concurrency in the browser

JavaScript had no threads, so the compiler emits **CPS** (every function takes its continuation as an argument) and wraps every application in a yield that occasionally gives up the stack. **(real, Cooper et al. 2006, Fig. 12)**

```javascript
function _yield(f, a, k) {
  ++_yieldCount;
  if ((_yieldCount % _yieldGranularity) == 0) {
    if (!_handlingEvent) {
      var current_pid = _current_pid;
      setTimeout((function() { _current_pid = current_pid; f(a, k) }), _sched_pause);
    } else {
      throw new _Continuation(function () { f(a,k) });
    }
  } else {
    return f(a,k);
  }
}
```

Event handlers run synchronously in the main process with a trampoline; the paper's convention is that a handler only sends a message or spawns. The 2006 paper measured CPS output "within an order of magnitude of equivalent hand-written JavaScript versions"; a 2025 internship measured the CPS JavaScript backend at about twice the interpreter's run time on three benchmarks (§ [runtime](runtime.md#4-the-javascript-backend)).

## 10. Formlets: typed, composable forms

A **formlet** is a form fragment together with the code that turns its submitted fields into a typed value; formlets compose like functions. The `{ f -> x }` binding names the value a sub-formlet yields. **(real, quick-help, "Formlets")**

```links
fun dateFormlet(msg) {
  formlet <#>
    {stringToXml(msg)} <br />
    Day:   {inputInt -> day}
    Month: {inputInt -> month}
    Year:  {inputInt -> year}
  </#>
  yields {
    Date(day, month, year)
  }
}

formlet
  <table><tr>
    <td>{dateFormlet("Arrival") -> arrival}</td>
    <td>{dateFormlet("Departure") -> departure}</td>
  </tr></table>
yields
  Itinerary(arrival, departure)
```

`dateFormlet : (String) -> Formlet([|Date:(Int, Int, Int)|])`, and `render(f, handler)` places a formlet in a page with the function that receives its value. The "idiom's guide" paper defines formlets as an applicative functor ("idiom") built from a name-generation, an accumulation and an environment idiom, so the field names are generated and never written by the programmer (Cooper, Lindley, Wadler, Yallop 2008).

## 11. Model-View-Update on the client

Since 0.9 an Elm-style library (`Mvu`, `MvuHTML`, `MvuAttrs`, `MvuEvents`) replaces imperative DOM code: a view function from model to HTML, an update function from message and model to model, and a diffing runtime. **(real, wiki "Model-View-Update", abridged)**

```links
typename Model = (contents: String);
typename Message = [| UpdateBox: String |];

fun updt(msg, model) { switch (msg) { case UpdateBox(newStr) -> (contents = newStr) } }

fun view(model) {
  div(ae, form(ae, input(type("text") +@ onKeyUp(fun(str) { UpdateBox(str) }), he)) +*
          div(ae, textNode(reverseString(model.contents))))
}

fun mainPage() {
  runSimple("placeholder", (contents=""), view, updt);
  page <html><body><div id="placeholder"></div></body></html>
}
```

Fowler's "Model-View-Update-Communicate" (ECOOP 2020) adds session-typed channels to this architecture as a formal calculus; it was read only for its abstract here.

## 12. Comparisons

| | Links | Ur/Web | Wing | Alchemy today | React Server Components |
| --- | --- | --- | --- | --- | --- |
| Where a function runs | `client`/`server` annotation, else both | Whole-program reachability ([Ur/Web §10](../urweb/typed-web.md#10-tiering-one-source-two-targets)) | `inflight` in the type ([Wing phases §2](../wing/phases.md#2-phase-modifiers)) | Outer vs inner Effect; `RuntimeContext` in the inner type | `"use client"` / `"use server"` module and function directives |
| Checked by | Run time | Compiler (analysis) | Type checker | Type checker (for `RuntimeContext`) | Bundler (module graph), runtime for values |
| A call across | RPC, or server→client via shipped continuation | RPC (`rpc`), links as calls | Inflight clients over cloud APIs | Binding clients | POST to an action id |
| Server state between calls | None (continuation in the page) or a persistent process | None (database) | Cloud resources | Cloud resources | None (encrypted closure in the page) |
| Captured server values sent to the client | Plain JSON / `Marshal`, unauthenticated | Serialised into URLs; functions refused | Lifted at deploy into env/IAM ([Wing §6.2](../wing/phases.md#62-what-can-be-captured)) | Bound at deploy into env/IAM | AES-encrypted, per-build key |
| Database tier | Comprehensions, translatability as an effect | Typed SQL DSL | None | None (SDK calls) | None (library) |

Two further reference points:

- Wing and Alchemy separate **when** code runs (deploy vs run time); Links separates **where** it runs, at one time. The serialised continuation is Links' answer to "a run-time value must reach another machine", and [design.md §8.2](../../design.md#82-closure-serialization) has the same problem for deploy-time captures.
- Scala 3 quotes and Zig `comptime` separate stages with types or keywords ([perspectives/metaprogramming.md §2.9](../../perspectives/metaprogramming.md#29-deploy-time-as-a-stage-wings-preflight-and-inflight) puts Wing in that frame). Links' query translation is the one place it stages by type: the `wild` effect marks what cannot be moved to the database.

## 13. Options this suggests

| Option | What Links shows | Cost |
| --- | --- | --- |
| Locations as runtime hints, defaulting to "both" | Very little annotation; most helpers just work on either side | The checker cannot reject a DOM call on the server or a database call shipped to the browser |
| Locations (or stages) in types, as in the typed and polymorphic RPC calculi | The calculi exist with soundness proofs and a monomorphising slicing compiler | Location polymorphism and an inference story the language must carry |
| Translatability as an effect (`wild`) | A higher-order query abstraction is accepted only if it compiles to one SQL query | One more effect in every signature; recursion banned in queries |
| An effect row as a deployment target test | The same idea extends: "this closure may run on Lambda" iff its row is a subset of Lambda's capabilities | Needs every primitive's location in its effect |
| Stateless server via shipped continuations | Server memory is free between interactions | Payloads must be authenticated (Next.js uses per-build keys) and versioned; Links does neither |
| Defunctionalised closures keyed by IR ids | Small payloads | Breaks on any redeploy; content-addressed ids (Unison) or per-build keys are the alternatives |
| Two transports (stateless RPC and persistent sockets) | Each fits a different app | Two lifecycles; abandoned callbacks need explicit cleanup (`eio` branch) |
| Typed protocols for client–server traffic (session types) | Protocol mismatches and unused endpoints are compile errors | Linearity, and a story for disconnection (exceptions that cancel channels) |

## Sources

Source code (`github.com/links-lang/links`, shallow clone of `master` at `7100e2891346b5bae483fe9a02791c900047388a`, 2025-06-20; files fetched from branch `eio`, last commit 2026-12-13):

- `core/commonTypes.ml` (Location), `core/evalir.ml` (`lookup_fun_def`, `client_call`, `serialize_call_to_client`), `core/irtojs.ml` (remote-call stubs, `prim_server_calls`, integer operators lines 409–447, backend selection), `core/webif.ml` (`parse_remote_call`, `parse_client_return`, `perform_request`), `core/serialisation.ml` (frame/value compression, `MarshalSerialiser`, `UnsafeJsonSerialiser`), `core/json.ml` (`jsonize_value'`, `json_of_db` and its comment, `jsonize_call`), `core/resolveJsonState.ml`, `core/requestData.ml`, `lib/js/jslib.js` (client return, call packages), `core/lib.ml` (`here`, `there`, primitive locations).
- `eio` branch: `HANDOVER.md` (read in full), `core/serialisation.ml`, `core/webif.ml`, `CHANGES.md`.
- Examples: `examples/dictionary/dictSuggestUpdate.links`, `examples/webserver/progress.links`, `examples/distribution/*.links`.
- Wiki (shallow clone of `links.wiki`): "Distribution", "Web page generation", "Model-View-Update (Elm Architecture)", "Nested query results", "AppServer", "Page splicing", "Relational Lenses", "Grouping and aggregation".
- `doc/old/quick-help.pod` (the classic manual; sections "Database access", "Located code and remote procedure calls", "Formlets", "Kinds and subkinding", "Table constraints").

Papers (read in full unless noted):

- Cooper, Lindley, Wadler, Yallop, "Links: Web Programming Without Tiers", FMCO 2006: https://www.cl.cam.ac.uk/~jdy22/papers/links.pdf (whole paper: tiers, RPS, CPS client, query rules).
- Lindley & Cheney, "Row-based effect types for database integration", TLDI 2012: https://homepages.inf.ed.ac.uk/slindley/papers/corelinks.pdf (§1 read in full; formal sections skimmed).
- Fowler, Lindley, Morris, Decova, "Exceptional Asynchronous Session Types: Session Types without Tiers", POPL 2019: https://homepages.inf.ed.ac.uk/slindley/papers/zap.pdf (§5–§8 read in full; §2–§4 calculus skimmed).
- Choi, Cheney, Fowler, Lindley, "A Polymorphic RPC Calculus", SCP 2020: https://arxiv.org/abs/1910.10988 (introduction read; the quote on location hints).
- Choi, Cheney, Lindley, Reynders, "A Typed Slicing Compilation of the Polymorphic RPC Calculus", PPDP 2021: https://arxiv.org/abs/2107.10793 (abstract only).
- Cooper, Lindley, Wadler, Yallop, "An idiom's guide to formlets" (tech report version of "The Essence of Form Abstraction", APLAS 2008): https://homepages.inf.ed.ac.uk/wadler/papers/formlets/formlets.pdf (introduction and §2–§3).
- Cheney, Lindley, Wadler, "Query shredding", SIGMOD 2014: https://arxiv.org/abs/1404.7078 (abstract and introduction).
- Fowler, Harding, Sharman, Cheney, "Cross-tier web programming for curated databases: a case study", 2020: https://arxiv.org/abs/2003.03845 (§4 and §6 read in full; numbers quoted from §4.2).
- Fehrenbach & Cheney, "Language-integrated provenance", SCP 2018: https://arxiv.org/abs/1607.04104 (abstract and introduction).
- Fowler, "Model-View-Update-Communicate", ECOOP 2020: https://arxiv.org/abs/1910.11108 (abstract only).

Other:

- Next.js, "How to think about data security in Next.js" (last updated 2026-11-11): https://nextjs.org/docs/app/guides/data-security (closures and encryption, action ids).
- Project site https://links-lang.org/ (publication list, SELinks mention).
