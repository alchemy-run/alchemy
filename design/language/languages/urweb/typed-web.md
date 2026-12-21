# Ur/Web: the typed web

Ur/Web types every structure a web application emits: HTML fragments, form fields and their handlers, SQL schemas, queries and updates, links, remote calls, cookies, CSS classes and server-to-client messages. All of these are ordinary values of abstract types in the standard library `Basis`, typed with the record machinery of [metaprogramming.md](metaprogramming.md): an HTML fragment's type records the context it may appear in, the form fields it reads and the form fields it defines; a SQL expression's type records the tables in scope, the columns usable only inside aggregates, and its result type. One source program is split by the compiler into native server code and browser JavaScript, but which side a function may run on is decided by whole-program analysis, not by types. This page covers what each encoding captures, what it does not, and how the two-tier model compares with Wing's preflight/inflight, Links, and Alchemy's Construction phase.

Back to [overview](overview.md).

Snippets are **(real)** when copied or abridged from `lib/ur/basis.urs`, the manual, the demos or the POPL 2015 / ICFP 2015 papers; **(sketch)** when written for this page and not compiled.

---

## 1. The guarantees, as claimed

The manual's first page lists what "well-typed Ur/Web programs" may not do **(real)**:

> Suffer from any kinds of code-injection attacks · Return invalid HTML · Contain dead intra-application links · Have mismatches between HTML forms and the fields expected by their handlers · Include client-side code that makes incorrect assumptions about the "AJAX"-style services that the remote web server provides · Attempt invalid SQL queries · Use improper marshaling or unmarshaling in communication with SQL databases or between browsers and web servers

