# Ship: metaprogramming

How Ship computes over types and code: at compile time (`comptime`, quotes, `describe_module`, derivers), in the type system (sparse patches, projections, functors, polymorphic tags), in its libraries (codecs, SQL, RPC, CSS), and at tooling time (the codebase store queried and edited as S-expressions). Back to [overview](overview.md).

## Summary

| Layer | Ship mechanism | Runs |
| --- | --- | --- |
| Values computed early | `comptime { … }` over ordinary pure functions | Compiler, hermetic |
| Code that writes code | `#( … )` quote, `$( … )` splice, `fn expands` | Compiler, at each call |
| Code that reads code | `describe_module(M)` → `Std.Meta.Module` (types, modes, rows, typed bodies of pure fns) | Compiler, in `comptime` or functor bodies |
| Policy | `Std.Comptime.fail(target, message)` | Compiler |
| Instances | Derivers `Std.Meta.Type -> Std.Meta.Derived`, opt-out by `Std.Derive.except` | Compiler, hermetic |
| Type computation | Functors, `sparse`, `Project`, `embed`, open tag rows | Type checker |
| Code as data | CAD store, `ship query` patterns, S-expression edit batches, `Std.Codebase` | Tooling, daemon |
| Run time | Derived `Std.Inspect`, `Std.Wire.Value`, `#observe` | Program |

The headline: Ship's metaprogramming is **compile-time and tooling-time**, never run-time. There is no run-time `Type` value and no run-time syntax of closures. Everything that inspects code is a pure, hermetic function whose result feeds the hash ladder.

## Comptime and hermeticity

### `comptime` runs ordinary functions

Any pure Ship function runs in the compiler; there is no separate macro language.

```ship
/// Pure function runnable at compile time via comptime
fn factorial_ct(n: Int): Int =
  if n <= 1 { 1 } else { n * factorial_ct(n - 1) };
```

```ship
let fact6 = comptime { factorial_ct(6) },
#expect fact6 == 720,
```

### What a `comptime` may perform

A `comptime` has a closed effect row of four read-only, build-scoped services. Anything else is a type error, reported with the row it needed.

```lisp
(add
  ;> a `comptime` may perform Std.Asset.Build.Service, Std.Build.Service, Std.Codebase.Read.Service and Std.Files.Read.Service, but `Std.Console.Service.print("hi")` performs Std.Console.Service
  (let greeting (comptime (Std.Console.Service.print "hi"))))
```

