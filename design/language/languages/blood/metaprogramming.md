# Blood: metaprogramming

How far Blood gets toward Sam's goal: *"the best of dependent types, mapped types, runtime type and code syntax reflection, literal types and derived structural types."* Back to [overview](overview.md). Syntax, generics and refined types are on [type-system](type-system.md); the store on [tooling](tooling.md#the-definition-addressed-store).

Labels: **Real**, **Verified**, **Claimed**, **Inferred**, **Sketch**, **Unknown** ([overview](assessment.md#labels)). **Claimed** includes Kit's two November sketch images.

**What was read for this page.** Std `meta.blood`, `meta_nodes.blood`, `meta_attrs.blood` in full; `meta_derive.blood` (the `Default`, `Eq`, `Show` derivers and the signature checks); the `@deriver` declarations of every trait in std and the toolchain packages (20); `pkg/http/route.blood` and `http.blood` (the route and method derivers), `pkg/verify/README.md`, `pkg/abi/bridge_derive.blood` (doc comments); `std/cli/lib.blood` and thermite's `tmcli/cli.blood`; every diagnostic mentioning derive, quote, splice, attribute, const or bake (~120). Censuses: `@derive` 2,036 uses, `quote` 699, `std.meta.` 4,253 (none in app code).

---

## Evidence: two sketch images

In November the only metaprogramming evidence was **two images Kit Langton posted on 2026-11-08** ([x.com/kitlangton/status/2119521296698806406](https://x.com/kitlangton/status/2119521296698806406)), "(kinda sloppy) sketches" of "metaprogramming and all sorts of comptime functionality", which he called "a huge part of blood". The 0.0.4 compiler and std now show what shipped. It is a different mechanism: **derivation**, not type-returning functions.

| Image | Contents | In 0.0.4? |
| --- | --- | --- |
| `HWoNCTabAAANovm.jpg` "Comptime in Blood" | regex captures, refinements on constants, `partial(User)` | Refinements: yes ([type-system](type-system.md#refined-types-in-std-real)). Regex types and `partial`: no |
| `HWoNCyjbwAAoKRd.jpg` "One primitive" | `route`, `sql<Shop>`, `fmt` as functions returning `Type` | No. Routes ship as a deriver on functions (§2) |

Absence is Verified: no `-> Type` signature, no `regex(`, `sql<`, `fmt(` or `partial(` call, and no `comptime` or `macro` word appears in std, the toolchain packages, the 869 app files, or the compiler's diagnostics.

## At a glance

| Mechanism | What we have | Label |
| --- | --- | --- |
| Derivers | `@deriver(f, attrs: A, uses: [..])` on a trait; `f(s: std.meta.Schema) -> std.meta.DerivePlan` is ordinary Blood run by the compiler | Real |
| `@derive(..)` targets | structs, enums, functions; services per `std.meta` (no public user) | Real |
| Reflection at check time | `std.meta.Schema`: the target's fields, variants, attributes, refinements, layout, doc, the trait's signatures, which types already implement it | Real |
| Quote and splice | `quote { $x.$field }`, `$(expr)`, `..$list`, `$ty::<$(base)>(..$args)` | Real |
| Typed attributes | `@std.Show(show: f)`, `@http.Route(body: true, status: 201)`, `@cli.Command(positional: true)`, checked against the trait's attrs struct | Real |
| Compile-time evaluation | `const` initializers ("calls the eval stage can run with no `needs` and no allocation"); derivers under `@budget(max_steps = N)` | Real |
| Functions returning a `Type`, type-level computation | None | Verified absence |
| `comptime`, `macro` keywords | None | Verified absence |
| Hash literals | `#[0-9a-f]{6,64}` in the old highlighter; compiler symbols are `name#12hex` | Verified |
| Runtime type or code reflection | None found | Verified absence |
| Code as data | Definitions stored as trees by hash; quotes refer to stored definitions ("quote of a non-lineage reference") | Real diagnostics |

---

## 1. The sketched primitive that did not ship: a function that returns a type

The second sketch was titled **"One primitive: a function that runs while your code is checked and returns a type"**, Zig's model ([zig](../zig/overview.md)):

```blood
// Claimed: Kit Langton's sketch, 2026-11-08 (not in Blood 0.0.4)
fn route(path: str) -> Type fails { BadRoute } {
    let names = path.split("/").filter(s => s.starts_with(":"))
    struct { ${ names.map(s => quote { ${s.drop(1)}: str }) } }
}
```

**This did not ship** (Verified absence, above). What shipped keeps two of its ideas, an ordinary Blood function as the generator and `quote` with splices, but the function's input is a reflected declaration and its output is code for an `impl` or a sibling definition, never a new type expression. There are no anonymous record types to return into: every struct is declared with a name (Inferred, high: `std.meta.TyNode` has no anonymous-record node).

### Quote and splice

`quote { … }` builds an expression in a `std.meta.Builder`; inside it `$x` splices a value, `$(e)` an expression, `..$xs` a list (arguments, fields, match arms), and a spliced string in member position names a field or method. All Real:

```blood
// Real: std/meta.blood
pub fn std.meta.read_op(mut b: std.meta.Builder, op: std.meta.Operand) -> std.meta.Expr {
    match op {
        std.meta.Operand.Field { param, field } => {
            let base: std.meta.Expr = std.meta.param(mut b, param);
            quote { $base.$field }
        },
        std.meta.Operand.Local { name } => std.meta.local(mut b, name),
    }
}

pub fn std.meta.tuple_bind(mut b: std.meta.Builder, names: std.Vec<str>, scrut: std.meta.Expr, body: std.meta.Expr) -> std.meta.Expr {
    let items: std.Vec<std.meta.Pat> = [std.meta.push_pat(mut b, std.meta.PatNode.Bind { name: name.clone() }) for name: str in names];
    let pat: std.meta.Pat = std.meta.push_pat(mut b, std.meta.PatNode.Tuple { items });
    let arms: std.Vec<std.meta.MatchArm> = [std.meta.arm(mut b, pat, body)];
    quote { match $scrut { ..$arms } }
}
```

A quote is **untyped** while it is built: its value is a `std.meta.Expr`, an index into the builder's expression arena, with no type parameter (Real). The quoted tree grammar is small (`std.meta.QuoteTree`: splice, literal, binary op, field, method, call, record, block, match, let, local), and everything else is built with constructor functions (`std.meta.if_expr`, `let_expr`, `match_expr`, …). Names bind unhygienically on purpose: `tuple_bind`'s doc says "each name bound unhygienically so the fragments in `body` built elsewhere read it" (Real). Generated code is type-checked after expansion, like any definition; a deriver that writes ill-typed code fails at the use site, and the compiler names derived definitions in errors ("the callee is an anonymous derived definition (see the derived table, not this line)", Real).

---

## 2. "Same primitive, different libraries"

The sketch built three libraries on the one primitive. None ships in that form. The 0.0.4 analogues are derivers.

### A typed router

```blood
// Claimed (sketch)
const POST = route("/users/:id/posts/:post")
let p = POST.parse(url)?
```

Shipped instead: `@derive(http.Route)` on a **function**. The deriver reads the function's name and parameters and writes the handler `Route_for_<name>` that parses the request into them, calls the function, encodes the result and maps each error type to a status (Real, `pkg/http/route.blood`).

```blood
// Real: toolchain release, pkg/http/routes_tests.blood
@derive(Route)
pub fn post_api_tasks(mut todos: Todos, @Route(body: true, status: 201) new: NewTask) -> Task fails { Malformed } {
    let text: str = new.text.trim()
    if text.len == 0 {
        fail Malformed { at: 0 }
    }
    // …
}
```

"The method and path come from the function's name, `<method>_<segment>_..` (`by_<name>` is a `{name}` segment …). Any parameter may set `@http.Route(..)` instead" (Real doc). The doc also records a limit: "A route's method and path belong on the function, not on one of its parameters: a parameterless route can only use its name until functions carry attributes" (Real, `@todo`).

### Typed SQL against a schema type

Not shipped. `pkg/sqlite` binds SQLite through `extern service`, and std has a `std.sys.SqlValue` enum (Real); no query is checked against a schema at compile time (Verified absence).

### A typed format string

Not shipped. String interpolation (`"${r.name} (${r.rule})"`) covers formatting (Real).

### Errors point into the string

The sketch's diagnostic pointed at a column inside a string literal with a `fix`. Shipped derivers report differently: a deriver returns `DerivePlan.Refuse { field, reason }`, and the compiler prints "the deriver refused this `@derive`: read its message (usually a field the derive cannot handle), then drop that derive or write the `impl` by hand" (Real). A refusal names a field, not a span inside a literal.

---

## 3. Regexes whose captures are fields

Sketch only ("Regexes are parsed at compile time, and named groups become typed fields", Claimed). Thermite's regex package (`thermite/blood/pkg/regex`) compiles patterns at run time (Real). Nothing derives a type from a pattern (Verified absence).

## 4. Functions on types: `partial`

Sketch only:

```blood
// Claimed (sketch)
type UserPatch = partial(User)
```

The nearest shipped piece is inside derivers. `std.meta.instantiated_shape` substitutes type arguments through a definition's reflected fields (Real), so a deriver can compute "the fields of `T` with each type wrapped". It can then write functions over them, but not declare a new struct type for others to name: `std.meta.Item.Type` lets a service derive emit a sibling **enum** only (Real: "An `enum <name>` beside the deriving target"). A mapped struct type is therefore not expressible (Inferred, high).

---

## 5. No `comptime` or `macro` keyword; `derive` is an attribute

Still true for `comptime` and `macro`. `derive` is an attribute, not a keyword. How each question is now answered:

| Question | Answer in 0.0.4 | Label |
| --- | --- | --- |
| How is check-time evaluation triggered? | A `const` initializer is evaluated by the compiler's eval stage; a `@derive` runs the trait's deriver. Nothing else runs user code at check time | Real |
| What may a `const` compute? | "literals, other `const`s, and calls the eval stage can run with no `needs` and no allocation"; `provide` "cannot appear inside a `const`"; a `const` "is read each time it is named, so it cannot hold a linear value" | Real |
| Is there a macro language? | No. Code is built with `quote` inside ordinary functions | Real |
| How are impls derived? | A trait names its deriver with `@deriver`; `@derive(T1, T2)` on a declaration runs each | Real |
| Where do attributes come from? | Built-ins (`@inline`, `@overflow`, `@budget`, `@repr`, `@target`, `@export`, `@prelude`, …) and one attribute per derivable trait, spelled with the trait's path (`@std.Json(..)`, `@cli.Command(..)`) | Real |

---

## 6. What real code shows of the metaprogramming surface

### Derivers: a trait names a function (Real)

```blood
// Real: std/json.blood
@deriver(std.meta.derive_json, attrs: std.json.Attrs, uses: [std.json.lex, std.json.skip_ws, std.json.skip_value_at, std.json.check_depth_at, std.json.raw_value_at, std.json.put, std.json.put_raw_or_null, std.Default, std.Option])
pub trait std.Json {
    fn to_json(x: Self, mut out: [u8], mut at: u64);
    // …
}
```

`attrs` names the struct that types the trait's field attributes; `uses` lists "the definitions the trait's `@deriver(.., uses: [..])` lets derived code name, in order" (Real, `std.meta.Schema.uses` doc). Derived code can therefore call only what the trait declared, which keeps the generated code's dependencies explicit in the store (Inferred, medium).

The traits with derivers: std `Show`, `Eq`, `Hash`, `Ord`, `Default`, `Json`, `Name`, `Draw` (property-test generators), `bind.Pack` (binary codec), `cli.Command`, `cli.Value`; toolchain packages `http.Route`, `http.MethodCases`, `verify.Statechart`, `abi.C`, `abi.Metal`, `abi.Hlsl`, `abi.Wgsl`, `abi.Swift`, `abi.Crossings` (Real). Use in the corpus: `Copy` 1,672, `Eq` 900, `Show` 463, `Clone` 265, `Hash` 103, `std.Json` 81, `Ord` 70, `abi.C` 41, `abi.Metal` 25, `verify.Statechart` 19 (Verified census).

### A whole deriver (Real)

```blood
// Real: toolchain release, pkg/http/http.blood
@deriver(http.derive_method_cases)
pub trait MethodCases {
    fn count() -> u64
    fn at(i: u64, fallback: Self) -> Self
}

@budget(max_steps = 100000)
pub fn derive_method_cases(s: std.meta.Schema) -> std.meta.DerivePlan {
    let b = std.meta.builder(s)
    let variants = s.variants()
    let target = s.target
    let i = std.meta.param(mut b, 0)
    let at = std.meta.param(mut b, 1)
    let n = variants.len()
    for step: u64 in 0..n {
        let k = n - 1 - step
        let name = variants[k].name
        at = quote { if $i == $k { $target.$name {} } else { $at } }
    }
    let count = quote { $n }
    std.meta.emit(b, [
        std.meta.ImplFn { name: "at", overflow: std.meta.OverflowMode.Default, body: at },
        std.meta.ImplFn { name: "count", overflow: std.meta.OverflowMode.Default, body: count },
    ])
}
```

The deriver is a plain function with a step budget. It reads the variant list, builds two bodies with `quote`, and returns them as the impl. `$target.$name {}` splices a definition handle and a string into a variant literal; `$n` splices a number.

### What a deriver reads: `std.meta.Schema` (Real)

| Field or helper | Gives |
| --- | --- |
| `target`, `trait_def`, `def_info(s, d)` | the definition being derived and the trait; each `DefInfo` has `name`, `path`, `doc`, `generic_path`, `type_args` and a `shape` |
| `DefShape` | `Struct { linear, fields }`, `Enum { linear, variants }`, `Trait { fns }`, `Fn { sig, doc }`, `Service { ops, mounts, attrs, doc }` |
| `Field` | `name`, `ty`, `born` ("the name it was declared with, which a rename edit keeps"), `attrs`, `refined`, `default`, `doc` |
| `FnSig`, `ParamSig`, `OpSig` | parameters with their convention (`Read`, `Inout`, `Move`), return type, `fails`, `needs`, `suspends`, the extern `symbol` |
| `Refined` | a refined field's base, rule source and a derived predicate `holds` |
| `types`, `ty_node(s, t)` | the type graph: scalars, `str`, named types with arguments, slices, arrays, tuples, closures with their `from` clauses, `simd`, views |
| `implemented`, `has_impl(s, ty)` | which field types already implement the trait, so a deriver can refuse a field with "`T` has no `Show` impl; derive it or write one" |
| `layout(s, def)` | `@repr`, `@align` and per-field alignment |

### What a deriver returns: `DerivePlan` (Real)

```blood
// Real: std/meta.blood (abridged)
pub enum std.meta.DerivePlan {
    Emit { types, pats, exprs, fns: std.Vec<std.meta.ImplFn> },     // one impl of the trait
    Refuse { field: str, reason: str },
    /// For a function `f` with `@derive(T)`: the function `T_for_f`. Its `needs` and `fails` are
    /// inferred from `body`; …
    Define { types, pats, exprs, params, return_type, overflow, body },
    /// A service derive's output: named definitions, each published under its own hash and
    /// binding (`Todos_client`, `Todos_serve`). …
    Items { types, pats, exprs, items: std.Vec<std.meta.Item> },   // Layer, Fn, or Type (an enum)
}
```

So a deriver can write an impl, a new function beside a derived function, or for a service a layer, functions and an enum. A deriver cannot forge references: "a deriver cannot forge hashes, and the sealed defs grow only after the deriver runs" (Real, `TyNode.Emitted` doc).

### Attributes

Built-in attributes in the corpus (Verified census): `@derive` 2,036, `@overflow` 1,930, `@inline` 1,887, `@budget` 1,133, `@export` 354, `@repr` 154, `@target` 117, `@prelude` 20, `@deriver` 20, `@indirect` 19, `@c_fn` 10, `@lang` 9, `@c_symbol` 7, `@interior_mut` 5 (std only), `@align` 4; plus `@intrinsic("name")`, `@cold`, `@todo` ("finish the implementation and remove `@todo` before shipping", Real). Derive attributes sit on fields and parameters and are typed by the trait's `attrs` struct:

```blood
// Real: anomalyco/thermite blood/tmcli/cli.blood
@derive(cli.Command)
struct tmcli.Args {
    @cli.Command(positional: true) command: Vec<str>
    @cli.Command(last_wins: true) stage: Option<str>
    json: bool
    // …
}
```

```blood
// Real: std/json.blood — what `@std.Json(..)` may set
pub struct std.json.Attrs {
    omit_empty: bool = false,
    rename: str = "",
    rename_all: str = "",
    default: bool = false,
    flatten: bool = false,
    raw: bool = false,
}
```

An attribute value is a bool, an integer, a string or a function (`AttrValue.Fn`, "which a plan can `Call`"), and a string is capped at 64 KiB: "An attribute names a setting, never a payload" (Real, `std.meta.MAX_ATTR_TEXT_BYTES`).

### Declaration modifiers instead of derives

`linear` remains a declaration modifier, and a linear type refuses every derive ("a `linear` type does not derive", Real). `Copy` moved from the `copy struct` modifier to `@derive(Copy)`, which the compiler checks structurally ("a `@derive(Copy)` struct or enum has a field that can never copy (`str`, `Vec`, a view, a closure or a `linear` handle)", Real). Field defaults stay in the declaration.

### Methods as store entries

A method is a top-level function `fn Type.name(…)` ([type-system](type-system.md#methods-declared-as-typename-real)). Derived code is stored the same way: each generated item is "published under its own hash and binding" (Real, `DerivePlan.Items` doc), the derived impls appear in a "derived table", and `blood show --expanded` prints them (Real, CLI help).

---

## 7. Comptime and the content-addressed store

Kit's reason for metaprogramming in Blood (2026-11-08, Claimed): "the content-addressable let's you easily track dependencies and always regenerate the minimum amount". The 0.0.4 compiler implements that for derivation:

| Evidence | What it shows | Label |
| --- | --- | --- |
| `b2.store.derived-row.v2`, "derived_row_key", "derived_evict_locked", "derived_get_value_of" | derive output is stored as rows keyed in the store | Verified strings |
| "derive expansion did not settle within 8 rounds"; "derive cycle: expanding this @derive needs the derivation it is expanding" | derives expand to a fixed point (a derived impl can enable another derive), bounded at 8 rounds | Real |
| "target or trait hash differs from seal" | a derived row is keyed by the target's and the trait's hashes | Real |
| `b2.conduct.deriver_bir.v6`; `@budget(max_steps = 500000)` on std derivers | derivers are compiled to the compiler's IR (BIR) and interpreted with a step budget | Verified + Real |
| `Field.born` "which a rename edit keeps" | derivers see stable names, so a rename need not change derived output (a JSON key) | Real |

**Inferred (medium):** re-running a deriver is cached on (deriver hash, target hash, trait hash), the comptime-keyed-by-the-store design these pages expected. Refinements reach derivers the same way: `std.meta.refine_guard` builds "the read-check-construct guard every reader deriver builds over a refined field", calling the loader-derived predicate `holds` so "a deriver never writes the rule again" (Real).

### Hash literals

The old site highlighter treated `#` plus 6–64 hex digits as a literal (Verified). No public Blood source uses one: the 33 matches in app code are colour strings like `"#ff5500"` (Verified). The compiler names its own functions `module.fn#<12 hex>` (10,185 such symbols, e.g. `blood.own.check_body_rules_in#00071f580194`, Verified), so a short definition hash is part of each name the toolchain prints. Whether source can refer to a definition by hash is **Unknown**.

---

## 8. Runtime reflection: no evidence

Still none. `std.meta` exists only for derivers: no std or app function outside derivers takes a `std.meta.Schema` (Verified census: `std.meta.` appears 0 times in the 869 app files), and a schema is built by the compiler for a `@derive` site. The compiler's strings "reflection: unknown Option variant" and "reflection: expected a live cell" sit among its evaluator messages, so they concern check-time evaluation (Inferred, medium). Binaries carry function names only, and the wasm module exports no type tables ([runtime](runtime.md#the-wasm-module-verified)). Generated serialization (`std.Json`, `bind.Pack`, `cli.Command`, `std.Show`) is how a program gets at its types' structure at run time.

---

## 9. Scorecard vs Sam's goals

| Goal | Blood 0.0.4 | One line |
| --- | --- | --- |
| Dependent types | **Minimal** (Real) | Refined unsigned integers and `requires`/`ensures`; no types computed from values, no value-indexed types |
| Mapped types | **None** (Verified absence) | `partial(User)` was a sketch; derivers can map fields into functions, not into new struct types |
| Runtime type reflection | **None** | Generated codecs instead |
| Runtime code/syntax reflection | **None** at run time; **check time only** (Real) | Derivers read declarations as `std.meta` data and build code with `quote` |
| Literal types | **None** | No `"GET" \| "POST"` types; enums instead |
| Derived structural types | **Weak** (Real) | Derivation writes impls, functions, layers and sibling enums; no anonymous records |

---

## What we take

- **Derivers as ordinary functions over a reflected schema.** `@deriver(f, attrs, uses)` puts the generator, its typed options and the definitions it may reference on the trait. It is the [§6.4](../../design.md#64-derivation) model, with a step budget instead of a totality proof.
- **Derive on functions, not only types.** `@derive(http.Route)` on a handler writes its wire adapter from the signature, including its `fails` row. The same shape gives us IAM policies or API schemas from an effectful function's signature ([§11.2](../../design.md#112-iam-from-effect-rows)).
- **Typed attributes.** A derive's field options are checked against a struct before the deriver runs, and may name functions. Our derivation options should be typed data too.
- **Refinements as data for derivers.** A refined field carries its rule and a derived predicate, so every parser checks it without restating it ([§6.1](../../design.md#61-refinements-and-dependent-types)).
- **Comptime keyed by the store.** Derived rows keyed by deriver, target and trait hashes, expanded to a fixed point with a round limit ([§9.3](../../design.md#93-caching-and-early-cutoff)). This is the design Kit described in November, now in the binary.
- **`show --expanded` for generated code.** Every generated definition has a printed form a person or an agent can read ([open question 13](../../design.md#open-question-13-implicit-or-explicit-stages)).

## What we leave

- **Untyped quotes.** `quote { … }` yields an untyped `Expr` handle and names bind unhygienically. We want quotes typed by what they build, as in Scala 3, so a generator can't produce ill-formed code ([open question 2](../../design.md#open-question-2-reflection)).
- **Derivation as the only metaprogramming.** Without type-level functions, `partial(User)`, typed routes from string literals and schema-checked SQL are out of reach. Our [§6.2](../../design.md#62-type-level-computation) keeps type computation.
- **A flat namespace for built-in attributes.** Derive attributes use trait paths (`@std.Json`), but built-ins (`@inline`, `@budget`) are flat words. If attributes drive syntax extension ([open question 15](../../design.md#open-question-15-native-constructs-or-libraries)) they all need paths.

## Questions for us

1. **Do computed types have names?** Blood avoided the question by not computing types: every type is a named declaration, and derivers add impls to it. If we compute types, is a computed type nominal (tied to the definition that computed it, like our `@id`) or structural ([open question 8](../../design.md#open-question-8-structural-vs-nominal-types))?
2. **Where do methods on computed types come from?** Blood's answer is a trait with a deriver per capability (`Json`, `Show`, `Route`). We should decide whether derivation runs automatically on every `data` type ([§6.4](../../design.md#64-derivation)) or per request, as in Blood.
3. **Comptime with effects.** Blood's `const` evaluation and derivers may use no services ("no `needs` and no allocation" for a `const`; "attribute function needs services" is an error). Should ours allow recorded, hashed reads (Ship's comptime reads in `closure_hash`, [§13.1](../../design.md#131-identity))?
4. **Refutable `let` in a failing function.** The sketch's `let Some(m) = DATE.match(s)` did not ship; Blood has `let P = e else { diverge }` instead (Real). Is the explicit `else` the sugar we want?
5. **One quotation syntax for comptime and runtime?** Blood's `quote` builds check-time code only. Our runtime closures are quotes too ([§8.1](../../design.md#81-three-stages)). Do both use one `'{ … }` / `${ … }` pair?

## Sources

- Std source from the 0.0.4 store: `std/meta.blood`, `meta_nodes.blood`, `meta_attrs.blood`, `meta_derive.blood`, `core.blood`, `num.blood`, `json.blood`, `draw.blood`, `cli/lib.blood`, `cli/parse.blood`, `bind/pack_derive.blood`
- Toolchain release packages: `pkg/http/route.blood`, `pkg/http/http.blood`, `pkg/http/routes_tests.blood`, `pkg/http/status_tests.blood`, `pkg/verify/README.md`, `pkg/verify/statechart.blood`, `pkg/abi/bridge_derive.blood`; `anomalyco/thermite` `blood/tmcli/cli.blood`, `blood/pkg/regex/`
- `blood` 0.0.4 binary: diagnostics on derive, quote, const, attributes; `b2.*` row names; hashed symbol names
- Kit Langton: https://x.com/kitlangton/status/2119521296698806406 (note and both images), https://x.com/kitlangton/status/2119675225323540730 (Unison AST), https://x.com/kitlangton/status/2119672151691391092 ("lots of very exciting comptime stuff")
- `bgrepSpec-DRaMFDG-.js` (highlighter rule table, hash literals)
- Full list: [overview](assessment.md#sources)
