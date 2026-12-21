# Vine: metaprogramming

How far Vine goes toward Sam's goal, *"the best of dependent types, mapped types, runtime type and code syntax reflection, literal types and derived structural types"*, and what interaction nets add to "code as data". Back to [overview](overview.md).

Short answer: Vine has no dependent types, no macros and no literal types, but it has something none of the other languages we've read has in this form. **Its type-directed generic programming runs entirely through trait resolution over structural types.** Tuples and objects (anonymous records) can be taken apart one field at a time by compiler-synthesized trait implementations (`Tuple`, `Object`, `Struct`, `Enum`), and impl search unifies output types, so a set of impls computes a new record type the way a Prolog program computes a term. `Show`, `Default`, JSON encoding and element-wise arithmetic in the standard library are all written this way, with no derive macro. None of it is in the docs: it lives in `root/derive.vi` and the compiler's `synthesizer.rs`.

**Version.** `VineLang/vine` at `cf0c325` (2026-08-24, the latest commit). Code quoted from `root/*.vi`, `tests/programs/*.vi`, `vine/src/**/*.rs` or the docs is real and labelled. Everything marked **(sketch)** was written against those signatures and not compiled (rule: no installs, no runs). Features found only in source (not in the docs) are marked *(source only)*.

---

## 1. Traits and generics

### Implementations are named values

