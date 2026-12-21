# Links: metaprogramming

Links has almost no user-level metaprogramming: no macros, no compile-time execution, no type-level computation, no derivation, no reflection API. What it has instead is a few built-in embedded languages whose syntax and typing are fixed by the compiler: XML literals with antiquotation and `l:` event attributes, formlets, regular expressions, comprehensions that the runtime turns into SQL, and table, lens and temporal syntax. Its main contribution to this topic is **language-integrated query by types rather than by quotes**: a function is eligible to become SQL because its effect row lacks `wild`, and the server compiles it to SQL at run time by reading the IR of the closures it was given. Cheney, Lindley, Radanne and Wadler (PEPM 2014) proved this effect-based approach and F#'s quotation-based approach equally expressive. Back to [overview](overview.md).

Version read: Links `master` at `7100e28` (2025-06-20). Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not compiled.

---

## 1. What is absent

| Facility | Links |
| --- | --- |
| Macros, syntax extension | None. `--pp=<command>` pipes source through an external Unix preprocessor (quick-help, "Running links") |
| Compile-time execution | None |
| Type-level computation | None: no type families, conditional or mapped types, no `typeof`/`keyof` |
| Deriving | None (no type classes to derive) |
| Runtime type reflection | None for programs; types are erased |
| Runtime code reflection | None for programs; the implementation does it internally for queries (§4) |
| Quotation of host code by users | None; quoting is implicit in `query { … }` |

## 2. Type-level computation

