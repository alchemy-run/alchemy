# Ur/Web

> Ur is a pure, strict ML-family language whose type system adds type-level records: field names are compile-time values with their own kind, and the checker computes with rows of them. Ur/Web uses that one idea to type an entire database-backed web application (HTML, forms, SQL, links, RPC, server push) and compiles it to a native server without a garbage collector plus browser JavaScript.

Made by Adam Chlipala (Impredicative LLC, then MIT CSAIL) · open source since 2006; latest release `20200209`, last upstream commit 2024-03-08 · runs as a C web server (PostgreSQL, MySQL or SQLite) plus generated JavaScript · frozen upstream, used commercially by BazQux Reader and Nectry.

Snippets are labelled **(real)** when copied or abridged from the manual, tutorial, standard library or demos (named each time), and **(sketch)** when written for this page. Nothing was compiled or run. For the full grammar see [syntax](syntax.md); for status, sources and what to take from it see [assessment](assessment.md).

---

## The pitch in one program

A complete application: a table, a page that lists it, a form that adds rows and a button per row that deletes it **(real, `demo/sql.ur`, abridged: the header row and layout table removed)**:

```ur
table t : { A : int, B : float, C : string, D : bool }    (* the schema is a declaration *)
  PRIMARY KEY A

fun list () =
    rows <- queryX (SELECT * FROM t)                       (* checked against t's columns *)
            (fn row => <xml><tr>
              <td>{[row.T.A]}</td> <td>{[row.T.C]}</td>     (* row : {T : {A : int, B : float, ...}} *)
              <td><form><submit action={delete row.T.A} value="Delete"/></form></td>
            </tr></xml>);
    return <xml>
      <table border=1> {rows} </table>
      <form>
        A: <textbox{#A}/> B: <textbox{#B}/>                 (* each widget binds a typed field *)
        C: <textbox{#C}/> D: <checkbox{#D}/>
        <submit action={add} value="Add Row"/>             (* add must accept exactly these fields *)
      </form>
    </xml>

and add r =                                                (* r : {A : string, B : string, C : string, D : bool} *)
    dml (INSERT INTO t (A, B, C, D)
         VALUES ({[readError r.A]}, {[readError r.B]}, {[r.C]}, {[r.D]}));
    xml <- list ();
    return <xml><body><p>Row added.</p> {xml}</body></xml>

and delete a () =                                          (* a travels in the button's URL, serialised *)
    dml (DELETE FROM t WHERE t.A = {[a]});
    xml <- list ();
    return <xml><body><p>Row deleted.</p> {xml}</body></xml>

fun main () = xml <- list (); return <xml><body>{xml}</body></xml>
```

Nothing here is a string. The query, the `INSERT` and the HTML are typed values built by the parser from `Basis` combinators, so a misspelled column, a missing `INSERT` column, a `<tr>` outside a table or a value spliced into SQL without escaping is a compile error, and injection cannot be written. The handler `add` was never annotated: its argument type was computed from the four widgets above the `<submit>`. `action={delete row.T.A}` names a server function, with its argument baked into a URL the compiler generated, and each request runs as one serialisable SQL transaction that is retried automatically on conflict.

## What makes it different

### Field names are compile-time values, and records are built from them

A **kind** classifies types the way a type classifies values. Ur adds the kind `Name` (field names, written `#A`) and `{K}` (rows: finite maps from names to `K`). `$` turns a row into a record type, `++` joins two rows, and `[r1 ~ r2]` states that two rows share no names **(real, tutorial ch. 2)**:

```ur
fun project [nm :: Name] [t ::: Type] [ts ::: {Type}] [[nm] ~ ts]
            (r : $([nm = t] ++ ts)) : t = r.nm

val r = { A = 0, B = 1.2, C = "hi" }
val b = project [#B] r          (* only the name is passed; t, ts and the disjointness proof are inferred *)
```

`::` marks an explicit type argument, `:::` an inferred one. The disjointness obligation `[[#B] ~ [A = int, C = string]]` was discharged by the compiler; there is no syntax for writing such a proof by hand.

### Type-level `map`, with its laws built into the checker

`map f r` applies a type-level function to every field of a row. The checker knows that `map` distributes over `++`, fuses, and that `++` is associative and commutative, so this type-checks as written **(real, tutorial ch. 2)**:

```ur
con r = [A = int, B = float, C = string]
val x : $(map option r) = {A = Some 1, B = None, C = Some "hi"}

fun concat [f :: Type -> Type] [r1 :: {Type}] [r2 :: {Type}] [r1 ~ r2]
           (r1 : $(map f r1)) (r2 : $(map f r2)) : $(map f (r1 ++ r2)) = r1 ++ r2
```