"Return invalid HTML" is weaker than it sounds; §2 says exactly what is checked. The others hold modulo compiler bugs and FFI use ([verification.md](verification.md#1-what-the-types-guarantee-by-construction)).

## 2. Typed HTML

### The `xml` type: context, use, bind

**(real, `basis.urs`)**

```ur
con xml :: {Unit} -> {Type} -> {Type} -> Type
con tag :: {Type} -> {Unit} -> {Unit} -> {Type} -> {Type} -> Type
```

`xml ctx use bind` is a fragment that:

| Index | Kind | Meaning |
| --- | --- | --- |
| `ctx` | `{Unit}` | The **context**: a set of flags naming where the fragment may be placed (`Body`, `Form`, `Table`, `Tr`, `Dyn`, `MakeForm`, …) |
| `use` | `{Type}` | Form fields the fragment expects to be bound before it (e.g. a `<submit>` uses everything above it) |
| `bind` | `{Type}` | Form fields the fragment itself defines, with their types |

The manual calls contexts "a record-based 'poor man's subtyping' encoding, with each possible set of valid tags corresponding to a different context record ... Contexts are maintained in a somewhat ad-hoc way; the only definitive reference for their meanings is the types of the tag values in `basis.urs`."

Page-level abbreviations **(real)**:

```ur
con body' = [MakeForm, Body]
con form' = [Body, Form]
con tabl' = [MakeForm, Table]
con tr'   = [MakeForm, Tr]
con body  = [Dyn] ++ body'

con page  = xhtml [] []
con xbody = xml body [] []
con xtr   = xml tr [] []
```

### Contexts: where a fragment may appear

Each tag's type says which context it needs and which context its children get. A tag is applied by `Basis.tag`, which concatenates `use` and `bind` records and requires them disjoint **(real)**:

```ur
val tag : attrsGiven ::: {Type} -> attrsAbsent ::: {Type}
          -> ctxOuter ::: {Unit} -> ctxInner ::: {Unit}
          -> useOuter ::: {Type} -> useInner ::: {Type}
          -> bindOuter ::: {Type} -> bindInner ::: {Type}
          -> [attrsGiven ~ attrsAbsent] => [useOuter ~ useInner] => [bindOuter ~ bindInner] =>
           css_class -> option (signal css_class)
           -> css_style -> option (signal css_style)
           -> $attrsGiven
           -> tag (attrsGiven ++ attrsAbsent) ctxOuter ctxInner useOuter bindOuter
           -> xml ctxInner useInner bindInner
           -> xml ctxOuter (useOuter ++ useInner) (bindOuter ++ bindInner)

con bodyTag = fn (attrs :: {Type}) =>
                 ctx ::: {Unit} -> [[Body] ~ ctx] => unit -> tag attrs ([Body] ++ ctx) ([Body] ++ ctx) [] []

val div : bodyTag boxAttrs
val ul  : bodyTag boxAttrs
val li  : bodyTag boxAttrs

val tabl : other ::: {Unit} -> [other ~ [Body, Table]] => unit
  -> tag ([Border = int] ++ boxAttrs) ([Body] ++ other) ([Table] ++ other) [] []
val tr : other ::: {Unit} -> [other ~ [Table, Tr]] => unit
  -> tag tableAttrs ([Table] ++ other) ([Tr] ++ other) [] []
val td : other ::: {Unit} -> [other ~ [Body, Tr]] => unit
  -> tag ([Colspan = int, Rowspan = int] ++ tableAttrs) ([Tr] ++ other) ([Body] ++ other) [] []
```

What these types do and do not reject **(sketch, consequences of the real types above)**:

```ur
<xml><table><tr><td>x</td></tr></table></xml>   (* ok: Body → Table → Tr → Body *)
<xml><tr><td>x</td></tr></xml>                   (* rejected: tr needs [Table] in its context *)
<xml><textbox{#A}/></xml>                        (* rejected outside a form: formTag needs [Form] *)
<xml><form><form/></form></xml>                  (* rejected: form needs [MakeForm], inner context is [Form] *)
<xml><ul><div/></ul></xml>                       (* ACCEPTED: ul and div are both bodyTag *)
<xml><li>orphan</li></xml>                       (* ACCEPTED: li is a bodyTag, not tied to a list *)
<xml><a hrefx="/">x</a></xml>                    (* rejected: attrsGiven ++ attrsAbsent must equal a's attribute record *)
<xml><a href="/x">x</a></xml>                    (* literal: the parser wraps it in bless, checked against the .urp URL policy at compile time *)
<xml><a href={s}>x</a></xml>                     (* rejected when s : string; Href has type url (use checkUrl or bless) *)
```

The literal case is in the parser (`src/urweb.grm`: a constant `Href` or `Src` attribute becomes `Basis.bless "…"`), and `MonoOpt` evaluates `bless` on constants at compile time, failing with `Invalid URL … passed to 'bless'` when the `allow url`/`deny url` rules reject it.

The manual is explicit about the looseness: "The Ur/Web standard library encodes a very loose version of XHTML, where it is very easy to produce documents which are invalid XHTML, but which still display properly in all major browsers. The main purposes of the invariants that are enforced are first, to provide some documentation about the places where it would make sense to insert XML fragments; and second, to rule out code injection attacks and other abstraction violations related to HTML syntax." A 2026 pull request (#288, open, unmerged) proposes enforcing that `li` appears only in a list context.

### Attributes are a closed record

A tag's first index is the record of all attributes it accepts; a use supplies `attrsGiven` and the rest is `attrsAbsent`, so an unknown attribute fails record unification, and each attribute value is typed (`Link : transaction page`, `Href : url`, `Onclick : mouseEvent -> transaction unit`, `Source : source string`). Event-handler groups are themselves computed with `map` **(real)**:

```ur
con mouseEvents = map (fn _ :: Unit => mouseEvent -> transaction unit)
                      [Onclick, Oncontextmenu, Ondblclick, Onmousedown, Onmouseenter, Onmouseleave,
                       Onmousemove, Onmouseout, Onmouseover, Onmouseup]
con boxEvents = focusEvents ++ mouseEvents ++ keyEvents ++ resizeEvents ++ scrollEvents
con boxAttrs = [Data = data_attr, Id = id, Title = string, Role = string, Align = string] ++ boxEvents
```

`class="a b"` string literals are parsed at compile time into references to declared `style` values; arbitrary strings cannot become class names or URLs without `bless`/`checkUrl`, which consult the `.urp` allow/deny rules.

### Text is never markup

Strings enter HTML only through `cdata`, which escapes: `{[e]}` desugars to `txt e` = `cdata (show e)`. There is no `innerHTML` in the language; the only raw-HTML path is the FFI. This, not the context tracking, is what rules out cross-site scripting.

### Form fields and handlers

Form widgets bind a named field of a fixed type **(real)**:

```ur
con formTag = fn (ty :: Type) (inner :: {Unit}) (attrs :: {Type}) =>
                  ctx ::: {Unit} -> [[Form] ~ ctx] =>
                  nm :: Name -> unit -> tag attrs ([Form] ++ ctx) inner [] [nm = ty]

val textbox  : formTag string [] (...)
val checkbox : formTag bool [] (...)
val number   : formTag float [] (...)
val upload   : formTag file [] (...)

val submit : ctx ::: {Unit} -> use ::: {Type} -> [[Form] ~ ctx] => unit
             -> tag ([Value = string, Action = $use -> transaction page] ++ boxAttrs)
                    ([Form] ++ ctx) ([Form] ++ ctx) use []

val join : ctx ::: {Unit} -> use1 ::: {Type} -> bind1 ::: {Type} -> bind2 ::: {Type}
        -> [use1 ~ bind1] => [bind1 ~ bind2] =>
              xml ctx use1 bind1 -> xml ctx (use1 ++ bind1) bind2 -> xml ctx use1 (bind1 ++ bind2)
```

`join` is the key: fields bound by an earlier sibling become `use` for later siblings. A `<submit>` placed after the inputs therefore has `use` = all fields bound above it, and its `Action` must accept exactly `$use`. The handler's parameter type is derived from the form **(real, `demo/form.ur`)**:

```ur
fun handler r = return <xml><body>
  <table>
    <tr> <th>A:</th> <td>{[r.A]}</td> </tr>
    <tr> <th>B:</th> <td>{[r.B]}</td> </tr>
    <tr> <th>C:</th> <td>{[r.C]}</td> </tr>
  </table>
</body></xml>

fun main () = return <xml><body>
  <form>
    <table>
      <tr> <th>A:</th> <td><textbox{#A}/></td> </tr>
      <tr> <th>B:</th> <td><textbox{#B}/></td> </tr>
      <tr> <th>C:</th> <td><checkbox{#C}/></td> </tr>
      <tr> <th/> <td><submit action={handler}/></td> </tr>
    </table>
  </form>
</body></xml>
```

`handler` gets the inferred type `{A : string, B : string, C : bool} -> transaction page`. A missing input, an extra field, a duplicate name (`bind1 ~ bind2` fails) or a type mismatch is a compile error. `subform` nests a form as one record-valued field; `subforms`/`entry` give a list-valued field of records. `useMore` weakens a fragment to claim it uses more fields, needed when folding forms generically ([metaprogramming.md](metaprogramming.md#generic-forms)).

### What Ur/Web's HTML typing captures, compared with TypeScript JSX

| Property | Ur/Web `xml ctx use bind` | TypeScript JSX ([TS](../typescript-effect/metaprogramming.md#jsx-typing)) | Exact literal tree types ([design §11.4](../../design.md#114-typed-dom)) |
| --- | --- | --- | --- |
| Element's own type | Context flags + form-field rows; no tag name, no children | `JSX.Element`, one opaque type for every element | `Html<"ul", {class: "list"}, [Html<"li">]>` |
| Parent/child validity | Coarse: ~10 context flags (tables, rows, forms, head, select, radio, definition lists, `dyn`) | None | Full content model |
| Unknown attribute | Rejected | Rejected for intrinsic elements | Rejected |
| Attribute value types | Yes (`url`, `id`, `css_class`, typed handlers, `source`) | Yes | Yes |
| Form inputs → handler type | **Yes**, derived | No | Not covered by §11.4 |
| Injection | Impossible without FFI (escaping is in the type) | Depends on library (`dangerouslySetInnerHTML`) | Depends on design |
| Components | Ordinary functions returning `xml ctx use bind`, can be polymorphic in `ctx` | Functions returning `JSX.Element` | Functions returning `Html<…>` |
| Type size | Constant per fragment | Constant | Grows with the tree |
| Element identity at run time | `id` values only from `fresh` | DOM refs | — |

So Ur/Web is in between: much more than JSX's black box (contexts, attribute records, the form-to-handler link), much less than an exact tree type (it does not know that a fragment is a `<ul>` with three `<li>`s, and several invalid nestings pass).

## 3. Typed SQL

### Tables and the schema

A table is declared with a record of column types and optional constraints; the declaration elaborates to a value of type `sql_table cols keys` **(real, `demo/constraints.ur`)**:

```ur
table t : { Id : int, Nam : string, Parent : option int }
  PRIMARY KEY Id,
  CONSTRAINT Nam UNIQUE Nam,
  CONSTRAINT Id CHECK Id >= 0,
  CONSTRAINT Parent FOREIGN KEY Parent REFERENCES t(Id)
```

```ur
con sql_table :: {Type} -> {{Unit}} -> Type          (* columns; named keys, each a set of columns *)
```

The compiler writes the `CREATE TABLE` script (`sql` directive) and the compiled application checks at start-up that the database's schema matches the program's ("a compiled application will check on start-up to be sure that the true SQL schema matches the one declared in the program", ICFP'15 §1). Nullability is in the type: a nullable column is `option t`.

### Table constraints

Constraints are typed values. A foreign key must reference a declared key of the other table, with column types matched by the `linkable` class (`t`↔`t`, `t`↔`option t`) **(real, `basis.urs`)**:

```ur
val foreign_key : mine1 ::: Name -> t ::: Type -> mine ::: {Type} -> munused ::: {Type}
                  -> foreign ::: {Type} -> funused ::: {Type}
                  -> nm ::: Name -> uniques ::: {{Unit}}
                  -> [[mine1] ~ mine] => [[mine1 = t] ++ mine ~ munused]
    => [foreign ~ funused] => [[nm] ~ uniques]
    => matching ([mine1 = t] ++ mine) foreign
       -> sql_table (foreign ++ funused) ([nm = map (fn _ => ()) foreign] ++ uniques)
       -> {OnDelete : propagation_mode ([mine1 = t] ++ mine),
           OnUpdate : propagation_mode ([mine1 = t] ++ mine)}
       -> sql_constraint ([mine1 = t] ++ mine ++ munused) []

val set_null : fs ::: {Type} -> propagation_mode (map option fs)   (* ON DELETE SET NULL only for nullable columns *)
val check : fs ::: {Type} -> sql_exp [] [] fs bool -> sql_constraint fs []
```

"It's a static type error to reference a foreign key column that has no PRIMARY KEY or UNIQUE constraint" (demo commentary). `CHECK` predicates are typed SQL expressions but are enforced by the database at run time.

### Expressions: tables in scope, aggregation context, result type

**(real)**

```ur
con sql_exp :: {{Type}} -> {{Type}} -> {Type} -> Type -> Type
(*            tables      agg-only    named exps  result *)

val sql_field : otherTabs ::: {{Type}} -> otherFields ::: {Type} -> fieldType ::: Type
                -> agg ::: {{Type}} -> exps ::: {Type}
                -> tab :: Name -> field :: Name
                -> sql_exp ([tab = [field = fieldType] ++ otherFields] ++ otherTabs) agg exps fieldType

val sql_aggregate : tables ::: {{Type}} -> agg ::: {{Type}} -> exps ::: {Type} -> dom ::: Type -> ran ::: Type
                    -> sql_aggregate dom ran -> sql_exp agg agg exps dom -> sql_exp tables agg exps ran

val sql_inject : tables ::: {{Type}} -> agg ::: {{Type}} -> exps ::: {Type} -> t ::: Type
                 -> sql_injectable t -> t -> sql_exp tables agg exps t
```

- `tables :: {{Type}}` is "tables of columns": a record of records. `t.A` type-checks only if table `T` with column `A` is in scope.
- `agg` holds tables whose columns may be used **only inside aggregate functions**. `sql_aggregate` moves `agg` into the unrestricted position for its argument: inside `SUM(e)`, `e` may mention the aggregate-only columns. This is how `GROUP BY` is typed: in `sql_query1`, `Having` and `SelectExps` see `grouped` columns freely and the rest of `tables` only under aggregates.
- Ur values enter SQL only through `sql_inject` and the closed class `sql_injectable`, so no string is ever spliced into SQL text. The surface syntax `{[e]}` inside a query is this injection.

The query builder's constraint list is the SQL scoping rules written as disjointness facts **(real, abridged)**:

```ur
val sql_query1 : free ::: {{Type}} -> afree ::: {{Type}} -> tables ::: {{Type}}
                 -> grouped ::: {{Type}} -> selectedFields ::: {{Type}} -> selectedExps ::: {Type}
                 -> empties :: {Unit}
                 -> [free ~ tables] => [free ~ grouped] => [afree ~ tables] => [empties ~ selectedFields]
                 => {Distinct : bool,
                     From : sql_from_items free tables,
                     Where : sql_exp (free ++ tables) afree [] bool,
                     GroupBy : sql_subset tables grouped,
                     Having : sql_exp (free ++ grouped) (afree ++ tables) [] bool,
                     SelectFields : sql_subset grouped (map (fn _ => []) empties ++ selectedFields),
                     SelectExps : $(map (sql_expw (free ++ grouped) (afree ++ tables) []) selectedExps) }
                 -> sql_query1 free afree tables selectedFields selectedExps
```

`free` is for correlated subqueries (outer tables visible inside).

### How a query's row type is computed

Running a query folds over rows whose type is computed from what was selected **(real)**:

```ur
val query : tables ::: {{Type}} -> exps ::: {Type} -> [tables ~ exps] =>
            state ::: Type
            -> sql_query [] [] tables exps
            -> ($(exps ++ map (fn fields :: {Type} => $fields) tables) -> state -> transaction state)
            -> state -> transaction state
```

Selected columns are grouped under their table's (capitalised) name; computed expressions sit at the top level, named by `AS` or numbered. So `SELECT t.A, t.B, COUNT(*) AS N FROM t …` yields rows of type `{N : int, T : {A : int, B : float}}`. Outer joins compute nullability with the `nullify` class: after `t LEFT JOIN u`, every `u` column of type `τ` becomes `option τ` unless it already was one **(real, `demo/outer.ur`)**:

```ur
xml <- queryX (SELECT t.Id, t.B, u.Id, u.C, u.D
               FROM t LEFT JOIN u ON t.Id = u.Link)
              (fn r => <xml><tr>
                <td>{[r.T.Id]}</td> <td>{[r.T.B]}</td>
                <td>{[r.U.Id]}</td> <td>{[r.U.C]}</td> <td>{[r.U.D]}</td>   (* r.U.Id : option int *)
              </tr></xml>);
```

### Updates

`INSERT` takes a record of SQL expressions, one per column; `UPDATE` names the changed columns as a type-level record and binds the updated table as `T` **(real)**:

```ur
val insert : fields ::: {Type} -> uniques ::: {{Unit}}
             -> sql_table fields uniques -> $(map (fn t :: Type => sql_exp [] [] [] t) fields) -> dml
val update : unchanged ::: {Type} -> uniques ::: {{Unit}} -> changed :: {Type} -> [changed ~ unchanged] =>
             $(map (fn t :: Type => sql_exp [T = changed ++ unchanged] [] [] t) changed)
             -> sql_table (changed ++ unchanged) uniques
             -> sql_exp [T = changed ++ unchanged] [] [] bool -> dml
```

Forgetting a column in an `INSERT` is a type error, because the record must cover `fields` exactly.

### What the SQL typing does not cover

| Not covered | Consequence |
| --- | --- |
| Schema migrations | Program schema must equal database schema at start; changes are manual (issue #65 "Tackling database migrations", open since 2017) |
| `CHECK`, `UNIQUE`, FK violations | Run-time: `dml` aborts the transaction, `tryDml` returns the message |
| Run-time-chosen tables or columns | Impossible ([type-system.md](type-system.md#7-dependent-and-refinement-types-absent)) |
| Dialect differences | One typed fragment; the compiler translates per backend and errors on unsupported features ("The DBMS you've selected doesn't support INTERSECT.") |
| Query cost, N+1 | Not tracked |

## 4. Links: a link is a function call

A link's target is a `transaction page`, written as a call to a named function **(real, `demo/link.ur`, `demo/counter.ur`)**:

```ur
fun target () = return <xml><body>Welcome!</body></xml>
fun main () = return <xml><body><a link={target ()}>Go there</a></body></xml>

fun counter n = return <xml><body>
  Current counter: {[n]}<br/>
  <a link={counter (n + 1)}>Increment</a><br/>
  <a link={counter (n - 1)}>Decrement</a>
</body></xml>
```

The URL is derived from the function's module path (`/Counter/counter/5`) and its arguments are serialised into the URL, including free variables of local functions: "For both links and actions, direct arguments and local variables mentioned implicitly via closures are automatically included in serialized form in URLs" (manual §"The Structure of Web Applications"). Functions, XML and blobs cannot be serialised, so a link that would need them is a compile error. Since links name functions, the compiler knows the whole link graph; a dead intra-application link cannot be written. `rewrite url` directives in the `.urp` file rename URLs; `Pathcheck` rejects duplicates.

Effects follow HTTP: links are `GET` and may not have side effects; forms are `POST`. A whole-program analysis enforces it **(real error text, from the mailing list)**:

```
A handler (URI prefix "PikadayPage/main") accessible via GET could cause side effects
```

`safeGet`, `benignEffectful` and `postBody` are the escape hatches.

## 5. RPC: calling the server from the client

Any server-side computation can be called from client code by wrapping the call in `rpc` **(real, `demo/increment.ur`)**:

```ur
sequence seq
fun increment () = nextval seq

fun main () =
    src <- source 0;
    return <xml><body>
      <dyn signal={n <- signal src; return <xml>{[n]}</xml>}/>
      <button value="Update" onclick={fn _ => n <- rpc (increment ()); set src n}/>
    </body></xml>
```

```ur
val rpc : t ::: Type -> transaction t -> transaction t
val tryRpc : t ::: Type -> transaction t -> transaction (option t)
```

The argument must be an application of a named function, so the compiler can give it a URL; arguments and the result are marshalled automatically. The manual's reason for requiring named server functions: "this makes it easier to allow a client running an old version of an application to continue interacting with a server that has been upgraded to a new version, if the programmer took care to keep the interfaces of all of the old remote calls the same." `rpc` is a cooperative context-switch point on the client ([effects.md](effects.md#5-client-concurrency-cooperative-threads)). The type of the remote call is the type of the server function, so client and server cannot disagree about it within one build; across builds (a stale page talking to a new server) nothing is checked.

## 6. Functional-reactive client code

Client-side page changes are not DOM mutations. A **source** is a mutable cell; a **signal** is a pure computation over the current values of sources; `<dyn signal={…}/>` places a signal's HTML in the page and re-renders it when any source it read changes **(real, `demo/react.ur`)**:

```ur
fun main () =
  s <- source "You didn't click it yet.";
  return <xml><body>
    <button value="Click me!" onclick={fn _ => set s "Now you clicked it."}/><br/>
    <dyn signal={v <- signal s; return <xml>{[v]}</xml>}/>
  </body></xml>
```

```ur
con source :: Type -> Type
val source : t ::: Type -> t -> transaction (source t)
val set : t ::: Type -> source t -> t -> transaction unit
val get : t ::: Type -> source t -> transaction t

con signal :: Type -> Type
val signal_monad : monad signal
val signal : t ::: Type -> source t -> signal t
val current : t ::: Type -> signal t -> transaction t

val dyn : ctx ::: {Unit} -> use ::: {Type} -> bind ::: {Type} -> [ctx ~ [Dyn]] => unit
          -> tag [Signal = signal (xml ([Dyn] ++ ctx) use bind)] ([Dyn] ++ ctx) [] use bind
```

Sources may hold structures that contain other sources, which gives fine-grained updates; the demo's `Buffer` is a linked list of sources ([memory.md](memory.md#3-tree-with-parent-pointers)). Widgets bind to sources directly (`<ctextbox source={s}/>`). Re-rendering a `<dyn>` subtree resets focus and cursor state; "the only way to avoid undesired resets is to avoid regeneration of containing subtrees" (manual), by splitting `<dyn>`s or using `dynClass`. Issue #113 ("Using virtual dom to optimize clientside rendering?") has been open since 2018.

The POPL'15 paper describes the runtime: an HTML fragment is "morally an algebraic datatype with 3 constructors" (literal HTML, concatenation, an injected closure); each `<dyn>` node records the sources its signal read and the closure slots it owns, so recomputation can free them.

## 7. Channels: server push

A channel belongs to one client (one page view); the server sends typed messages, the client receives **(real, `demo/roundTrip.ur`)**:

```ur
table channels : { Client : client, Channel : channel (string * int * float) }
  PRIMARY KEY Client

fun writeBack v =
    me <- self;
    r <- oneRow (SELECT channels.Channel FROM channels WHERE channels.Client = {[me]});
    send r.Channels.Channel v
```

```ur
val channel : t ::: Type -> transaction (channel t)     (* server only *)
val send : t ::: Type -> channel t -> t -> transaction unit   (* server only *)
val recv : t ::: Type -> channel t -> transaction t     (* client only *)
```

Channels are stored in SQL tables to persist across requests. When a client stops responding, the runtime deletes every row holding its client or channel and sets `option channel` columns to `NULL`: "Both kinds of handling have the flavor of weak pointers" (manual). Sends are queued until the transaction commits; all sends of one request appear atomically (POPL'15 §3.2). Transport is long polling, not WebSockets.

## 8. Names from module paths and encapsulated resources

Tables, sequences, cookies, CSS classes and page handlers get their external names from where they are declared: table `t` in module `Crud1` is `uw_Crud1_t` in SQL; handler `main` in module `Link` is `/Link/main`. A `table` inside a functor body creates a new table per application, private to the resulting module **(real, demo commentary on `ref.ur`)**: "The functor creates a new encapsulated SQL sequence and table on each call. These local relations show up in the automatically generated SQL file that should be run to prepare the database for use, but they are invisible from client code. We could change the functor to create different SQL relations, without needing to change client code."

The FAQ states the principle: "The Ur/Web compiler guarantees that an entity 'owned' by a module or function can only be accessed by going through the owning module/function. Examples of first-class 'ownable' pieces are cookies, CSS classes, database relations, web page generators, AJAX request handlers, and subtrees of the DOM trees of particular pages."

This is the closest thing in Ur/Web to infrastructure declared in a program: database objects are declared in code, named by a stable path (like a logical ID), encapsulated by modules, and turned into a schema script by the compiler. There is no deploy step: the script is run by hand and the binary only checks that it was.

## 9. CSRF and injection safety by construction

- **Injection.** HTML, SQL, URLs, CSS classes, MIME types, headers and environment-variable names are abstract types; strings reach them only through escaping functions or `bless`/`check` against `.urp` policy rules.
- **CSRF.** "Whenever any page execution can have side effects and can also read at least one cookie value, all cookie values must be signed cryptographically ... Signing and signature checking are inserted automatically by the compiler" (manual §"Security Model"). The analysis is a reachability question on the program's call graph (ICFP'15 §3.7). `noXsrfProtection` turns it off per URL prefix.
- **Not covered.** "Ur/Web doesn't guarantee 'any code that compiles is secure.' The right model is that any HTTP endpoint exposed by the application can be called at any time with any argument values and any cookie values" (manual). Access control is the programmer's job; UrFlow ([verification.md](verification.md#4-urflow-static-checking-of-sql-policies)) was the experiment to check it.

## 10. Tiering: one source, two targets

### How the compiler decides where code runs

The `Rpcify` phase classifies each piece of code as server, client, both or neither "by figuring out which standard library functions might be needed to execute them" (manual §"Compiler Phases"). Page handlers, form actions and `rpc` targets are server entry points; `onclick`, `onload`, `<active code>`, `<dyn signal>` bodies run in the browser. Primitives are marked: `query`, `dml`, `channel`, `send`, `getCookie` are server-only; `recv`, `alert`, `sleep`, `spawn`, `get` on sources are client-only. FFI functions declare `serverOnly` or `clientOnly` in the `.urp`.

Violations are found after type checking, during whole-program compilation **(real message text, `src/sidecheck.sml`)**:

```
Server-side code uses client-side-only identifier "Basis.alert"
```

Server values used in client code are embedded into the page, which works only for embeddable types; `-explainEmbed` prints why a type is not. Edward Yang (2012) showed that the optimiser can move pure server-only work into client code by inlining, which "can make valid programs invalid"; the workaround is marking the function `benignEffectful` so it is not inlined.

The POPL'15 paper reports this as the top complaint from production users **(real)**: "The most mentioned pain point was the way that the Ur/Web compiler checks that server-side code does not call functions that only make sense in the client, or vice versa. In designing the language, we were worried that it would be too complex to extend the type system to track such constraints, tagging monadic computation types with sidedness information. However, the approach we adopted instead, with ad-hoc static analysis on whole programs at compile time, leads to error messages that confuse even experienced Ur/Web programmers."

### Comparison

| | Ur/Web | Links | Wing ([phases](../wing/phases.md)) | Alchemy (TypeScript + effect) |
| --- | --- | --- | --- | --- |
| Tiers | Server, browser, database | Server, browser, database | Preflight (deploy), inflight (cloud runtime) | Deploy (plan/apply), Construction phase of a Function/Worker, runtime |
| Where a function runs | Inferred by whole-program reachability; primitives and FFI marked | Annotated per function (`client`/`server` location annotations) and run on that side when called (POPL'15 related work: "Links follows a more implicit approach ... different first-class functions are tagged as belonging to different sides") | Phase is part of the type: `inflight` modifiers checked by the type checker ([phases §2](../wing/phases.md#2-phase-modifiers)) | Code structure: a `Binding.Service`'s outer Effect runs at Construction, the inner callable requires `RuntimeContext` in its type; `__ALCHEMY_RUNTIME__` guards deploy-only code |
| Crossing | Explicit `rpc` client→server; `<active>`/channels server→client | Implicit calls | Lifting: preflight values captured by inflight closures ([phases §6](../wing/phases.md#6-lifting)) | Captured Construction values; bindings register env and permissions at deploy |
| Checked by | Separate analysis (`Sidecheck`), late errors | Types | Types | Types for runtime-only calls (`RuntimeContext`); bundler for the rest |
| What is shipped | Native binary + one JS file + per-page closures as data | JS + server code | Bundled JS per inflight closure | Bundled JS per Function/Worker |
| Infrastructure | SQL schema script, generated, applied by hand | Database tables | Cloud resources, deployed | Cloud resources, deployed by the engine |

Ur/Web's split resembles Wing's in one way: the compiler knows every entry point of the program (all URLs) at compile time. It resembles Alchemy's binding model in another: a server value captured by client code is serialised into the shipped artifact (the page), the way a deploy-time value is bound into a Lambda's environment. It differs from both in having no deploy stage at all: its "infrastructure" (tables, sequences) is created by a script and checked, not reconciled.

## Options this suggests

| Option | Gain | Cost |
| --- | --- | --- |
| HTML typed by context flags + form-field rows | Form/handler agreement, injection safety, small types | Loose validity; contexts "ad hoc" |
| Exact tree types (design §11.4) instead | Full content model | Large types; Ur/Web avoided them |
| Form handlers typed from the fields the form binds (`use`/`bind` + `join`) | A whole class of web bugs disappears | Weakening (`useMore`) needed in generic code |
| SQL scoping rules as disjointness and `{{Type}}` indices | Valid queries, typed outer joins and aggregates | Large signatures; errors mention `sql_exp` indices |
| Links and RPC as calls to named functions | No dead links, typed AJAX, URLs from module paths | Closures in links must be serialisable |
| Sidedness by whole-program analysis | No extra types | The top user complaint; inlining can break programs |
| Sidedness in the effect type | Local, early errors | The "too complex" cost Ur/Web avoided |
| Resources declared in modules, named by path, encapsulated | Logical IDs and encapsulation for free | No deploy/reconcile story; migrations unsolved |

## Sources

- `lib/ur/basis.urs`, read in full: `xml`, `tag`, every tag's type, form tags, SQL types, `rpc`, sources, signals, channels.
- Ur/Web manual (`doc/manual.tex`), read in full: XML and SQL sections, structure of web applications, security model, FFI, compiler phases.
- Demos and commentary (`demo/prose`): `form.ur`, `link.ur`, `counter.ur`, `increment.ur`, `react.ur`, `roundTrip.ur`, `chat.ur`, `constraints.ur`, `outer.ur`, `sql.ur`, `buffer.ur`, `cookieSec.ur`, https://github.com/urweb/urweb/tree/master/demo.
- A. Chlipala, "Ur/Web: A Simple Model for Programming the Web", POPL 2015, http://adam.chlipala.net/papers/UrWebPOPL15/UrWebPOPL15.pdf (text extracted; two-column extraction read in full): FRP runtime, channels, deployed users, pain points, related work (Links, Hop, Ocsigen, Opa).
- A. Chlipala, "An Optimizing Compiler for a Purely Functional Web-Application Language", ICFP 2015, http://adam.chlipala.net/papers/UrWebICFP15/UrWebICFP15.pdf: schema check at start-up, page-handler classification (CSRF, GET).
- E. Z. Yang, "Managing the server/client split in Ur/Web" (2012), http://blog.ezyang.com/2012/07/managing-the-server-client-split-in-ur-web/.
- FAQ, http://www.impredicative.com/ur/faq.html: ownable entities.
- Compiler source `src/sidecheck.sml`, `src/effectize.sml`, `src/monoize.sml`: error strings.
- Mailing-list thread (August 2015), https://www.mail-archive.com/ur@impredicative.com/msg02090.html: GET side-effect error.
- GitHub issues #65, #113 and PR #288 (via the GitHub API, 2026-12-20).
- Comparison pages in this repo: [Wing phases](../wing/phases.md), [TypeScript + effect metaprogramming](../typescript-effect/metaprogramming.md#jsx-typing), [design §11.4](../../design.md#114-typed-dom).