There is none. Types are first-order terms over rows and kinds; a type alias is a parameterised abbreviation (`typename R(r::Row) = (x:Int|r)`), expanded, never evaluated. Row polymorphism covers "at least these fields" and "this field absent" ([type-system §4](type-system.md#4-rows-records-variants-and-effects-share-one-mechanism)), and that is the full extent of computing with structure in types.

## 3. Derived structural types

Two places derive a type from another, both built in.

A table declaration derives the write and insert rows from the read row and its constraints. **(real, quick-help, "Table constraints")**

```links
links>
  var t = table "people" with (id:Int, name:String, nationality:String)
                         where id readonly, nationality default from db;
t = (table people) :
  TableHandle((id:Int,name:String,nationality:String),
              (name:String,nationality:String),
              (name:String))
```

Relational lenses derive the row of an updatable view from lens combinators with functional dependencies. **(real, wiki "Relational Lenses")**

```links
var albumsTable = table "albums" with (album: String, quantity: Int) tablekeys [["album"]] from db;
var albumsLens  = lens albumsTable with { album -> quantity };
var joinedLens  = lensjoin albumsLens with tracksLens on album delete_left;
var droppedLens = lensdrop date determined by track default 2018 from joinedLens;
```

Neither is available to user code as a general mechanism; a user cannot write `Writable(r)` as a type function.

## 4. Language-integrated query: quotation by types

A comprehension over a table (`<--`) or a `query { … }` block is a request to run the code in the database. The compiler checks two things statically: the body is tame (no `wild`) and the result type is a flat relation (subkind `Base`). Everything else happens at run time. **(real, Lindley & Cheney 2012, §1.3)**

> A single effect, called wild in Links, is assigned to any code that cannot be run on the database as part of a query. In particular, general recursion is wild, but lambda abstractions are not. We say that code is tame if it does not have the wild effect. Cooper's key result is that any tame expression with flat relation type can be translated to a single SQL query.

At run time, the server translates the IR of the query and of every closure it captures into a query term, normalises it, and prints SQL. Closures are opened by looking up their code in the program's function table, so the predicate a caller passed in becomes part of the SQL. **(real, `core/query/query.ml`)**

```ocaml
| Closure (f, _, v) ->
  let open Q in
  let (_finfo, (xs, body), z_opt, _location) = Tables.find Tables.fun_defs f in
  let z = OptionUtils.val_of z_opt in
  let env' = Q.bind (empty_env env.policy) (z, xlate env v) in
  Q.Closure ((xs, body), env')
...
| Fun {fn_location = Location.Client; _} -> Q.query_error "Client function"
| Rec _ -> Q.query_error "Recursive function"
```

That is runtime code reflection, confined to the query compiler. The normal forms it reaches satisfy the **subformula property** (every subterm's type is part of a free variable's type or of the result type), so a flat result type forces a flat, nesting-free term. **(real, Cheney, Lindley, Wadler, ICFP 2013, §5.3)**

> Every quoted term of flat type can be normalised to a term that is isomorphic to a single SQL query.

What the user writes is an ordinary higher-order function. **(real, quick-help, "Database abstraction")**

```links
fun selectedShops(pred) {
  for (p <-- parlors) where (pred(p)) e
}
```

"Links guarantees at compile time that this is achievable—or gives a compile-time error if not. This involves analyzing the program to ensure that callers of `selectedShops` never pass a function that Links cannot translate to SQL … an error is generated, usually at the call site, explaining that the function passed was 'wild'" (quick-help).

The PEPM 2014 paper names what this is. **(real, Cheney, Lindley, Radanne, Wadler 2014, abstract)**

> We consider two different, type-safe approaches employed by Links and F#. Both approaches provide rich dynamic query generation capabilities, and thus amount to a form of heterogeneous staged computation … We present two core calculi Eff and Quot, respectively capturing the essential aspects of language-integrated querying using effects in Links and quotation in LINQ. We show via translations from Eff to Quot and back that the two approaches are equivalent in expressiveness.

| | Links (effects) | F# / T-LINQ (quotes) |
| --- | --- | --- |
| How the user marks database code | Nothing; `<--` or `query`; types carry `wild` | `<@ … @>` quotes and `%` splices |
| What is checked statically | Tameness and flat result type | Quotation well-typed; flatness only by the normalisation theorem |
| When SQL is produced | Run time, from IR | Run time, from the quoted AST |
| Extra machinery | An effect and a subkind in the type system | Quotation syntax and a `run` |

Extensions build on the same normaliser: nested results by shredding (`query nested`), grouping and aggregation (`mixing_norm`), temporal queries, provenance (rewriting comprehensions so each result carries where- or lineage-provenance, with types that distinguish provenance from data; Fehrenbach & Cheney 2018), SPARQL (0.9.8 adds functions for SPARQL queries).

## 5. XML literals: typed embedded syntax

XML is written as XML, with `{ … }` escaping back to Links; the result has type `Xml`. **(real, quick-help, "XML Quasiquotes")**

```links
var nameLine = <#> Name: <b>{name}</b> </#>;
<div>
  {nameLine} <br />
  The Links Team
</div>
```

The type is just `Xml`: element names, attributes and nesting are not tracked. The 2006 paper planned regular expression types for XML ("we may add them in a future version"); they were never added. `l:` attributes are the exception: `l:name="{x}"` binds a variable and `l:onclick="{e}"` is a deferred handler, and both are checked statically by scope. Pages compose with page-splicing `{| p |}`. **(real, wiki "Page splicing")**

```links
sig myTemplate : (Page, Page) ~> Page
fun myTemplate (content, sidebar) {
  page
    <html><body>
      <main>{| content |}</main>
      <aside>{| sidebar |}</aside>
    </body></html>
}
```

Compare Ur/Web, where the HTML type records context, fields read and fields bound ([Ur/Web typed web §2](../urweb/typed-web.md#2-typed-html)).

## 6. Formlets as syntax

`formlet … yields …` is syntax for an applicative-functor value ([tiers §10](tiers.md#10-formlets-typed-composable-forms)). The idiom paper stresses that the sugar is optional: "the basic idiom structure could be implemented in any functional language and is quite usable without the sugar. We have created basic implementations of formlets in Haskell, OCaml, Python and C♯" (Cooper et al. 2008 §1). The desugaring is in `core/desugarFormlets.ml`.

## 7. Other embedded forms

| Form | Example | Checked |
| --- | --- | --- |
| Regex | `s =~ /^{s}.*/` | Syntax; interpolation of a string; becomes `LIKE` in queries |
| Database updates | `update (d <-- t) where (…) set (meaning = …)` | Fields against the table's write row |
| Temporal | `vt_insert`, `tt_insert`, `valid … to …` | Against `TemporalTable` |
| Foreign JavaScript | `alien javascript "/js/test.js" { setTitle : (String) ~%~> (); }` | Only the declared type, trusted |
| Process calculus sugar for sessions | `<\| offer s { case Add -> s(x).s(y).s[x+y].{close(s)} … } \|>` (`examples/sessions/calc-cp.links`) | Desugared (`core/desugarCP.ml`) to `receive`/`send`/`offer`, then typed |

## 8. Runtime reflection

Programs cannot inspect types or code. The REPL can: `@typeenv` prints the type environment and `@withtype` "search[es] for functions that match the given type" (quick-help, "Directives"). Inside the implementation, every function value carries its IR id, which the query compiler and the serialiser use (§4, [tiers §4.1](tiers.md#41-what-a-serialised-continuation-contains)); none of this is exposed.

## 9. Scorecard against the six goals

| Goal | Links | Note |
| --- | --- | --- |
| Dependent types | ✗ | Types never mention values |
| Mapped types | ✗ | Rows give "at least these fields" and absence, no type-level map; tables derive write rows by a built-in rule |
| Runtime type reflection | ✗ | Erased; REPL only |
| Runtime code reflection | ◐ (internal) | The query compiler opens closures' IR at run time; users cannot |
| Literal types | ✗ | Nullary variant tags instead |
| Derived structural types | ◐ (built-in) | Table read/write/needed rows; lens rows; not user-definable |

## 10. Options this suggests

| Option | Evidence | Cost |
| --- | --- | --- |
| Mark "can be staged to target T" with an effect, not a quote | Equivalent in power to quotation (PEPM 2014); user code stays ordinary higher-order functions | The target must be decided at run time from IR, so closures must keep their code available (no erasure of code) |
| Normalise to a target with a subformula-property theorem | One SQL query per flat result, provably; shredding for nested results | Recursion and most primitives banned inside the staged code |
| Built-in embedded syntaxes (XML, forms, regex, SQL) | Each works and is checked where it matters (scope of `l:name`, table rows) | No extension mechanism; XML is untyped beyond `Xml` |
| Formlets as a library with optional sugar | The idiom definition is portable | Sugar is compiler-specific |

## Sources

- Source (`master` at `7100e28`): `core/query/query.ml` (`xlate`, closure translation, query errors), `core/query/evalQuery.ml`, `core/desugarFormlets.ml` (existence), `core/lexer.mll` (keywords).
- Documentation: `doc/old/quick-help.pod` ("XML Quasiquotes", "Database access", "Database abstraction", "Query blocks", "Regular expressions", "Directives", "Running links"); wiki "Page splicing", "Relational Lenses", "JavaScript FFI", "Nested query results", "Temporal Databases" (headings).
- Lindley & Cheney, TLDI 2012: https://homepages.inf.ed.ac.uk/slindley/papers/corelinks.pdf (§1).
- Cheney, Lindley, Wadler, "A Practical Theory of Language-Integrated Query", ICFP 2013: https://homepages.inf.ed.ac.uk/slindley/papers/practical-theory-of-linq.pdf (abstract, §1, §5.3).
- Cheney, Lindley, Radanne, Wadler, "Effective Quotation", PEPM 2014: https://www.pure.ed.ac.uk/ws/files/12559505/Cheney_Lindley_et_al_2014_Effective_Quotation.pdf (abstract and introduction).
- Cooper, Lindley, Wadler, Yallop, formlets (idiom's guide): https://homepages.inf.ed.ac.uk/wadler/papers/formlets/formlets.pdf (§1).
- Fehrenbach & Cheney, "Language-integrated provenance": https://arxiv.org/abs/1607.04104 (abstract).
- Cooper et al., "Links: Web Programming Without Tiers", FMCO 2006 (XML types remark, §2.1).
- Lindley & Morris 2017 (process-calculus sugar, §1.5.1).