In a dependently typed language `concat` would need a lemma that `map` distributes over concatenation; Ur applies it during unification. The PLDI 2010 paper counts 580 disjointness proofs and 18 map-law uses in one ORM component, none written by hand ([metaprogramming](metaprogramming.md#what-normalisation-the-checker-performs)).

### Generic code over any record, and callers write no types

Records are unordered, so iteration takes a **folder**, a value that fixes a field order; folders are inferred from source order. The caller of a generic function passes plain values and the row is recovered by "reverse-engineering" unification **(real, tutorial ch. 2)**:

```ur
fun showRecord [ts ::: {Type}] (fl : folder ts) (shows : $(map show ts))
               (names : $(map (fn _ => string) ts)) (r : $ts) : string =
    "{" ^ @foldR3 [fn _ => string] [show] [id] [fn _ => string]
           (fn [nm ::_] [t ::_] [r ::_] [[nm] ~ r] name shower value acc =>
               name ^ " = " ^ @show shower value ^ ", " ^ acc)
           "...}" fl names shows r

val s = showRecord {A = "A", B = "B"} {A = 1, B = 2.3}   (* ts, the folder and both show instances inferred *)
```

The `names` argument exists because names have no string form at run time: a polymorphic function cannot inspect which name it was given (parametricity). That is why every generic renderer repeats the labels.

### HTML is typed by where it may go

`xml ctx use bind` records the **context** a fragment may appear in (`Body`, `Table`, `Tr`, `Form`, …), the form fields it reads and the form fields it defines. Each tag's type in `Basis` moves the context **(sketch, consequences of the real tag types in `basis.urs`)**:

```ur
<xml><table><tr><td>x</td></tr></table></xml>    (* ok: Body → Table → Tr → Body *)
<xml><tr><td>x</td></tr></xml>                    (* rejected: tr needs [Table] *)
<xml><textbox{#A}/></xml>                         (* rejected: form widgets need [Form] *)
<xml><a href={s}>x</a></xml>                      (* rejected when s : string; Href is a url *)
<xml><ul><div/></ul></xml>                        (* accepted: the encoding is deliberately loose *)
```

A real rejection, an `<active>` tag placed inside a `<form>` **(real, ur mailing list, August 2015)**:

```
Error in final record unification
Can't unify record constructors
Have:  [Dyn = (), MakeForm = (), Body = ()]
Need:  [Form = (), Dyn = (), Body = ()]
```

Text enters HTML only through escaping (`{[e]}` is `cdata (show e)`); there is no `innerHTML`, so cross-site scripting needs the FFI.

### A form's handler type is derived from the form

Widgets bind named, typed fields; a `<submit>` uses every field bound before it, and its `action` must accept exactly that record **(real, `demo/form.ur`)**:

```ur
fun handler r = return <xml><body>
  {[r.A]}, {[r.B]}, {[r.C]}
</body></xml>

fun main () = return <xml><body>
  <form>
    <textbox{#A}/> <textbox{#B}/> <checkbox{#C}/>
    <submit action={handler}/>
  </form>
</body></xml>
```

`handler` is inferred as `{A : string, B : string, C : bool} -> transaction page`. A missing widget, an extra field, a duplicated name or a field used at the wrong type is a compile error.

### SQL is typed against the declared schema

Query types track the tables in scope, the columns usable only inside aggregates, and the result row. Outer joins make the joined columns `option` **(real, `demo/outer.ur`)**:

```ur
xml <- queryX (SELECT t.Id, t.B, u.Id, u.C, u.D
               FROM t LEFT JOIN u ON t.Id = u.Link)
              (fn r => <xml><tr>
                <td>{[r.T.Id]}</td> <td>{[r.T.B]}</td>
                <td>{[r.U.Id]}</td> <td>{[r.U.C]}</td> <td>{[r.U.D]}</td>   (* r.U.Id : option int *)
              </tr></xml>);
```

Selected columns are grouped under their table's capitalised name; `COUNT(*) AS N` would appear as a top-level `N : int`. The compiler writes the `CREATE TABLE` script, turns each query into a prepared statement, and the server checks at start-up that the database matches.

### Links and RPCs are function calls; one program, two targets

Server code compiles to C, client code to JavaScript, from the same file. `rpc` calls a named server function from the browser with its types intact; `source`/`signal`/`<dyn>` re-render the page when cells change **(real, `demo/increment.ur`)**:

```ur
sequence seq
fun increment () = nextval seq                      (* server: touches the database *)

fun main () =
    src <- source 0;                                  (* a client-side mutable cell *)
    return <xml><body>
      <dyn signal={n <- signal src; return <xml>{[n]}</xml>}/>
      <button value="Update" onclick={fn _ => n <- rpc (increment ()); set src n}/>
    </body></xml>
```

Which side code runs on is decided by whole-program analysis, not by types, and errors arrive after type checking succeeds **(real message, `src/sidecheck.sml`)**:

```
Server-side code uses client-side-only identifier "Basis.alert"
```

### Every server effect is a database transaction

`transaction` is the only effect type. A request's SQL writes, cookies, page output and channel messages commit or roll back together; a serialisation failure silently restarts the handler from scratch **(real, `demo/broadcast.ur`, abridged)**:

```ur
fun subscribe id =
    cli <- self;
    ro <- oneOrNoRows (SELECT t.Channel FROM t WHERE t.Id = {[id]} AND t.Client = {[cli]});
    case ro of
        None => ch <- channel;                          (* typed server→client channel *)
                dml (INSERT INTO t (Id, Client, Channel) VALUES ({[id]}, {[cli]}, {[ch]}));
                return ch
      | Some r => return r.T.Channel
```

If this handler is retried, the `INSERT` and any `send` it queued are undone with it; messages reach clients only at commit. Because the server keeps no state in memory between requests, each request gets a bump-allocated heap that is reset when it ends: no GC on the server ([memory](memory.md)).

### Functors stamp out whole sub-applications, with private tables

A functor (a function from modules to modules) can declare tables inside its body; each application gets its own, named from the module path and unreachable except through the result's signature. `Crud.Make` builds a full admin interface for any table **(real, `demo/crud1.ur`)**:

```ur
table t1 : {Id : int, A : int, B : string, C : float, D : bool}
  PRIMARY KEY Id

open Crud.Make(struct
                   val tab = t1
                   val title = "Crud1"
                   val cols = {A = Crud.int "A", B = Crud.string "B",
                               C = Crud.float "C", D = Crud.bool "D"}
               end)
```

The functor's signature asks for `con cols :: {(Type * Type)}`, a folder and `constraint [Id] ~ cols`; all three were omitted here and inferred from `tab` and `cols`. Inside, the generated `INSERT` and forms are checked against `tab` for every instantiation.

### Some well-typed programs do not compile

The surprise for newcomers. To produce C without a GC or closures, the compiler specialises away every polymorphic and higher-order use on the server; when it cannot, compilation fails after type checking **(real strings, `src/cjrize.sml`, `src/monoize.sml`)**:

```
Anonymous function remains at code generation
Polymorphic datatype needed too late
```

The manual's rule of thumb is to pass functions before data arguments and never store functions in data on the server; client code is exempt because it runs on the browser's GC ([runtime](runtime.md#3-heuristic-compilation-well-typed-but-not-compilable)). A second surprise: polymorphic functions need explicit `[a]` binders and annotations, because inference with type-level records is undecidable ([type-system](type-system.md#11-inference-what-it-does-and-where-it-stops)).

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| No SQL injection, XSS or dead internal links, with no annotations | HTML, SQL and URLs are abstract types; links are calls to named functions | Raw HTML or new tags only through the FFI |
| Forms that always match their handlers | `use`/`bind` rows on `xml` and `join` of siblings | Generic form code needs `useMore` and folder plumbing |
| Queries checked against the schema, outer joins and aggregates included | `sql_exp` indexed by tables, aggregate-only columns and result | Large signatures; errors print the encoding; no migrations |
| Mapped types and generic CRUD without proof terms | Rows, `map` and the `++` laws in definitional equality | No type inspection, no name computation, labels repeated as strings |
| Client and server in one language with typed RPC and push | Rpcify splits the program; `rpc`, channels, signals | Sidedness is not in the types; late, confusing errors |
| Atomic requests with automatic retry | Every request is a serialisable transaction | Irreversible effects run only after commit; weak on write-heavy loads |
| A native server with no GC and few allocations | Pure code, state only in SQL, per-request heaps, fusion | Some well-typed programs do not compile; slow whole-program builds |

## Where it falls short

- Which side (server or browser) code may run on is enforced outside the type system; this was production users' top complaint ([typed-web](typed-web.md#10-tiering-one-source-two-targets)).
- Some well-typed programs fail late in compilation for being "too higher order" ([runtime](runtime.md#3-heuristic-compilation-well-typed-but-not-compilable)).
- Errors expose the encodings: context rows, `map colMeta`, hidden constraints, `<UNIF:...>` variables ([metaprogramming](metaprogramming.md#7-error-messages-when-inference-fails)).
- Names cannot be turned into strings or computed, so key remapping, filtering and deep mapped types are impossible ([metaprogramming](metaprogramming.md#6-typescript-mapped-types-translated)).
- Errors are abort-only: no typed recoverable errors, only `option` from `tryDml`/`tryRpc` ([effects](effects.md#3-errors)).
- No schema migrations, no in-memory state across requests, no arrays ([typed-web](typed-web.md#what-the-sql-typing-does-not-cover), [memory](memory.md#17-what-it-costs-the-programmer)).
- One maintainer, no release since 2020, outside pull requests unmerged, packaging decaying ([tooling](tooling.md#5-project-health-as-of-2026-12-20)).

## Try reading this

A multi-room chat: a functor providing typed pub/sub over channels, and the application using it, with server push, client threads and an RPC **(real, `demo/broadcast.urs` and `demo/chat.ur`, abridged)**:

```ur
(* broadcast.urs: the functor's interface *)
functor Make(M : sig type t end) : sig
    type topic
    val inj : sql_injectable topic            (* lets topic values appear in SQL *)
    val create : transaction topic
    val subscribe : topic -> transaction (channel M.t)
    val send : topic -> M.t -> transaction unit
    val subscribers : topic -> transaction int
end

(* chat.ur *)
structure Room = Broadcast.Make(struct type t = string end)

sequence s
table t : { Id : int, Title : string, Room : Room.topic }
  PRIMARY KEY Id

fun chat id () =
    r <- oneRow (SELECT t.Title, t.Room FROM t WHERE t.Id = {[id]});
    ch <- Room.subscribe r.T.Room;
    newLine <- source "";
    buf <- Buffer.create;
    let
        fun onload () =                                     (* runs in the browser *)
            let fun listener () = s <- recv ch; Buffer.write buf s; listener ()
            in listener () end

        fun getRoom () =
            r <- oneRow (SELECT t.Room FROM t WHERE t.Id = {[id]});
            return r.T.Room

        fun speak line = room <- getRoom (); Room.send room line   (* server *)

        fun doSpeak () =                                    (* browser, calling the server *)
            line <- get newLine;
            set newLine "";
            rpc (speak line)
    in
        return <xml><body onload={onload ()}>
          <h1>{[r.T.Title]}</h1>
          <button value="Send:" onclick={fn _ => doSpeak ()}/> <ctextbox source={newLine}/>
          <dyn signal={Buffer.render buf}/>
        </body></xml>
    end

fun list () =
    queryX' (SELECT * FROM t)
    (fn r =>
        count <- Room.subscribers r.T.Room;
        return <xml><tr>
          <td>{[r.T.Title]}</td> <td>{[count]}</td>
          <td><form><submit action={chat r.T.Id} value="Enter"/></form></td>
        </tr></xml>)

and main () =
    let
        fun create r =
            id <- nextval s;
            room <- Room.create;
            dml (INSERT INTO t (Id, Title, Room) VALUES ({[id]}, {[r.Title]}, {[room]}));
            main ()
    in
        ls <- list ();
        return <xml><body>
          <table>{ls}</table>
          <form>Title: <textbox{#Title}/> <submit action={create}/></form>
        </body></xml>
    end
```

The `.urp` project file that builds it lists the database and the modules in dependency order: `database dbname=test`, `sql chat.sql`, a blank line, then `broadcast`, `buffer`, `chat`. There is no test framework; correctness comes from the types and from running the binary.

## Where to go next

| Page | What it answers |
| --- | --- |
| [syntax](syntax.md) | Every construct: kinds, rows, `$`/`++`/`--`/`~`/`map`, folders, XML and SQL literals, modules, `.ur`/`.urs`/`.urp` |
| [assessment](assessment.md) | Status, history, core ideas, what to take and leave, open questions, sources |
| [type-system](type-system.md) | Kinds, records, variants, classes, impredicativity, modules, inference stages, soundness holes |
| [metaprogramming](metaprogramming.md) | Type-level `map` and its laws, disjointness, folders, generic forms/CRUD/JSON, UPO, TypeScript mapped types translated, error messages |
| [typed-web](typed-web.md) | How HTML, forms, SQL, links, RPC, FRP and channels are typed; tiering compared with Links, Wing and Alchemy |
| [effects](effects.md) | The `transaction` monad, transactional retry, errors, server and client concurrency, signals |
| [runtime](runtime.md) | Compiler pipeline, heuristic compilation, generated C, backends, benchmarks, serialisation, FFI |
| [memory](memory.md) | Request heaps, regions chosen by type, grow-by-restart, closures, six small tasks |
| [verification](verification.md) | Guarantees by construction, Featherweight Ur in Coq, UrFlow policy checking, Sqlcache |
| [tooling](tooling.md) | Build, packages, daemon, LSP, what users reported, project health, why it stayed niche |