A `comptime` may **read the codebase** (`Std.Codebase.Read.Service`) and **read files** (`Std.Files.Read.Service`). Both reads are recorded in `closure_hash` ("comptime file reads", "`Std.Name` path reads"), so a cached expansion is invalidated when what it read changes ([tooling.md](tooling.md#the-hash-ladder)).

### Errors are rejected too

The error row of a `comptime` is empty: a compile-time failure must be handled, not leaked. Top-level values, a provider's `drop`, and tests must handle everything too.

```lisp
  ;> a `comptime` raises nothing, but `divide(1, 0)` raises :division_by_zero
  (fn baked () (comptime (divide 1 0)))
```

### Foreign code is rejected on every compile-time path

`provides [Libm]` (a C library) is refused in `comptime`, derivers, expanders, `ensures` postconditions and `meta` arguments. This is the rule that makes `closure_hash` sound across machines.

```lisp
  ;> a `comptime` provides nothing, but `Libm.fabs(-1.5)` provides Libm
  (let bad_comptime (comptime (Libm.fabs -1.5)))

  ;> an `ensures` postcondition cannot provide or handle effects
  (fn bad_ensure ((x Std.Float)) (returns Std.Float)
    (ensures (res) (== (Libm.fabs res) res))
    x)

  (meta foreign_float_tag Std.Float (on Type))

  ;> an `ensures` postcondition cannot provide or handle effects
  (type BadMeta (meta (foreign_float_tag (Libm.fabs -5.0))) (record (.x Int))))
```

The last two forms also show **user-defined metadata**: `(meta foreign_float_tag Std.Float (on Type))` declares an attribute that carries a `Std.Float` and may be attached to types. Its argument is evaluated at compile time under the same hermetic rules.

### Compile-time constants discharge invariants

`ensure` is a run-time check, but when every argument is a constant the compiler evaluates it and removes the error row (`PortRange`, and constant `sparse` patches: [type-system.md](type-system.md#ensure-invariants)).

## Quotes and expanding functions

### Hygienic quotes

`#( … )` quotes an expression as a `Std.Syntax.Expr`; `$( … )` splices one in. In Tree, they are `(quote …)` and `(splice …)`.

```ship
/// Return a hygienic quoted expression adding an AST node to itself
fn twice_code(
  code: Std.Syntax.Expr
): Std.Syntax.Expr = #($(code) + $(code));
```

```lisp
(fn twice_code (doc "Return a hygienic quoted expression adding an AST node to itself")
  ((code Std.Syntax.Expr)) (returns Std.Syntax.Expr)
  (quote (+ (splice code) (splice code))))
```

Hygiene is a by-product of the store: "quotes resolve definitions by CAD identity and stamp deterministic content-hashed local scopes", so a quoted `+` is the definition with that `@id`, not whatever `+` is in scope at the use site.

### `fn expands`: a macro is a function marked as expanding

There is no `macro` keyword. A function marked `expands` receives its arguments as syntax and its result replaces the call.

```ship
/// An expanding macro that splices an expression twice at compile time
fn expands double_expr(
  expr: Std.Syntax.Expr
): Std.Syntax.Expr = twice_code(expr);
```

```ship
let dbl = double_expr(21),
#expect dbl == 42,
#expect.expand(
  comptime { twice_code(#(5)) },
  #(5 + 5)
)
```

`#expect.expand` is a test assertion over syntax: it compares two quoted trees, so macro output is unit-tested like any value. The book's own chapter scaffolding (`Book.p`, `Book.h2`, `Book.chapter`) is written as ordinary expanders.

### Type-directed expanders on behaviors

A behavior op can itself be `expands`: each canonical instance rewrites calls of that op **for its type**, while they are type-checked. The rule is that such a rewrite performs, provides and raises nothing.

```lisp
  (module (behavior interface) BadExpandOp (types 'a)
    (op (expands) rewrite ((x Std.Syntax.Expr)) (returns Std.Syntax.Expr)))

  (module (behavior canonical (BadExpandOp Int))
    ;> `BadExpandOp(Int).rewrite` rewrites calls of `BadExpandOp.rewrite` while they are checked, so it performs nothing, provides nothing, and raises nothing
    (fn rewrite ((x (at (once) Std.Syntax.Expr))) (returns Std.Syntax.Expr)
      (do (let _ (Libm.fabs -3.0)) (quote 1))))
```

This is the closest Ship comes to type-dependent syntax: a macro selected by instance resolution. Note the mode on the argument, `(at (once) Std.Syntax.Expr)`: the syntax is linear, so an expander that duplicates its input must say so.

### Expanders that read a lambda's body

`Std.Datastar.Select.at` takes a projection lambda and expands it into a field *name* plus an accessor, so a typo is a compile error:

```lisp
    ;> `SignalsSuite.SearchScope.t` has no field `.nope`: in expansion of `Std.Datastar.Select.at(SignalsSuite.SearchScope.signals(), fn(s) { s.nope })` (expands to `Std.Datastar.Signal.projected(SignalsSuite.SearchScope.signals(), "nope", pure fn!(a) { a.nope })`)
    (fn select_unknown_field ()
      (Std.Datastar.Select.at
        (SignalsSuite.SearchScope.signals)
        (fn (s) (.nope s))))
```

This is TypeScript's `keyof`-via-lambda trick done as syntax: the macro reflects the lambda, extracts `"nope"`, and emits both the string and a checked accessor. Errors inside an expansion print the call and its expansion.

## Reflection: `describe_module` and `Std.Meta`

### `describe_module(M)`

Inside a `comptime` block or a functor body, `describe_module(M)` returns a canonical, lexicographically sorted `Std.Meta.Module`. Per the book it describes "every type, value, and function — including parameter modes, effect/error rows, origin (`Native` vs `Included`), visibility, and for pure (`effects []`) functions, their hygienic typed CAD expression tree `Std.Meta.Fn.body: Std.Option(Std.Meta.Expr)`."

| Field reflected | Example of what it enables |
| --- | --- |
| Types and their shapes | Derivers, table generation |
| Parameter modes (`@ local`, `@ unique`, `@ shared`) | Rejecting non-shareable members |
| Effect and error rows | `Std.Domain` rejecting an effectful command |
| Origin (`Native`/`Included`) | Diamond-aware `include` checks |
| Visibility | Generating only public API surfaces |
| Typed body, **only for pure functions** | SQL pushdown of predicates, verification |

The body is exposed only when `effects []`. That is Ship's answer to [our open question 2](../../design.md#open-question-2-reflection): syntax is visible only for code with no effects, and only at compile time. The book shows no code calling `describe_module` directly; the shapes of `Std.Meta.Module` and `Std.Meta.Expr` are not printed.

### `Std.Comptime.fail`: policy anchored on a symbol

A library reads a module, decides it violates a rule, and fails on the offending member "with the full functor instantiation stack attached automatically". The book's examples are prose: an effectful function inside a pure `Command` module, and a predicate in a `Spec` that cannot be pushed down to SQL. The domain guide says the same mechanism rejects bare `==` on nullable columns and dialect-divergent operators (`Lower`, `LikeCI`, unproven `DivInt`) in `Std.Domain.Database.Pushdown` ([domain.md](domain.md#domain-derived-tables-and-sound-pushdown)).

```ship
// shape of the call, from the book's prose (no code block is printed)
Std.Comptime.fail(target, message)
```

Typed bodies plus `fail` are what let `Std.Domain` treat a pure Ship predicate as a query: reflect the body, translate what both SQL dialects agree on, `fail` on the rest.

### Reflection of syntax as data: `Std.Syntax`

The syntax tree is an ordinary library type with `ensure`-checked names. `ModuleName` validates spelling; `ModulePath.parse` handles qualified paths.

> "Inside `Std.Syntax`, `let path = ModulePath.parse("::Std.Sql_2");` gives you `path.absolute == true` and a final segment equal to `ModuleName("Sql_2")`. A doubled dot leaves an empty segment, so `A..B` raises `:invalid_module_name`."

Module headers round-trip through it: "decoding `(module (table) Orders (scope ::Org.Tenant Account))` gives two paths in `scopes`". A behavior bound such as `badge('a: Summarize)` is a `Binder` with a `Requirement` holding a `ModulePath`.

### `#name`: stable names as values

`#name(X)` turns a definition into a stable name value (its CAD identity), used where TypeScript would use a string key.

```ship
/// Derive a stable, collision-free Html.Id for a BoardItem so morphing preserves node identity across reorders
fn board_row_id(id: Int): Id =
  Id.at(Id.keyed(#name(BoardRowTag)), id);

/// Client-only LocalSignal (`_s_...`) controlling light/dark theme without hitting the server
fn light_theme_sig(): LocalSignal(Bool) =
  LocalSignal.of(#name(ThemeTag));
```

In Tree it is `(Std.Name.of OptTag)`. Reads of `Std.Name` paths are part of `closure_hash`, so renaming a tag invalidates what depended on it.

## Behaviors and derivation

Behavior declaration and canonical instances are in [type-system.md](type-system.md#behaviors).

### What is derived without asking

| Behavior | Derived for | Declined for |
| --- | --- | --- |
| `Std.Inspect` | Every record and variant | — |
| `Std.Equality`, `Std.Order` | Concrete data types | Opt-out via `except` |
| `Std.Wire.Encode` / `Decode` (JSON, `Std.Wire.Value`, `Std.Wire.Binary`) | Every concrete data type | Functions, and anything containing an opted-out type |
| `Std.Share` (cross-domain `@ shared`) | Immutable types, recursively | Mutable fields, builders, slices, `Std.Drop`, linear resources |
| Database rows, `.New` inserts | Tables in a `database` | — |
| HTTP clients | `module api` | Params lacking `Std.Http.RequestDecode` |

### Deriving is a function over `Std.Meta.Type`

A behavior that can be derived names a deriver in a `(deriver)` submodule. The deriver is an ordinary function `Std.Meta.Type -> Std.Meta.Derived`, must be hermetic, and can return `Declined "reason"`.

```lisp
  (module BadDerive
    (fn derive ((described Std.Meta.Type)) (returns Std.Meta.Derived)
      (do (let _ (Libm.fabs -2.0)) (Std.Meta.Derived.Declined "uses C"))))

  ;> its deriver `BadDerive.derive` takes a Std.Meta.Type and gives a Std.Meta.Derived, performing nothing and raising nothing, but it is fn(Std.Meta.Type) -> Std.Meta.Derived @ placed provides [Libm]
  (module (behavior interface) BadDerivable (types 'a)
    (module
      (deriver)

      (let derive BadDerive.derive))

    (op mark ((x 'a)) (returns Int)))
```

The decline reason surfaces at the use site, chained through the fields that caused it:

```lisp
  ;> `Std.Json.encode(handler)` needs Handler to have `Std.Wire.Encode`, but `Handler` has none: `Std.Wire.Derive.encode` declines it: a function cannot be encoded
  (fn send_handler ((handler Handler)) (returns String)
    (Std.Json.encode handler))
```

### Opting out: `Std.Derive.except`, and it propagates

```lisp
  (type Secret (meta (Std.derive (Std.Derive.except Std.Wire.Encode)))
    (record (.pin Int)))

  (type Vault (record (.owner String) (.secret Secret)))

  ;> `Std.Json.encode(vault)` needs Vault to have `Std.Wire.Encode`, but `Vault` has none: `Std.Wire.Encoder.field(slots, 1, value.secret)` needs Secret to have `Std.Wire.Encode`, but `Secret` has none: it is declared without `Std.Wire.Encode` via `derive` metadata
  (fn send_vault ((vault Vault)) (returns String) (Std.Json.encode vault)))
```

The error shows the derived code (`Std.Wire.Encoder.field(slots, 1, value.secret)`): derived instances are real, inspectable Ship. The same opt-out removes ordering:

```lisp
  (type Unordered (meta (Std.derive (Std.Derive.except Std.Equality Std.Order)))
    (record (.n Int)))

  ;> `Std.Map %{ Unordered { n = 1 } => "a" }` needs Unordered to have `Std.Order`, but no canonical implementation of `Std.Order` covers Unordered
  (fn unordered_key () (returns (Std.Map Unordered String))
    (Std.Map (=> (Unordered .n 1) "a")))
```

## Modules and functors as type-level computation

Functor syntax, transparent constraints and `include` are in [type-system.md](type-system.md#modules-and-functors).

### Library functors generate whole APIs

The heavy metaprogramming in Ship's standard library is functor application, often with `describe_module` inside: `Std.Rpc.Service(NotesGroup)`, `Std.Domain.OnActors(Model, Pool|Cluster)`, `Region(module type { … })`, and the store decorators `Cached`, `Audited`, `SoftDeleted`, `TenantScoped`, `EmulateFilter`.

### Instance types: types named by values

`self.Node`, `a.ID` and `self.nodes.Index` are types *named by* values; there is no computation in them ([type-system.md](type-system.md#value-dependent-types-instance-types)).

## Structural derivations

Ship's equivalents of TypeScript's `Partial`, `Pick`, intersection and mapped types are built-in type formers and declaration forms, not user functions:

| Former | Derives | Page |
| --- | --- | --- |
| `sparse { ..T }` | Every field `Option`, three states, base `ensure`s kept | [type-system.md](type-system.md#sparse-patches) |
| `Project(T, .a, .b)` | Record of picked fields | [type-system.md](type-system.md#with-project-sparse) |
| `embed` | Nominal composition with promoted fields | [type-system.md](type-system.md#nominal-embed) |
| Contract-inferred signatures | Implementation signature from contract | [type-system.md](type-system.md#private-type-seal-type-contract-inferred-signatures) |
| `database` / `table` | Row record, `.New` insert record, DDL, `transaction`, `test_db()` | [domain.md](domain.md#typed-databases) |
| `module api` | Typed client `Api.client(url)` | below |
| Codecs | JSON, `Std.Wire.Value`, `Std.Wire.Binary` | below |

The `.New` type is a derived structural type computed from column metadata (`database.key`, `database.default`): exactly a mapped type over a schema.

### Codecs: one derived schema, three encodings

```ship
type Order = {
  id: Int;
  items: Std.Array(LineItem);
  note: Std.Option(String)
};

/// Decode JSON text back into a typed Order
fn decode_order(raw: String): Order =
  Std.Json.decode(raw);
```

Every concrete type derives `Std.Wire.Encode`/`Decode`. `Std.Json.encode`, `Std.Json.decode`, `Std.Wire.to_value` and `Std.Wire.Binary` "all share one derived structural schema". `Std.Wire.Decode` runs the type's `ensure`, so decoding validates. The workspace policy graph is itself round-tripped through `Std.Wire.Binary` in a test.

### Typed HTTP: routes in the type, client derived

```ship
module api CqrsApi /"guide" {
  op events(): Stream(
    effects [BoardRegion.Patch]
  ) = GET /"cqrs"/"events";

  op toggle(id: Int) #{
    status = 204;
  }: Unit = POST /"cqrs"/"toggle"/{id};
}

module server CqrsServer <: CqrsApi {
  fn events() = {
    let rows = BoardStore.items();
    Stream.of(
      fn() { BoardRegion.Patch.Outer(rows) }
    )
  };

  fn toggle(id) = BoardStore.toggle(id);
}
```

Routes are part of the `api` module; `CqrsApi.client(url)` is derived, and its `c.toggle(id = 1)` is typed. The effect row is an architecture rule: only `events` may emit `BoardRegion.Patch`, so a command cannot push view updates (CQRS enforced by types). A parameter that is neither in the path nor decodable is rejected:

```lisp
    (module (api) BadNonScopeApi (path "bad-non-scope")
      ;> parameter `s` is not in the URL path and needs `Std.Http.RequestDecode`: Int to have `Std.Http.RequestDecode`, but no canonical implementation of `Std.Http.RequestDecode` covers Int
      (op wrong ((s Int)) (returns Std.Http.Text) (post "wrong")))
```

Typed RPC (a functor over a schema group with a hashed schema) is in [effects.md](effects.md#rpc).

## DSLs built on expanders

### Scoped CSS

`css { … }` is an expander producing a typed, scoped `Std.Css.Class`. Its expansion runs a `comptime` template build and registers the scoped class.

```ship
let card_css = css {
  border: 2px solid #262624;
  padding: 0.75rem 1rem;
  background-color: #efede8;
};
```

Holes are typed by CSS value kind. The macro classifies each hole by a tag and checks it against the property's closed row, so a CSS property's grammar is a tag row:

```lisp
    ;> the arms of `match` take [< :color ], but `Std.Css.Value.kind_of(Std.Option.Some(b))` is [ :length ]: in expansion of `css { color: ${len}; }` (expands to `{ let a = Std.Css.Internal.register_scoped(0, comptime { Std.Css.Block.to_template_with_deps(Std.Css … olor -> () }; Std.Css.Writer.render_parts(b) }]) }`)
    (fn hole_wrong_kind ((len Std.Css.Length)) (css (decl color (hole len))))

```

The trick: the expansion contains a `match` whose arms list the allowed kinds; exhaustiveness checking over a closed tag row *is* the validation. No type-level programming is needed. Holes must have a `Std.Css.Value` instance of the right kind; a bare `String` has none, so CSS injection is a type error:

```lisp
    ;> `Std.Css.Value.kind_of(Std.Option.Some(b))` needs String to have `Std.Css.Value`, but no canonical implementation of `Std.Css.Value` covers String: in expansion of `css { content: ${s}; }` (expands to `{ let a = Std.Css.Internal.register_scoped(0, comptime { Std.Css.Block.to_template_with_deps(Std.Css … tent -> () }; Std.Css.Writer.render_parts(b) }]) }`)
    (fn bare_string_rejected_in_content ((s String))
      (css (decl content (hole s))))
```

`Std.Style` lowers one OKLCH style block to CSS, 24-bit ANSI and linear GPU colour.

### Typed HTML builders

HTML builders are ordinary functions under a `Sink` effect, or values of `Std.Html.Document`; attributes and classes are typed, the tree shape is not.

```ship
fn render_banner(
  heading: String,
  body: String
): Std.Html.Document =
  Std.Html.Document.of_root(
    Std.Html.Document.Head.of(heading),
    Std.Html.section(
      class = card_css,
      Std.Html.h1(Std.Html.text(heading)),
      Std.Html.p(Std.Html.text(body))
    )
  );
```

### Components emit into a sink; context is an effect

```ship
fn render(
  id: Id,
  rows: Data
): Unit effects [Sink(Action)] =
  section(
    ~id,
    ul(
      for item in rows {
        li(
          id = board_row_id(item.id),
          text(f"${mark}${item.title}")
        )
      }
    )
  );
```

```ship
fn render_client_ui(): Unit effects [
  InForm
  | Interactive
  | Sink(Action)
] = {
```

A component returns `Unit` and writes nodes to `Sink(Action)`. Context such as "inside a form" or "interactive" is an effect in the row, so a component that renders an `input` must be called where `InForm` is provided.

### How typed is it, compared with §11.4?

| Property | Ship | Our requirement ([§11.4](../../design.md#114-typed-dom)) |
| --- | --- | --- |
| Element type | `Unit` under `Sink(Action)`, or `Std.Html.Document` | `Html<"ul", {class:"list"}, [Html<"li",{},[Text]>]>` |
| Attributes | Named, typed arguments (`class: Std.Css.Class`, `id: Id`, `kind: InputKind.Text {...}`) | Typed per tag from spec tables |
| Content model | Partly, through context effects (`InForm`, `Interactive`) | `Permits<parent, child>` proof per edge |
| Injection | `text(...)` escapes; raw HTML is a separate `Std.Http.RawHtml` | Same |
| Escape hatches | `Action.raw("...JS string...")` | None planned |

Ship types what a node may contain and which context it needs, but the tree shape is not in any type: two components with different trees have the same type. That keeps types small (our [open question 17](../../design.md#open-question-17-typed-dom-ergonomics)) at the cost of the property we want: comparing or diffing view structure statically. Its context-as-effect trick is worth taking for content-model rules that depend on ancestors rather than parents. The browser runtime (Datastar) is in [effects.md](effects.md#datastar-regions-and-signals).

### Ship as a shader language

Ship functions also compile to WebGL shaders; how is **unverified** ([runtime.md](runtime.md#targets)).

## The codebase as data

Ship's strongest metaprogramming is outside the language: the program is a database of canonical S-expression trees, and tooling queries and rewrites it structurally. Surface syntax is a projection; Tree is canonical. Edit batches, structural queries, gates written as Ship, and `Std.Codebase` hash deltas are all in [tooling.md](tooling.md). Two facts matter here: `Std.Codebase.Read.Service` is one of the four services a `comptime` may use, so **compile-time code can read the codebase** (what the read API returns is not documented); and gate queries are strings inside a `NonEmptyString`, not typed values.

## At run time

### Derived `Std.Inspect` and `#observe`

Every record derives `Std.Inspect`, rendered by `#observe` ([tooling.md](tooling.md#testing)). That is printing, not reflection.

### `Std.Wire.Value`: dynamic data, not dynamic types

`Std.Wire.to_value(order)` produces an untyped value tree (with `Std.Wire.Value.Null`), the run-time view of a type's shape. There is no run-time `Type`, no field iteration by name, and no access to a closure's syntax.

```ship
    let wire_val =
      match Std.Wire.to_value(order) {
        | v -> v
        | error _ -> Std.Wire.Value.Null
      },
```

### Closures are opaque

Functions are never encodable, and closures do not cross the wire at all: there is no closure serialization by hash. The only reflection of a function is its typed body at compile time, and only if it is pure.

## Limits

- No user-written type-to-type function over rows; `sparse`, `Project`, `database`, `module api` are built in, while CSS, signal projections and the book are expanders.
- No run-time type or syntax reflection.
- No string or number literal types ([type-system.md](type-system.md#no-string-or-number-literal-types)).
- `Std.Meta.Module`/`Std.Meta.Expr` shapes are undocumented; no printed code calls `describe_module` or `Std.Comptime.fail`.
- RPC ids and tags are hand-written ([effects.md](effects.md#rpc)).

## Scorecard

Against Sam's goals: "the best of dependent types, mapped types, runtime type and code syntax reflection, literal types and derived structural types."

| Goal | Ship | Why |
| --- | --- | --- |
| Dependent types | Partial | Path-dependent instance types (`a.Node`, `tree.Decl`) only; refinements are run-time `ensure`, proved only for constants |
| Mapped types | Partial | Built-in `sparse`, `Project`, `.New` and derived clients cover the common cases; no user-written type-to-type function over rows |
| Runtime type reflection | None | `Std.Meta.Type` exists only at compile time; at run time only `Std.Inspect` printing and untyped `Std.Wire.Value` |
| Runtime code/syntax reflection | None | Typed bodies of pure functions at compile time; closures opaque at run time. **Strong at tooling time** (store, queries, batches) |
| Literal types | Partial | Polymorphic `:tag` rows, open/closed, with payloads and narrowing; no string or number literal types |
| Derived structural types | Strong | `sparse`, `Project`, `embed`, codecs, DB rows/inserts, API clients, `Std.Share`, all from one declaration, with propagating opt-outs |

## What we take

| Idea | Where it goes |
| --- | --- |
| A deriver is an ordinary hermetic function `Meta.Type -> Derived` with a `Declined(reason)` case; decline reasons chain through fields to the use site | [§6.4](../../design.md#64-derivation): derivation as library code; the decline chain is the error UX |
| `Derive.except` as type metadata that propagates to containers (`Vault` loses `Encode` because `Secret` did) | [§6.4](../../design.md#64-derivation): opt-out for secrets; also tie to `cap` kind ([§8.2](../../design.md#82-closure-serialization)) |
| Typed bodies reflected **only for pure functions**, only at compile time | [§8.3](../../design.md#83-reflection): a concrete point on the spectrum; ours can extend it to run time under `Reflect` |
| `Comptime.fail(target, msg)` anchored on a symbol with the functor stack | Library-defined policy errors: IAM, Domain, SQL pushdown |
| `comptime` has a closed effect row (`Build`, `Codebase.Read`, `Files.Read`, `Asset.Build`), and reads are recorded in `closure_hash` | [§8.1](../../design.md#81-three-stages), [§13.1](../../design.md#131-identity): comptime is an effect row, not a special mode |
| Hygiene by content identity: a quoted name is an `@id` | Free for us once [§13.1](../../design.md#131-identity) exists |
| `#expect.expand`: macros tested by comparing quoted trees | Testing for derivers and DSL expanders |
| Expanders selected by instance (`op (expands)` on a behavior) | Type-directed syntax for DSLs like dataframes ([§11.5](../../design.md#115-dataframes-and-other-dsls)) |
| Expander that reads a lambda to get a field name (`Select.at`) | Optics from lambdas: `Order.qty` ([§6.4](../../design.md#64-derivation)) |
| A DSL's grammar as a closed tag row checked by exhaustiveness (CSS kinds) | Typed DOM attributes and CSS ([§11.4](../../design.md#114-typed-dom)) without heavy type-level code |
| `database` and `module api` declarations derive rows, inserts and clients | Alchemy resources: Props/Attributes/bindings derived from one declaration ([§11.1](../../design.md#111-infrastructure)) |
| `#name(X)`: definition identity as a value | Stable keys for Logical IDs, signal names, DOM ids |
| Queries and gates over structural diffs, written as tested code | [§13.3](../../design.md#133-gates) |

## What we leave

| Ship choice | Why not for us |
| --- | --- |
| Built-in `sparse`/`Project` with no user-level row functions | [§6.2](../../design.md#62-type-level-computation) wants `Partial`, `Getters` as ordinary functions over `Row` |
| No run-time type or syntax reflection | Sam requires both; we pay for it with a `Reflect` effect ([§8.3](../../design.md#83-reflection)) |
| RPC tags and ids written by hand, hash over declarations | Hash the derived codec of the types themselves |
| Gate queries as strings in `NonEmptyString` | Queries should be typed values (quoted patterns), checked like code |
| Reflection shapes (`Std.Meta.Module`, `Std.Meta.Expr`) undocumented and asymmetric | [§6.4](../../design.md#64-derivation) states reflect ∘ reify = id as a law |

## Questions for us

1. **[Open question 2](../../design.md#open-question-2-reflection), [§8.3](../../design.md#83-reflection).** Ship splits reflection by *stage* (compile time only) and by *purity* (bodies only for `effects []`). Do we make purity the gate for run-time syntax too, so `Reflect` is only needed for effectful closures, or keep one effect for everything?
2. **[§6.4](../../design.md#64-derivation).** Ship's `Declined(reason)` gives a derivation-failure chain for free. Should our derivers return `Derived | Declined(Text)` and should a decline on a refinement-carrying field say which refinement blocked it?
3. **[§6.2](../../design.md#62-type-level-computation).** `sparse` makes optional fields `Option(Option(t))`. Is our `Partial` defined that way, and does it keep the base type's refinements on present fields?
4. **[§13.3](../../design.md#133-gates).** If comptime can read the codebase (`Std.Codebase.Read.Service`), can gate queries simply be `comptime` functions over the structural diff, instead of a separate pattern language?
5. **[§11.1](../../design.md#111-infrastructure).** `database` derives `.New` (defaults become `Option`). Is a Resource's Props-vs-Attributes split the same derivation over one declaration (inputs = fields without `computed`, outputs = all)?
6. **RPC and closure identity.** Ship hashes RPC schemas but never ships closures. Our `code` hash ([§8.2](../../design.md#82-closure-serialization)) and a derived schema hash should be one ladder: is a binding's interface hash its `sig_hash`?
7. **[Open question 15](../../design.md#open-question-15-native-constructs-or-libraries).** Ship builds CSS, signal projections and its own book as expanders, but `sparse`, `Project`, `database`, `module api` as built-ins. Which side of that line do our row operations and resource declarations fall on?

## Sources

All read 2026-12-20. Book chapters fetched as Markdown (`https://ship-lang.dev/book/<slug>.md`); code reference pages as HTML.

Book, read in full: [comptime](https://ship-lang.dev/book/comptime/), [behaviors](https://ship-lang.dev/book/behaviors/), [records](https://ship-lang.dev/book/records/), [variants](https://ship-lang.dev/book/variants/), [modules](https://ship-lang.dev/book/modules/), [serialization](https://ship-lang.dev/book/serialization/), [databases](https://ship-lang.dev/book/databases/), [cad-and-hashing](https://ship-lang.dev/book/cad-and-hashing/), [topic-policies](https://ship-lang.dev/book/topic-policies/), [testing](https://ship-lang.dev/book/testing/), [domain-modeling](https://ship-lang.dev/book/domain-modeling/), [domain-database-guide](https://ship-lang.dev/book/domain-database-guide/), [web](https://ship-lang.dev/book/web/), [inference](https://ship-lang.dev/book/inference/), [effects](https://ship-lang.dev/book/effects/).

Book, read for the relevant sections (searched for derive/meta/comptime/name/expands): [rpc](https://ship-lang.dev/book/rpc/), [errors](https://ship-lang.dev/book/errors/), [datastar-guide](https://ship-lang.dev/book/datastar-guide/), [collections](https://ship-lang.dev/book/collections/), [shared](https://ship-lang.dev/book/shared/), [introduction](https://ship-lang.dev/book/introduction/), [functions](https://ship-lang.dev/book/functions/), [pattern-matching](https://ship-lang.dev/book/pattern-matching/), [tuples](https://ship-lang.dev/book/tuples/), [mutability](https://ship-lang.dev/book/mutability/), [modes](https://ship-lang.dev/book/modes/), [concurrency](https://ship-lang.dev/book/concurrency/), [uniqueness](https://ship-lang.dev/book/uniqueness/), [shared-tui-browser](https://ship-lang.dev/book/shared-tui-browser/), [jvm-and-android](https://ship-lang.dev/book/jvm-and-android/).

Code reference: [comptime](https://ship-lang.dev/code/comptime/), [behaviors](https://ship-lang.dev/code/behaviors/), [serialization](https://ship-lang.dev/code/serialization/), [records](https://ship-lang.dev/code/records/), [cad-and-hashing](https://ship-lang.dev/code/cad-and-hashing/), [sailing](https://ship-lang.dev/code/sailing/).

Site: [search](https://ship-lang.dev/search/) and its search index JSON (headings only; no `Std.Meta` reference pages exist).

In this repo: [design.md](../../design.md), [concepts.md](../../concepts.md).

Not available: the definitions of `Std.Meta.Module`, `Std.Meta.Type`, `Std.Meta.Expr`, `Std.Meta.Derived` and `Std.Codebase.Read.Service` (no reference pages); any code that calls `describe_module` or `Std.Comptime.fail` (prose only); the source of `Summarize(Ticket)`'s implementation; how `Sailing.program` lowers to GLSL; whether the RPC schema hash covers field structure. Ship was not installed or run.