A trait declares functions and constants; an `impl` has a name, and generic items take implementation parameters after a `;` (the docs' `Equal` example is on [type-system](type-system.md#traits-and-implementation-parameters)). The name is how ambiguity is resolved by hand.

### Passing an implementation explicitly

Impl arguments can be given at the call with `[; ...]`, and impl parameters can be named. This test builds the impl argument `pair[; zero, one]` as a value.

```vi
// tests/programs/named_impls.vi, verbatim
trait[] Value[T] {
  const value: T;
}

impl zero: Value[N32] { const value: N32 = 0; }
impl one: Value[N32] { const value: N32 = 1; }

impl pair[T; a: Value[T], b: Value[T]]: Value[(T, T)] {
  const value: (T, T) = (Value::value[; a], Value::value[; b]);
}

pub fn main(&io: &IO) {
  io.println("{Value::value[; pair[; zero, one]].show()}");
}
```

### Traits carry constants, not just functions

`const` members make traits a way to attach compile-time-known data to a type: `Struct::name`, `Enum::variant_names`, `Object::key` ([§3](#3-structural-reflection-through-builtin-traits)) are trait constants, so per-type metadata is resolved by the same search as methods.

### Inherent parameters: `trait[T]` vs `trait[]`

The bracket after `trait` lists the *inherent* parameters, the ones whose module is searched for candidates and which must be known before search starts (`finder.rs`: an unknown inherent parameter times the search out). `trait[] Object[O, K, I, R]` has none, so any parameter may be an output.

```vi
// root/debug/Show.vi, root/derive.vi, verbatim
pub trait[T] Show { fn .show(self: &T) -> Show; }
pub trait[] Composite[Composite, Key, Init, Rest] { ... }
```

---

## 2. How implementations are found

### The finder: exhaustive search with unification

For a query `Trait[T1..Tn]` the finder collects candidates from the trait's module, the modules of its inherent parameters' types, and everything visible from the call site. For each candidate it instantiates the impl's type parameters with fresh variables, unifies with the query, then recursively solves the impl's own impl parameters **left to right** (`find_subimpls`). Exactly one solution must remain, or it's `CannotFindImpl` / `AmbiguousImpl`. The search is capped at 2,000 steps.

```rust
// vine/src/components/finder.rs, verbatim (trimmed)
const STEPS_LIMIT: u32 = 2_000;

for candidate in self.find_impl_candidates(types, query, basic)? {
  let mut types = types.clone();
  let type_params = (0..self.sigs.type_params[generics].params.len())
    .map(|_| types.new_var(self.span)).collect::<Vec<_>>();
  let ty = types.import(&self.sigs.impls[candidate], Some(&type_params)).ty;
  if types.unify_impl_type(&ty, query).is_success() {
    for result in self.find_impl_params(types, generics, type_params)? {
      found.push(TypeCtx { types: result.types, inner: TirImpl::Def(candidate, result.inner) });
    }
  }
}
...
if results.len() > 1 { return Err(Diag::AmbiguousImpl { span, ty: show_ty() }); }
```

Three properties matter for metaprogramming:

| Property | Consequence |
| --- | --- |
| Unification of the query with the impl head | Type variables in the query are **outputs**: a solved search fills them in |
| Sub-goals solved in order, every solution kept | It's backtracking search, like Prolog without cut |
| No priority between overlapping impls | Two impls that both apply are an error, so "else" branches can't be written |

### Auto impls: the compiler answers some queries itself

Before user candidates, `find_auto_impls` asks the compiler about a fixed list of builtin traits: `Fn`, `Fork`, `Drop`, `Tuple`, `Object`, `Struct`, `Enum`, `IfConst`, `Opaque`, `Default`. These are the reflection primitives of [§3](#3-structural-reflection-through-builtin-traits).

```rust
// vine/src/components/finder.rs, verbatim (trimmed)
if Some(*trait_id) == self.chart.builtins.tuple {
  self.find_auto_impls_tuple(type_params, types, found);
} else if Some(*trait_id) == self.chart.builtins.object {
  self.find_auto_impls_object(type_params, types, found);
} else if Some(*trait_id) == self.chart.builtins.struct_ {
  self.find_auto_impls_struct(type_params, types, found);
} else if Some(*trait_id) == self.chart.builtins.enum_ {
  self.find_auto_impls_enum(type_params, types, found);
} ...
```

### Specialization by impl arguments

After type checking, the specializer instantiates every function and constant once per distinct set of impl arguments (monomorphization). Each specialization becomes its own Ivy nets, named after the impl it was specialized to and visible in Hedera names: `:root::data::List::fork::fork#3[:root::util::duplicate]` is stage 3 of `List.fork` specialized to `duplicate` (pipeline on [runtime](runtime.md#pipeline)). Trait dispatch never exists at run time.

---

## 3. Structural reflection through builtin traits

### The traits

`root/derive.vi` declares the builtin traits. Each deconstructs a value into a head and a rest and reconstructs it back.

```vi
// root/derive.vi, verbatim (trimmed)
#[builtin = "Tuple"]
pub trait[] Tuple[Tuple, Init, Rest] {
  fn deconstruct(tuple: Tuple) -> (Init, Rest);
  fn reconstruct(init: Init, rest: Rest) -> Tuple;
}

#[builtin = "Object"]
pub trait[] Object[Object, Key, Init, Rest] {
  const key: String;
  fn deconstruct(object: Object) -> (Init, Rest);
  fn reconstruct(init: Init, rest: Rest) -> Object;
}

#[builtin = "Struct"]
pub trait[Struct] Struct[Content] {
  const name: String;
  fn deconstruct(struct_: Struct) -> Content;
  fn reconstruct(content: Content) -> Struct;
}

#[builtin = "Enum"]
pub trait[Enum] Enum[Variants] {
  const name: String;
  const variant_names: List[String];
  fn deconstruct(enum_: Enum) -> Variants;
  fn reconstruct(variant: Variants) -> Enum;
}

#[builtin = "Variant"]
pub enum Variant[I, R] {
  Init(I),
  Rest(R),
}
```

| Trait | Splits | Into |
| --- | --- | --- |
| `Tuple[T, I, R]` | `(A, B, C)` | `I = A`, `R = (B, C)` |
| `Object[O, K, I, R]` | `{ a: A, b: B }` (keys sorted) | `K = key "a"`, `I = A`, `R = { b: B }`, `key = "a"` |
| `Struct[S, C]` | `struct Point((N32, N32))` | `C = (N32, N32)`, `name = "Point"` |
| `Enum[E, V]` | `enum Shape { Circle(F32), Rect(..) }` | `V = Variant[F32, Variant[.., !]]`, names as a list |

An enum becomes a right-nested binary sum ending in the empty type `!`, exactly a generic-programming "sum of products" view.

```rust
// vine/src/features/enum_.rs find_auto_impls_enum, verbatim (trimmed)
let variants = sig.variant_data.values().rfold(types.new(TypeKind::Never), |rest, init| {
  types.new(TypeKind::Enum(variant_enum, vec![*init, rest]))
});
```

### The compiler answers both directions

The `Object` auto impl works forwards (object known → head, key and rest) and **backwards** (key and rest known → build the object). That second direction is what lets a trait compute a new record type.

```rust
// vine/src/features/composite.rs find_auto_impls_object, verbatim (trimmed)
match types.kind(object_ty) {
  Some((inv, TypeKind::Object(entries))) => {
    let mut iter = entries.iter();
    if let Some((key_ident, &init)) = iter.next() {
      let rest = iter.map(|(k, &t)| (k.clone(), t.invert_if(inv))).collect();
      let rest = types.new(TypeKind::Object(rest));
      let key = types.new(TypeKind::Key(key_ident.clone()));
      if types.unify(key, key_ty).and(types.unify(init, init_ty)).and(types.unify(rest, rest_ty)).is_success() { ... }
    }
  }
  None => {
    if let Some((Inverted(false), TypeKind::Key(key))) = types.kind(key_ty)
      && let Some((inv, TypeKind::Object(rest_entries))) = types.kind(rest_ty)
      && rest_entries.first_key_value().is_none_or(|(k, _)| key < k)
    {
      // build { key: init, ..rest } and unify it with the object type
    }
  }
  _ => {}
}
```

### The method bodies are synthesized nets

The deconstruct/reconstruct functions and the name constants are not written in Vine. `synthesizer.rs` builds their Ivy nets directly: a tuple deconstruct is two `tuple` nodes rewired, a struct's is the identity net (a struct and its content share a representation), and `name` / `variant_names` are string nets built from the compiler's chart.

```rust
// vine/src/components/synthesizer.rs, verbatim (trimmed)
pub enum SyntheticItem {
  CompositeDeconstruct(usize), CompositeReconstruct(usize), Identity,
  EnumVariantNames(EnumId), EnumDeconstruct(EnumId), EnumReconstruct(EnumId),
  ConstAlias(ConcreteConstId), CallFn(FnId, usize, usize), Frame(String, Span),
  DebugState, N32(u32), String(String), ConstNil,
}

fn synthesize_enum_variant_names(&mut self, enum_id: EnumId) {
  let names = self.list(self.chart.enums[enum_id].variants.values().map(|x| &*x.name.0), Self::string);
  self.const_(names)
}
```

### Reflection respects abstraction

The `Struct` auto impl is only found where the struct's content is visible. Outside its module, a struct with private content can't be deconstructed generically.

```rust
// vine/src/features/struct_.rs find_auto_impls_struct, verbatim (trimmed)
let struct_ = &self.chart.structs[*struct_id];
if self.chart.visible(struct_.data_vis, self.source) {
  ... found.push(TypeCtx { types, inner: TirImpl::Synthetic(SyntheticImpl::Struct(*struct_id)) });
}
```

### Reflection is visible in the signature

A function can only take a value apart generically if it asks for `Struct[S, C]` (or `Object`, `Enum`) as an impl parameter. A function without the bound is parametric in its argument. That is the "tracked reflection" our design leans toward ([§8.3](../../design.md#83-reflection)), achieved with no effect system: the capability is a constraint.

---

## 4. Generic programs written over the traits

### `Show`: recursion over the object

`Show` for any object is a helper trait `ShowObject` with a base case for `{}` and a step case that peels off the first field. `Object_::key` gives the field name at run time.

```vi
// root/debug/Show.vi, verbatim (trimmed)
pub mod ShowObject {
  pub impl nil: ShowObject[{}] {
    fn show_object(&{}) -> List_[(Show, Show)] { [] }
  }

  pub impl object[O, K, I, R; Object_[O, K, I, R], Show[I], ShowObject[R]]: ShowObject[O] {
    fn show_object(&object: &O) -> List_[(Show, Show)] {
      let &(init, rest) = &object as &(I, R);
      [(Show::Literal(Object_::key), init.show())] ++ rest.show_object()
    }
  }
}

#[basic]
pub impl struct_[S, C; Struct[S, C], Show[C]]: Show[S] {
  fn show(&struct_: &S) -> Show {
    Show::Constructor(Struct::name[S, C], Show::show(&struct_ as &C))
  }
}
```

### JSON: field-type-directed encoding

`ToJson` has the same shape, plus a more specific impl for `Option` fields that omits `None`. Both `object` and `object_option` match an `Option` field, yet this compiles: the plain `object` impl needs `ToJson[Option[I]]`, and there is no such impl, so only one solution survives.

```vi
// root/codec/Json.vi, verbatim (trimmed)
pub impl object[O, K, I, R; Object_[O, K, I, R], ToJson[I], ToJsonObject[R]]: ToJsonObject[O] {
  fn to_json_object(object: O) -> List[(String, Json)] {
    let (init, rest) = object as (I, R);
    [(Object_::key[O], init.to_json())] ++ rest.to_json_object()
  }
}

pub impl object_option[O, K, I, R; Object_[O, K, Option[I], R], ToJson[I], ToJsonObject[R]]: ToJsonObject[O] {
  ...
}

#[basic]
pub impl enum_[E, V; Enum[E, V], ToJsonVariant[V]]: ToJson[E] {
  fn to_json(self: E) -> Json {
    self.as[V].to_json_variant(Enum::variant_names[E])
  }
}
```

### Element-wise arithmetic computes its output type

`(1, 2) + (3, 4)` is opt-in (`#root::ops::elementwise`). The impl's output `O` is **built** by the `Composite[O, K, OI, OR]` constraint from the head and rest result types: the impl search constructs the result record.

```vi
// root/ops/elementwise.vi, verbatim (trimmed)
pub mod composite_composite[
  A, AI, AR, B, BI, BR, K, O, OI, OR;
  Composite[A, K, AI, AR], Composite[B, K, BI, BR]
] {
  pub impl add[... ; Add[AI, BI, OI], Add[AR, BR, OR], Composite[O, K, OI, OR]]: Add[A, B, O] {
    fn add(a: A, b: B) -> O {
      let (ai, ar) = a as (AI, AR);
      let (bi, br) = b as (BI, BR);
      (ai + bi, ar + br) as O
    }
  }
}
```

Note the module-level generics (`pub mod composite_composite[...]`) shared by every impl inside, and the `...` that inherits them.

### `Default` for any record

```vi
// root/logical/Default.vi, verbatim
pub impl composite[C, K, I, R; Composite[C, K, I, R], Default[I], Default[R]]: Default[C] {
  const default: C = (_[I], _[R]) as C;
}
```

`_[I]` is a hole expression typed `I`; the distiller fills a hole of a type with a `Default` impl (`hole.rs`).

---

## 5. Mapped types as impl search

### `Partial`

A mapped type is a trait whose last parameter is the output type. `Partial[T, P]` recurses over the object like `ShowObject`, and the backwards `Object` impl builds `P`. **(sketch)**

```vi
// (sketch) Partial[{ id: String, qty: N32 }, P] solves P = { id: Option[String], qty: Option[N32] }
use #root::derive::Object;

pub trait[] Partial[T, P] {
  fn partial(value: T) -> P;
}

pub mod Partial {
  pub impl nil: Partial[{}, {}] {
    fn partial({}) -> {} { {} }
  }

  pub impl object[O, K, I, R, P, PR; Object[O, K, I, R], Partial[R, PR], Object[P, K, Option[I], PR]]: Partial[O, P] {
    fn partial(value: O) -> P {
      let (init, rest) = value as (I, R);
      (Some(init), Partial::partial(rest)) as P
    }
  }
}
```

The order of the impl parameters is the evaluation order: `Object[O, ..]` must solve `K`, `I`, `R` before `Partial[R, PR]` can run, and both before the backwards `Object[P, ..]` can build `P`. Unverified: whether search solves the backwards `Object[P, K, Option[I], PR]` after `Partial[R, PR]` as expected, and whether `(Some(init), Partial::partial(rest)) as P` finds the composite cast.

### `Pick` and `Omit` don't fit

Selecting fields by name needs "if the key matches, keep it, else skip it". Impl search has no negation and no priority, so a `keep` impl and a `skip` impl that both apply are `AmbiguousImpl`. Keys can be compared only by unification (equal or not unifiable), never ordered or tested for inequality in user code. A shape-driven `Pick[O, Shape, P]` that walks two sorted key lists in step needs exactly that inequality. No way to write it was found (unverified: there may be an encoding through `IfConst` or a type-level boolean that was missed).

### What the types look like

The output type is inferred, so a user writes `value.partial()` and gets the record type back without naming it. This is the one place Vine is ahead of Bend: the mapped type applies to the declared shape and is inferred at the call.

| TypeScript | Vine |
| --- | --- |
| `Partial<T>` over an anonymous record | A trait + two impls; output inferred **(sketch)** |
| `Partial<T>` over a nominal struct | Via `Struct[S, C]` to the content, only where the content is visible |
| `keyof T` | No type-level string literals in user code; keys exist only inside `Object` search |
| `Pick`, `Omit`, `Exclude` | Not expressible (no negative constraints) |
| Conditional types `T extends U ? X : Y` | Only `if const` over a non-generic `Bool` constant ([§6](#if-const-and-ifconst-type-level-branching-on-a-constant-source-only)) |
| Template literal types | None |

---

## 6. Compile-time mechanisms

### Deriving: `#[impl(Trait)]` picks the structural impl *(source only)*

`#[impl(Show, ToJson, FromJson)]` on a struct or enum charts an impl of each trait for that type with no body. Its body is found by searching **only impls marked `#[basic]`**, which are exactly the generic structural impls (`Show::struct_`, `Show::enum_`, `ToJson::struct_`, …). Deriving is "use the generic implementation for this nominal type", with no code generation.

```vi
// tests/programs/json.vi, verbatim (trimmed)
#[impl(Show, ToJson, FromJson)]
enum* Shape {
  Point(F32, F32),
  Circle({ radius: F32 }),
  Polygon({ side_length: F32, sides: N32 }),
}
```

```rust
// vine/src/features/impl_.rs resolve_impl_def, verbatim (trimmed)
ImplDefKind::Indirect(_, None) | ImplDefKind::Derive(..) => {
  ResolvedImplKind::Indirect(self.find_impl(span, &ty, true))   // basic = true
}
```

Why opt in: basic impls are excluded from ordinary search (`find_impl_candidates` keys candidates by `(trait, basic)`), so a nominal type does not silently get a structural `Show` or `ToJson`. A bodyless `pub impl : Show[A];` (as in `tests/programs/opaque.vi`) does the same by hand. `#[manual]` impls are excluded from automatic search the other way: they must be named.

### Flexibility derives `Fork` and `Drop`

`struct*`, `enum?`, `T+` are shorthand for derived `Fork`/`Drop` impls whose bodies fork or drop each field (docs, *Fork and Drop*; the marks themselves are on [type-system](type-system.md#fork-and-drop-linearity-as-flexibility)). The compiler charts them like `#[impl(..)]` (`chart_derive_impl` with `DeriveKind::Fork`/`Drop`).

```vi
// docs/features/traits/fork_drop.typ, verbatim
pub struct* Named[T](String, T);
// equivalent to: impl fork[T; Fork[T]]: Fork[Named[T]] { ... } and impl drop[...]
```

### `if const` and `IfConst`: type-level branching on a constant *(source only)*

`if const c { .. } else { .. }` branches on a **non-generic** `Bool` constant. As a type, `if const c { A } else { B }` is a real type kind (`TypeKind::IfConst`); a value of it is used through the `IfConst[I, T, F]` trait. The debug module uses it to change a struct's layout depending on debug mode.

```vi
// root/debug/debug.vi, verbatim (trimmed)
pub const enabled: Bool = debug_state() is Some(_);

pub struct* WithState[F](if const debug::enabled { (&DebugState, F) } else { F });

pub fn with_state[F](f: F) -> WithState[F] {
  WithState(if const debug::enabled { (debug_state().assume(), f) } else { f })
}
```

```rust
// vine/src/features/if_.rs resolve_ty_if_const, verbatim (trimmed)
let generics = self.chart.concrete_consts[const_id].generics;
if cond.generics.is_some() || !self.sigs.type_params[generics].params.is_empty() {
  return self.types.error(self.diags.error(Diag::IfConstGeneric { span }));
}
```

This is the only dependency of a type on a value in Vine, and the constant must be closed. It is a conditional type over build configuration, not a dependent type.

### `#[configurable]` constants *(source only)*

A `#[configurable] const` of type `Bool`, `N32` or `String` can be overridden from the command line with `vine build --config KEY VALUE`. The specializer substitutes the configured literal, so with `if const` a build flag can select types and code.

```vi
// tests/programs/configurable.vi, verbatim (trimmed)
#[configurable]
const a: Bool = false;

pub fn main(&io: &IO) {
  io.println("{{ a, b, c }.show()}");
}
```

### Inline Ivy: writing nets by hand

`$ivy { .. }` *(source only)* embeds an Ivy net as an expression; `${expr}` interpolates a Vine value as a wire, `^` is the expression's result port. It's `unsafe` (the resolver calls `self.unsafe_(span)`), and its type is a fresh variable, so the author asserts the type. The standard library builds `duplicate`, `erase`, `transmute` and the debug error node from it; `Fork`/`Drop` for any type bottom out here.

```vi
// root/util.vi, verbatim
pub unsafe fn duplicate[T](&value: &T) -> T {
  $ivy { ${value} = vi:dup(${~value} ^) }
}

pub unsafe const eraser[T]: T = $ivy { ^ = vi:eraser };

pub unsafe fn erase[T](value: T) {
  ~eraser = value;
}

pub unsafe fn transmute[C, T](value: C) -> T {
  $ivy { ^ = ${value} }
}
```

Callers write `safe erase(term)` to assert the unsafe call is fine (`safe`/`unsafe` are *source only*; a use is in the λ evaluator on [type-system](type-system.md#inverse-as-a-data-structure-a-λ-calculus-evaluator-real-example)). The parser hands the brace block to the Ivy parser and calls back into the Vine parser for each `${..}` (`parse_inline_ivy`). This is the only place user code manipulates the target representation, and it's a splice of a literal net, not a quotation of Vine code.

### Compile-time evaluation: the backend reduces nets

Vine has no `comptime`. Constants are global nets grafted on use. But the backend runs an Ivy **optimizer that reduces global nets at build time** with a rule set and an interaction limit (`--opt-all`, `optimize_limit`), applied to nets that occur more than once, before and after translation to the IVM interaction system. Normalizing a closed net at build time is partial evaluation of the program by its own semantics. Unverified: the optimizer's exact rules (the pipeline was read, not `engine.rs`'s rule set).

```rust
// vine/src/backend.rs, verbatim (trimmed)
let rules = Rules::new(rules);
optimize(table, &rules, nets, limit, |name| {
  config.optimize_all || occurrences.get(&name) == Some(&Occurrence::Multiple)
});
```

---

## 7. Reflection at run time

### Types: only what a trait bound carries

Types are erased; specialization leaves no type information in nets. What survives is whatever a requested trait constant produced: `Struct::name`, `Enum::name`, `Enum::variant_names`, `Object::key`, `Opaque::name` are string nets synthesized per type. A program reflects on a type only by asking for one of these bounds.

```vi
// root/debug/Show.vi, verbatim
#[basic]
pub impl opaque[O; Opaque[O]]: Show[O] {
  fn show(&_opaque: &O) -> Show {
    Show::Literal("<{Opaque::name[O]}>")
  }
}
```

### Code: source positions in debug mode, nothing else

Under `--debug`, every non-`#[frameless]` call pushes a `Frame { path, file, line, col }` synthesized at compile time (`SyntheticItem::Frame`), and `debug::backtrace()` returns the stack (example output on [tooling](tooling.md#debug-and-release-modes)). That's the extent of code reflection: positions, not syntax.

```vi
// root/debug/debug.vi, verbatim
pub struct Frame(pub { path: List[String], file: String, line: N32, col: N32 });
```

### The REPL does impl search on a running program

The REPL shows a value by running the finder for `Show[T]` at the REPL's type, specializing `repl_show` at that impl, compiling the new nets and grafting them into the **live** IVM, falling back to `<TypeName>` when no impl exists. Compiler, finder and runtime coexist, and new code enters a running net by name.

```rust
// vine/src/tools/repl/show.rs, verbatim (trimmed)
let impl_ty = ImplType::Trait(show, vec![ty]);
let Ok(impl_) = finder.try_find_impl(&mut self.types, &impl_ty, false) else { return (port, None); };
...
self.program.build(self.host, self.table, &nets);
let graft = self.program.graft(self.table.add_name(name)).unwrap();
```

---

## 8. Interaction nets as code-as-data

This section is analysis, not something Vine exposes.

### A program is already a data structure

Vine's output is Ivy: named global nets, each a list of nodes (an agent `Name` with a principal wire and auxiliary wires) plus links. Agent names are structured values (`path`, numeric `payload`, child names), so a specialized function's identity, including the impl it was specialized to, is part of the name.

```rust
// ivy/src/net.rs and ivy/src/name.rs, verbatim
pub struct FlatNet<N = FlatNode> { pub wires: Counter<Wire>, pub free: Vec<Wire>, pub nodes: Vec<N>, pub links: WireLinks }
pub struct FlatNode { pub name: Name, pub pri: Wire, pub aux: Vec<Wire> }
pub struct Name { pub path: PathId, pub payload: Nat, pub children: Vec<NameId> }
```

There is no separate AST to keep for reflection: the thing that runs is a graph you can serialize, hash and diff. That fits [§8.2](../../design.md#82-closure-serialization) directly.

### A closure is a reference plus wires

A function value is a `fn` node whose body is a **Graft** reference to a named global net plus the wires it captures. That is Unison's (and our) closure shape: `(code identity, captures)`. A content hash of each global net gives the code identity, and graft-on-demand is "the runtime fetches missing hashes". Unverified: this description comes from the runtime notes and the synthesizer's `fn_` nodes, not from reading the emitter.

### Reading syntax back is an interaction

Inspecting a live subgraph means walking from its port. In a net, observation is not free: a read is a rewrite, and the only way to read without consuming is to `dup` first, which copies lazily, one interaction at a time. So reflection of running code in a net runtime is **naturally linear and effectful**: it changes the graph, and it is ordered with other interactions. That's the same conclusion as our `Reflect` effect ([§8.3](../../design.md#83-reflection)), reached from the machine. Readback of a partially reduced closure is also ill-defined when dup nodes are mid-flight (the [oracle problem](runtime.md#optimal-sharing-and-the-dup-of-dup-oracle-problem)): you'd reflect the *code identity* (the graft name), not the reduced graph.

### Optimization and specialization are graph rewriting

The compiler synthesizes method bodies as nets ([§3](#the-method-bodies-are-synthesized-nets)), the backend normalizes nets at build time ([§6](#compile-time-evaluation-the-backend-reduces-nets)), and the REPL grafts new nets into a running one ([§7](#the-repl-does-impl-search-on-a-running-program)). In a net system, "generate code", "evaluate at compile time" and "load code at run time" are all the same operation on the same data. That's the strongest argument nets make for metaprogramming. It doesn't need the net to be the reference semantics; it needs the *compiled artifact* to be a canonical graph with names that are hashes ([open question 1](../../design.md#open-question-1-interaction-nets)).

---

## 9. Scorecard vs Sam's goals

| Goal | Vine | One line |
| --- | --- | --- |
| Dependent types | **None** | Types don't depend on values; `if const` over a closed `Bool` constant is the only exception |
| Mapped types | **Partial** | Record-to-record maps via impl search over `Object`/`Tuple` with inferred output **(sketch)**; no `Pick`/`Omit` (no negation) |
| Runtime type reflection | **Partial** | Per-type names, field keys and variant names as trait constants, only through a bound, only where content is visible |
| Runtime code/syntax reflection | **None** | Debug-mode source positions only; nets are data to the compiler, not to programs |
| Literal types | **None** | No literal types in user code; object keys are an internal `Key(Ident)` type kind |
| Derived structural types | **Strong** | Structural tuples and objects, sum-of-products views of structs and enums, types built by impl search, `#[impl(..)]` reuse |

---

## What we take

- **Structural views as the primitive of derivation.** `Struct[S, C]`, `Object[O, K, I, R]` and `Enum[E, Variant[..]]` give one generic-programming interface for every data type. Our [§6.4](../../design.md#64-derivation) derivations (codecs, optics, generators) can be written once over such views. Vine shows `Show`, `Default` and JSON fit in ~100 lines each.
- **Reflection as a bound in the signature.** A function sees a type's structure only if its signature asks. That keeps parametric code parametric without a separate effect, and it is a candidate implementation of the `Reflect` capability ([§8.3](../../design.md#83-reflection), [open question 2](../../design.md#open-question-2-reflection)) for the *type* half of reflection.
- **Reflection respects visibility.** `Struct` is found only where the content is visible. Our durable, versioned types ([§5.1](../../design.md#51-three-kinds-of-runtime-thing)) and abstract types need the same rule: reflection must not break an abstraction boundary.
- **Opt-in derivation by choosing a generic impl** (`#[impl(Show)]` → the `#[basic]` impl). Our "automatic for `data`" default plus Ship-style opt-out could be "every `data` type gets the basic impls, nominal types choose".
- **Names that encode specialization.** `List::fork::fork#3[:root::util::duplicate]` is a stable, structural name for a monomorphized instance; with hashes instead of paths, it's our code identity ([§13.1](../../design.md#131-identity)).
- **Compiled code as a canonical graph.** Evaluation at build time, synthesized code, and code loaded into a running program are all operations on one data structure ([§8](#8-interaction-nets-as-code-as-data)).

## What we leave

- **Type computation as Prolog.** Writing `Partial` as two impls whose parameter order is the evaluation order is clever and fragile: no negation, no priority, a 2,000-step budget, errors as "cannot find impl". We want [§6.2](../../design.md#62-type-level-computation): `fn Partial(r: Row) -> Row = r.map(..)`, a function you can read and prove things about.
- **Keys you can't name.** Vine has key types internally but no way to write `"qty"` as a type. Our literal types ([§5.5](../../design.md#55-records-rows-unions-literals)) must be first-class, and record keys should be the same literals.
- **Undocumented core features.** Deriving, `if const`, `#[configurable]`, `#[basic]`, `#[manual]` appear only in source and tests. A metaprogramming surface must be specified.
- **`$ivy` as the escape hatch.** An untyped splice of target code whose type the author asserts. Our one trust boundary is `extern` with a contract ([open question 19](../../design.md#open-question-19-trust-boundary)).
- **Configuration as global constants.** `#[configurable]` + `if const` is a build-flag mechanism. Ours belongs to the `comptime`/`deploy` stage split ([§8.1](../../design.md#81-three-stages)).

## Questions for us

1. **Are type views a library over reflected descriptions, or kernel primitives?** Vine's views are builtin traits with synthesized bodies. Our §6.4 says derivation is `comptime` code over reflected type descriptions. If both exist, is `Object[O, K, I, R]` just `reflect(O)` destructured, with the law `reify(reflect(T)) == T` covering `reconstruct ∘ deconstruct = id`?
2. **Does reflection-as-bound replace a `Reflect` effect for types?** A bound is resolved statically; an effect can be handled. Which do we need for the runtime half (describing a value whose type is only known at run time, e.g. a decoded event of a versioned type), and can one be sugar for the other ([open question 2](../../design.md#open-question-2-reflection))?
3. **Is `if const` the right shape for stage-dependent types?** Vine's `WithState` changes a struct's layout on a build flag. Our `deploy` stage produces values that later stages depend on (resource identities captured by closures). Do we need types that depend on deploy-time values, and are those dependent types or `if const`-style closed constants ([open question 13](../../design.md#open-question-13-implicit-or-explicit-stages))?
4. **Does the compiled artifact become a net even if the semantics isn't?** [§8](#8-interaction-nets-as-code-as-data) argues the metaprogramming benefit of nets comes from the *artifact* being a named, canonical graph. Is position B ([open question 1](../../design.md#open-question-1-interaction-nets), [assessment](assessment.md#position-b-nets-as-a-backend-for-pure-total-code)) worth it partly for build-time normalization and hot-loading, independent of parallel execution?
5. **Reflecting a running closure: identity or graph?** In a net, reading a closure mid-reduction is an interaction and can be ill-defined. Should `reflect(f)` always return the closure's *declared* syntax (via its hash) and never its current state? That would also keep extensionally different reduction states from being distinguishable ([§8.3](../../design.md#83-reflection)).
6. **Structural vs nominal.** Vine has structural tuples and objects and nominal structs and enums, bridged by `Struct[S, C]` where visible. That is one concrete answer to [open question 8](../../design.md#open-question-8-structural-vs-nominal-types). Do we adopt it: `structural type` records free to reflect, nominal types reflectable only inside their module or by opt-in?

## Sources

Vine docs (Typst sources at `main`, cross-checked against https://vine.dev/docs/), read in full: [traits/intro](https://vine.dev/docs/features/traits/intro), [traits/standard](https://vine.dev/docs/features/traits/standard), [traits/fork-drop](https://vine.dev/docs/features/traits/fork-drop), [modules](https://vine.dev/docs/features/modules), [types](https://vine.dev/docs/features/types/), [structs](https://vine.dev/docs/features/types/structs), [enums](https://vine.dev/docs/features/types/enums), [composite](https://vine.dev/docs/features/types/composite), [primitives](https://vine.dev/docs/features/types/primitives) (first half), [compiler/architecture](https://vine.dev/docs/compiler/architecture), [ivy-ivm/ivy](https://vine.dev/docs/ivy-ivm/ivy), [tooling/cli](https://vine.dev/docs/tooling/cli), [tooling/repl](https://vine.dev/docs/tooling/repl), [tooling/debug](https://vine.dev/docs/tooling/debug). Fetched and skimmed: standard types, methods, root, usual, variables, values-spaces-places, patterns, conditions, io, inverse, sfg, interaction-system, extrinsics (covered on the other pages). No docs page covers derive, `if const`, `#[configurable]`, `#[basic]`, `#[manual]` or `#[impl(..)]`.

Repository (https://github.com/VineLang/vine, `main` at `cf0c325`, via `gh api`):

- Standard library: `root/derive.vi` (all), `root/debug/Show.vi` (all), `root/debug/debug.vi` (all), `root/util.vi` (all), `root/logical/Default.vi` (all), `root/codec/Json.vi` (lines 300–560: `ToJson`, `FromJson` heads), `root/ops/elementwise.vi` (binary singleton and composite modules, unary composite)
- Tests: `tests/programs/{the_greatest_show,configurable,opaque,named_impls,specializations,json,quine}.vi`
- Compiler: `vine/src/components/finder.rs` (all), `finder/candidates.rs` (first 80 lines and the basic/manual filter), `components/synthesizer.rs` (all), `components/charter.rs` (attribute handling), `features/builtin.rs` (all), `features/composite.rs` (auto impls), `features/struct_.rs` (auto impl), `features/enum_.rs` (auto impl), `features/flex.rs` (all), `features/hole.rs` (Default auto impl), `features/if_.rs` (if const parse/resolve/auto impl), `features/impl_.rs` (derive charting and resolution, `become`), `features/const_.rs` (`resolve_config`), `features/inline_ivy.rs` (all), `structures/template.rs` (head), `structures/types.rs` (`TypeKind`, show), `structures/ast.rs` (`AttrKind`), `tools/repl/show.rs` (head), `specializer.rs` (const instantiation), `backend.rs` (targets, optimize pipeline)
- Ivy: `ivy/src/net.rs` (`FlatNet`, `FlatNode`), `ivy/src/name.rs` (head), `ivy/src/engine.rs` (head)
- CLI: `cli/src/vine_cli.rs` (`--config`, backend config)
- Repository tree: https://api.github.com/repos/VineLang/vine/git/trees/main?recursive=1
- Local: [design.md](../../design.md) (§5.1, §5.5, §6, §8, §13.1, open questions 1, 2, 8, 13, 19), [concepts.md](../../concepts.md), [Zig metaprogramming](../zig/metaprogramming.md) (for format)

Unverified: the `Partial` impls in [§5](#5-mapped-types-as-impl-search); the claim that `Pick` is inexpressible; the build-time optimizer's exact rules; the closure-as-graft description in [§8](#8-interaction-nets-as-code-as-data).
