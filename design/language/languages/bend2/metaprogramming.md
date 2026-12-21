# Bend 2: metaprogramming

How far does **"types are terms"** go toward Sam's goal, *"the best of dependent types, mapped types, runtime type and code syntax reflection, literal types and derived structural types"*? Back to [overview](overview.md). Kinds, quantities, affine closures and literal-like types are on [type-system](type-system.md).

Short answer: Bend 2 has the strongest type-level computation of any language we've read except Lean, with almost no machinery for it, and almost nothing else. There are no records with field names you can compute over, no reflection, no quoting, no deriving, and no macros "beyond compile-time templates" (README, *Limitations*). The interesting material is in three places: what ordinary `def`s returning `Type` can do, the template mechanism, and how the checker (`bend2/bend.ts`) represents terms.

**Version.** `bendlang/bend` at `6dda209` (2026-12-18); CHANGELOG through 2.0.41. Code quoted from `base.bend`, `bend.ts`, `comp.ts`, the guide, the BendTT paper or a demo is real and labelled with its file. Everything marked **(sketch)** was written against those signatures and not checked (rule: no installs, no runs).

---

## 1. Types are terms

### One term language for both levels

The kernel has no separate type syntax. `Type`, `Data` and `Kind(q)` are terms (`Typ` nodes); a function type is a term (`All`); a datatype applied to arguments is a term (`ADT`). A "type-level function" is a `def` whose return type is `Type` or `Data`.

```python
# base.bend, verbatim
def Pair(-A: Type, -B: Type) -> Type:
  Sigma<&1, &1, A, _ => B>

def Exists(-A: Type, -B: @-x: A -> Type) -> Type:
  Sigma<&1, &1, A, B>

def Or(-A: Type, -B: Type) -> Type:
  Either<&1, &1, A, B>
```

The guide says it directly: "Since types are terms, a def may return a `Type`, like `def IsEven(n: Nat) -> Type:`, which is all dependent types are."

### Computing a type by matching on a value

`Word(n)` computes the type of an n-bit word by recursion on a `Nat`. `U32` and `F32` are then ordinary records over `Word(32n)`.

```python
# base.bend, verbatim
type Word.Nil is Data:
  WNil{}

type Word.Con<-p: Nat> is Data:
  WCon{head: Bool, tail: Word(p)}

def Word(n: Nat) -> Data:
  match n:
    case 0n:
      Word.Nil
    case 1n+p:
      Word.Con<p>

type U32 is Data:
  U32{data: Word(32n)}
```

Note the field type `Word(p)`: a constructor's field types may call type-level defs over earlier parameters. That is the whole of Bend's "computed record type" story; there is no separate feature.

### A type indexed by a value: the "meaning" function

`proof_typed_eval` defines a tiny object language whose types are data (`Ty`) and maps each to a Bend type with `Val`. The evaluator's return type is computed from its argument.

```python
# demos/proof_typed_eval/main.bend, verbatim
type Ty is Data:
  TNum{}
  TBool{}

def Val(t: Ty) -> Type:
  match t:
    case TNum{}:
      Nat
    case TBool{}:
      Bool

def eval(-t: Ty, e: Expr<t>) -> Val(t):
  ...
```

This is the universe-of-codes pattern: data describes types, a function interprets the description. It is the only way to get "reflection-like" type computation in Bend, because there is no way to inspect a *declared* datatype. §2 builds mapped types on it.

### Kinds compute too

A kind is `Kind(q)` where `q` is a term of type `Quant`, and the meet `a <&> b` reduces lazily. So `Either<a, b, A, B>` (declared on [type-system](type-system.md#1-datatypes-and-kinds)) is `Data` exactly when both sides are. Copyability is computed by the type checker, not declared per instance.

### What makes this safe: `Type : Type` with a live/dead wall

Type-level code is *dead*: it may loop, use variables many times, and even inhabit `Empty`. Only live code must terminate and be affine. So a type-level def is checked like any def, but a type position never runs (BendTT §2.4, *Dead Code*). The consequence for metaprogramming is that **there is no restricted type-level language**: anything you can write, you can compute a type with, including non-terminating code. Conversion runs on a step budget (BendTT §3.6; see [type-system: BendTT](type-system.md#9-bendtt-type--type-consistent-by-affinity)).

```python
# BendTT paper §2.4, verbatim: a law (dead) uses f four times
law twice:
  for f: Nat -> Nat
  for x: Nat
  {f(f(x)) == f(f(x)) : Nat}

def twice(f, x):
  {==}
```

### Calls unfold only at the leaves of their case tree

A call `k a1 .. an` unfolds only when its arguments drive it to a leaf of `k`'s case tree (BendTT §3.4). So `Val(t)` with a variable `t` stays `Val(t)` in goals instead of becoming a half-evaluated match. For type-level programming this means stuck types print as the user wrote them, which matters for error messages about computed types.

---

## 2. Mapped types through codes

### Why you need codes

There is no way to ask "what are the fields of `Order`?" A declared `type` is a Book entry the program cannot see. To compute over a record's fields, the record's *shape* must itself be a value. This is the same universe-of-codes move as `Val` above, applied to records.

```python
# (sketch) a schema is data; El and Rec interpret it as a Bend type
type Ty is Data:
  TNat{}
  TStr{}
  TOpt{t: Ty}

type Field is Data:
  Field{name: String, ty: Ty}

def El(t: Ty) -> Type:
  match t:
    case TNat{}:
      Nat
    case TStr{}:
      String
    case TOpt{t}:
      Maybe<El(t)>

def Rec(fs: List<&2, Field>) -> Type:
  match fs:
    case Nil{}:
      Unit
    case Con{f, rest}:
      match f:
        case Field{n, t}:
          El(t) & Rec(rest)
```

A record of type `Rec(s)` is a right-nested pair. Field names exist only in the schema, so they don't appear in values or in the printed type.

### `Partial` is a list map

`Partial` is an ordinary function on schemas. `Rec(partial(s))` is the partial record type; the evaluator in the checker reduces it whenever `s` is a closed literal.

```python
# (sketch)
def opt(f: Field) -> Field:
  match f:
    case Field{n, t}:
      Field{n, TOpt{t}}

def partial(fs: List<&2, Field>) -> List<&2, Field>:
  List.map(~Field, ~Field, ~opt, fs)

def Order() -> List<&2, Field>:
  [Field{"id", TStr{}}, Field{"qty", TNat{}}]

def empty_order() -> Rec(partial(Order())):
  (None{}, (None{}, Unit{}))
```

`List.map` takes its function as a template (`~opt`), which is the idiomatic Bend shape for a higher-order helper.

### `Pick` needs a decision, and so a `Bool` match

`Pick` filters by name. Bend has no `if`, so the filter dispatches on the `Bool` that `String.eq` returns, through a helper that matches on it.

```python
# (sketch)
def pick.keep(+f: Field, rest: List<&2, Field>, hit: Bool) -> List<&2, Field>:
  match hit:
    case True{}:
      f <> rest
    case False{}:
      rest

def pick(+keys: List<&2, String>, fs: List<&2, Field>) -> List<&2, Field>:
  match fs:
    case Nil{}:
      Nil{}
    case Con{+f, rest}:
      pick.keep(f, pick(keys, rest), member(keys, name(f)))
```

(`member` and `name` are the obvious helpers.) Two Bend rules shape this code: a `match` only takes a parameter or a pattern variable, so the decision goes through `pick.keep`; and `fs` must shrink first in the recursive call.

### What a proof about it looks like

Because `partial` is a function, its properties are laws. This is where Bend is ahead of every mapped-type system: "Partial keeps every key" is a theorem, not a hope.

```python
# (sketch)
law partial_length:
  for fs: List<&2, Field>
  {List.length(&2, Field, partial(fs)) == List.length(&2, Field, fs) : Nat}
```

### What you can't get

| TypeScript | Bend 2 |
| --- | --- |
| `Partial<Order>` over a declared `Order` | Only over a schema value; the declared type is invisible |
| Field access by name, `o.qty` | Positional: `Pair.fst(Pair.snd(o))`, or a lookup function proved correct |
| `keyof Order` as a type | `OneOf(k, names(Order()))`, a computed literal union ([type-system](type-system.md#a-literal-union-as-a-computed-type)) |
| Inference of the mapped type at a use | Nothing is inferred; every def states `Rec(partial(Order()))` |

---

## 3. Compile-time mechanisms

### Templates: substitution of syntax

A `~` parameter receives its argument as a closed term and the call becomes an *instance*: the template's body at that argument, named `T~n`, minted and checked at the call. The guide: "A template receives its argument as syntax and inlines it at compile time." (Why templates exist at all: [affine closures](type-system.md#4-affinity-closures-templates-what-cannot-be-shared).)

```python
# base.bend, verbatim
def List.map(~A: Type, ~B: Type, ~f: A -> B, xs: List<A>) -> List<B>:
  match xs:
    case Nil{}:
      Nil{}
    case h <> t:
      f(h) <> List.map(~A, ~B, ~f, t)
```

The instance key is the argument's syntax tree serialized as JSON, spans dropped. Two `~` arguments share an instance only when they are the same tree.

```ts
// bend.ts def_inst, verbatim (trimmed)
const key = xs.map((a) => term_key(term_lower(a))).join("\n");
if (key.length > 32768) {
  throw Err(book, ctx, "a ~ argument that stops growing", tm, tm.s, lhs.def);
}
const is = book.tmps[tm.k] ??= new Map();
let o = is.get(key);
if (o === undefined) {
  if (z > 64) { throw Err(..., "a template that stops instantiating itself (64 levels at most)", ...); }
  o = tm.k + "~" + String(is.size);
  ...
}

// bend.ts, verbatim
export function term_key(tm: LTerm): string {
  return JSON.stringify(tm, (k, v) => k === "s" ? undefined : v);
}
```

### A template is a theorem, not a macro

Since 2.0.16 the template body is checked **once, at its definition, against opaque parameters**: each `~k` becomes a fresh bodiless def `T~k`, so instances can't fail where the definition succeeded. "Nothing re-reads the template's text, so the checker and the compiled binary cannot mean different things by one call" (CHANGELOG 2.0.16).

```ts
// bend.ts def_check, verbatim (trimmed): ~ binders become opaque constants
for (let j = 0; j < def.x; j++) {
  const h = tele_head(gen, T, ctx_nil(), k);
  const o = k + "~" + h.k;
  gen.tlds[o] = { $: "Def", n: 0, x: 0, T: h.A, v: null, b: true };
  t = App(t, Ref(o));
  v = term_apply(v, Ref(o));
  T = h.B(Ref(o));
}
```

This is the opposite of a C++/Zig template: no body is type-checked per instance, so templates can't inspect or branch on their argument's *shape*. They are monomorphization of closed arguments (functions, types, or whole records of functions), not code generation. The bugs the changelog records (#902, #905: a self-instantiating template inhabiting `Empty`; two `~` binders of one name) are the price of having them in a proof checker.

### Templates as static dictionaries

A `~` argument can be a constructor value, so a record of functions passed by template is a statically resolved typeclass dictionary.

```python
# base.bend, verbatim
type App<-S: Type> is Type:
  App{view: S -> Pair(S, Image), tick: List<Event> -> S -> IO(Maybe<S>)}

def App.loop(~S: Type, ~app: App<S>, fuel: Nat, window: Window, state: S) -> ...

# guide/GUIDE.md, verbatim
App.run(~U32, ~App{+s => (s, Pix{s}), tick}, "Hello", 256, 256, 0)
```

### Name-directed sugar

Two more compile-time rewrites resolve by *name*, not by type class.

```python
(a + b * c : U32)        # U32.add(a, U32.mul(b, c)): the head of T names the namespace
do Maybe<&2, U32>:       # M.bind / M.pure looked up by the name M
  x : U32 <- U32.read(a)
  return x
```

This is the full list of Bend's metaprogramming: templates, operator namespacing, `do` desugaring ([effects](effects.md#io-via-do-blocks)), and list/number/string literal sugar (`bend.ts`, *SUGARS* table). README: "No type classes, no traits, and no macros beyond compile-time templates."

### Normalization as compile-time evaluation

`bend file.bend` with a `main` that returns a value (not `IO`) normalizes `main` in the checker and prints it. Any closed term can be evaluated at check time, and any `{==}` proof forces evaluation of both sides. There's no separate comptime language because the checker is already an evaluator (`term_wnf`, `term_snf`).

```python
# GUIDE.md, verbatim: the proof forces add_zero(2n) to compute
def main() -> {Nat.add(2n, 0n) == 2n : Nat}:
  add_zero(2n)
```

---

## 4. Deriving

### None for users

There is no `deriving`, no `#[derive]`, no instance search. `Show`, equality and ordering are hand-written per type in Base (`U32.show`, `Nat.cmp`, `String.eq`), and generic containers take the element's function as a template.

```python
# base.bend, verbatim
def List.show(~a: Quant, ~A: Kind(a), ~f: A -> String, xs: List<a, A>) ->
```

### One derivation inside the compiler

The compiler derives a printer for `main`'s result type when `main` is not `IO`. `main_pure` in `comp.ts` walks the Book entry of the result type, generates **Bend source text** for a `show` per constructor and per field type, parses it back into the Book, and re-checks it. Functions, types, and erased or dependent fields are refused.

```ts
// comp.ts main_pure, verbatim (trimmed)
const words: Record<Name, string> = Object.setPrototypeOf({
  U32: "U32.show($)", F32: "F32.show.dot(F32.show($))",
  Nat: 'Nat.show($) ++ "n"', Char: `"'" ++ Char.quote(39, $) ++ "'"`,
  String: "String.quote($)" }, null);
...
return `    case ${Bend.name_show(file, c.k)}{${fs.slice(-c.n).map(v).join(", ")}}:\n      ` + seq([...]);
...
const refuse = () => die("main's type " + Bend.term_show(Bend.term_lower(main.T))
  + " cannot be printed (a function, a Type, an erased or dependent field)");
...
Bend.parse_book(b, "", [...src, "def main() -> IO(Unit):\n  " + ...].join("\n\n"), "", file.al);
Bend.book_valid(b, done);
```

This is exactly the derivation shape we want in [§6.4](../../design.md#64-derivation), done the crude way: reflect a datatype from the compiler's own tables, emit source, re-check it with the same kernel. It is not exposed to users.

---

## 5. Reflection

### Runtime: what survives

| Thing | C runtime | JS runtime |
| --- | --- | --- |
| Types | Erased (dead code is deleted) | Erased |
| Erased `-` fields and proofs | Gone | Gone |
| Constructor identity | A `CID` integer; `CID_T[]` holds arity and flags, no names | `{$: "Name", field: …}`, names kept |
| Functions | Segments of one flat worklist; a closure is a lifted `f$c` def plus captures | JS closures |
| `Data` values | Labels and pairs (BendTT: "the live part of a value of a Data type holds only labels, pairs and rfl") | Plain objects |

```ts
// comp.ts js_expr, verbatim: JS keeps constructor and field names incidentally
return `{$: "${js_tag(x.k)}"${exprs.map((z, j) => ", " + js_key(fs[j][1]) + z).join("")}}`;
```

There is no `typeOf`, no `describe`, no way to get a type's name or fields from a value. The JS lane's names are an artifact of the encoding (and the ES module boundary: "constructors as `{$: "Name", field: value}`"), not an API.

### Code and syntax at runtime: none

Bend has no quote, no splice, no `Syntax` type, and no access to a closure's body. Code-as-data is done by hand: you declare the object language as a datatype and write its evaluator, as `proof_typed_eval` does for an expression language and `pure_hvm5_mini` does for the whole Interaction Calculus.

```python
# demos/proof_typed_eval/main.bend, verbatim: an intrinsically typed AST
type Expr<-t: Ty> is Data:
  Num{n: Nat, eq: {TNum{} == t : Ty}}
  Bit{b: Bool, eq: {TBool{} == t : Ty}}
  Add{a: Expr<TNum{}>, b: Expr<TNum{}>, eq: {TNum{} == t : Ty}}
  IsZero{a: Expr<TNum{}>, eq: {TBool{} == t : Ty}}
  If{c: Expr<TBool{}>, a: Expr<t>, b: Expr<t>}
```

The equality fields (the "Ford trick") pin each constructor's index without unification. Because those fields are `Data`, the AST is copyable and serializable, and the optimizer `opt` is proved to preserve `eval` (`LAWS.bend`: `opt_sound`, `opt_complete`). This is the *deep embedding* road to code-as-data: well-typed syntax by construction, transformations proved semantics-preserving. It's the strongest form of "code syntax reflection" Bend supports, and it is strong, but it only covers languages you define.

```python
# demos/proof_typed_eval/LAWS.bend, verbatim
law opt_sound:
  for  t: TE.Ty
  for  e: TE.Expr<t>
  {TE.eval(t, TE.opt(t, e)) == TE.eval(t, e) : TE.Val(t)}
```

### Closures can't be inspected even in principle

Live functions are affine and never `Data` ("a function type is always Type, so a function cannot be copyable", BendTT §2.3). Reading a closure's syntax would copy it (one copy to run, one to read). So syntax reflection of live closures is ruled out by the same affinity that keeps `Type : Type` consistent; it's not just unimplemented.

---

## 6. How the checker represents code

This matters for us because our closure identity is a hash of the syntax tree ([§8.2](../../design.md#82-closure-serialization)) and reflection hands out that tree ([§8.3](../../design.md#83-reflection)).

### One term type, two binder encodings

`bend.ts` defines terms once, parameterized by how binders are represented. `LTerm` is first-order: binders are numbered (`i`), bodies are terms. `HTerm` is higher-order abstract syntax: a binder's body is a **JavaScript function** from the bound term to the body.

```ts
// bend.ts, verbatim (trimmed)
export type TermOf<B> = (
  | { $: "Var"; k: Name; i: number; v?: SubsOf<B>; c?: Cell }                      // x
  | { $: "Ref"; k: Name; b?: Bool }                                                // x
  | { $: "Let"; k: Name[]; i: number[]; q: Quant[]; v: TermOf<B>[]; f: LetsOf<B> } // x y = v w; f
  | { $: "Typ"; g: TermOf<B> }                                                     // Kind(g)
  | { $: "All"; q: Quant; k: Name; i: number; A: TermOf<B>; B: BodyOf<B> }         // @x:A -> B
  | { $: "Lam"; k: Name; i: number; f: BodyOf<B>; q?: Quant }                      // x => f
  | { $: "App"; f: TermOf<B>; x: TermOf<B> }                                       // f(x)
  | { $: "ADT"; k: Name; x: TermOf<B>[]; r: Name[] }                               // A<x0,x1,...>
  | { $: "Ctr"; k: Name; x: TermOf<B>[] }                                          // A{x0,x1,...}
  | { $: "Mat"; k: Name; h: TermOf<B>; m: TermOf<B> }                              // \{A: h; m}
  | { $: "Eql"; a: TermOf<B>; b: TermOf<B>; T: TermOf<B> }                         // {a == b : T}
  | { $: "Rfl" }                                                                   // {==}
  | { $: "Rwt"; e: TermOf<B>; p: TermOf<B>; f: TermOf<B> }                         // %e@E : P; f
  | ...
) & { s?: Span };

export type LTerm = TermOf<[LTerm]>;
export type HBody = (x: HTerm) => HTerm;
export type HTerm = TermOf<HBody>;
```

`term_higher` turns an `LTerm` into an `HTerm` by closing over an environment; `term_lower` goes back by applying each body to a fresh `Var` at the next depth. Substitution and β-reduction on `HTerm`s are JavaScript function calls.

```ts
// bend.ts term_lower, verbatim (Lam case)
case "Lam": {
  const x: HTerm = Var(tm.k, d);
  return Lam(tm.k, d, term_lower(tm.f(x), d + 1), tm.s, tm.q);
}
```

### What each form is good for

| Need | Form | Why |
| --- | --- | --- |
| Evaluate, substitute, check | `HTerm` | Free β; no index shifting |
| Hash, key, compare, print, serialize | `LTerm` | A plain tree; `term_key` is `JSON.stringify` minus spans |
| Template instance identity | `LTerm` via `term_key` | Same tree ⇒ same instance |
| Kernel handoff | BendTT text (`safe.ts`) | A separate, Lean-checked parser reads it ([verification](verification.md#the---verdict-kernel)) |

The point for us: a reflectable representation must be the first-order one. HOAS bodies are opaque host closures; you can't walk under a binder without lowering. Bend lowers on demand and caches keys on the lowered form, which is the design we'd need if `Reflect` hands out syntax while the evaluator works on a higher-order form.

### Sharing cells: conversion is a graph walk

`Var` nodes with `i < 0` are *share cells*: a value used twice is one cell, and conversion links equal cells so a second comparison is free (CHANGELOG 2.0.34: two depth-32 Merkle roots checked in 0.07 s, down from 2^32 steps). So the checker's terms are a DAG, not a tree, while the keyed form is a tree. A content hash of a reflected term must be defined on the tree (or on a canonical DAG), or sharing changes the hash.

### The Book: definitions as data in the compiler

`Book` is a record of top-level definitions plus the template instance table. `main_pure` (§4) extends a Book with generated source, and `--publish` hashes a file and its imports ([runtime: modules](runtime.md#modules-and-packages)). The Book is the nearest thing Bend has to a codebase store, but it is compiler-internal.

```ts
// bend.ts, verbatim
export type Book = { tlds: Record<Name, TLD>; ctrs: Record<Name, Ctr>; order: Name[]; hols: number;
                     tmps: Record<Name, Map<string, Name>>; };
```

---

## Scorecard vs Sam's goals

| Goal | Bend 2 | One line |
| --- | --- | --- |
| Dependent types | **Strong** | Types are terms; defs return `Type`; indexed families; `Type : Type` made safe by the live/dead wall |
| Mapped types | **Partial** | Any function over a *schema value* gives a type (and laws about it); declared types can't be mapped |
| Runtime type reflection | **None** | Types and erased fields are deleted; C keeps integer tags only |
| Runtime code/syntax reflection | **None** | No quote or syntax type; live closures are affine, so reading one would copy it |
| Literal types | **Partial** | Singletons as `{x == v : T}` pairs and computed `Or` unions; the core's label enums aren't exposed ([type-system](type-system.md#6-literal-unions-and-enumerations)) |
| Derived structural types | **Partial** | Computed field types (`Word(p)`), indexed families, internal residuals (`T - C{}`); no records, rows or field names |

## What we take

- **Type-level computation is ordinary code, with no second language.** Bend confirms [§6.2](../../design.md#62-type-level-computation): `Partial` as a list map works, and its properties are laws. Our extra requirement is that it runs over *declared* records, which Bend can't do.
- **Templates checked once, at the definition, against opaque parameters.** If we have compile-time specialization, the specialized code must mean what the generic definition was proved to mean. Instances keyed by the argument's syntax tree are the same identity rule as our closure hashes.
- **Deep embedding with proved transformations** (`proof_typed_eval`) as the model for our DSLs ([§11.5](../../design.md#115-dataframes-and-other-dsls)): intrinsically typed ASTs as `data`, so they hash and serialize, with `opt_sound`-style laws for every rewrite.
- **Two term forms, one tree.** A first-order form for hashing, keying and reflection, a higher-order form for evaluation, with conversion between them. And the warning from share cells: define hashes on the tree, not on the checker's DAG.
- **Derivation as "reflect, emit, re-check".** `main_pure` is a crude but honest version of [§6.4](../../design.md#64-derivation): generated code goes through the same checker, so a derived instance can't be wrong in a way the kernel doesn't see.

## What we leave

- **Codes instead of reflection.** Writing every record twice (as a type and as a schema) is what reflection exists to remove. We want `fn Partial(r: Row) -> Row` over the declared row.
- **No inference of computed types.** Every use of `Rec(partial(Order()))` is spelled out. Our [§6.3](../../design.md#63-inference) needs computed types inferred at call sites.
- **Name-based overloading** (`T.add` by the head of `T`, `M.bind` by name) instead of a resolution mechanism with stated rules.
- **`Type : Type` as the reason type-level code can do anything.** We keep universes (see [type-system: what we leave](type-system.md#what-we-leave)) and require type-level functions to be total, so `comptime` evaluation always terminates ([§8.1](../../design.md#81-three-stages)).

## Questions for us

1. **Do templates and `comptime` merge?** Bend's `~` is "a closed argument, substituted, checked once generically". Our `comptime` runs code ([§8.1](../../design.md#81-three-stages)). Do we need both: specialization that preserves meaning (Bend), and generation that inspects shape (Zig, derivation)?
2. **Which representation does `Reflect` return?** The first-order tree (hashable, what the content hash covers) or a higher-order form (evaluable)? Bend says first-order, with lowering on demand ([§8.3](../../design.md#83-reflection), [open question 2](../../design.md#open-question-2-reflection)).
3. **Does affinity rule out reflecting `cap`?** In Bend, reading a closure's syntax would copy it, so it's forbidden. For our linear `cap` kind the same argument says `Reflect` must not apply to caps, and closures that capture caps can't be shipped anyway ([§5.1](../../design.md#51-three-kinds-of-runtime-thing)). Is reflection of `code` restricted to closures whose captures are `data`?
4. **Is our derivation library allowed to emit source text, or only terms?** Bend's `main_pure` emits text and re-parses. Emitting terms is safer but couples derivations to the term representation. Which interface do we promise to library authors ([open question 15](../../design.md#open-question-15-native-constructs-or-libraries))?

(The sixth metaprogramming question, on a net backend for the kernel normalizer, is on [runtime](runtime.md#questions-for-us).)

## Sources

Read in full unless noted (`bendlang/bend` at `6dda209`, 2026-12-18, via `gh api`):

- README.md (all, including *Limitations*): https://github.com/bendlang/bend/blob/main/README.md
- guide/GUIDE.md (all): https://github.com/bendlang/bend/blob/main/guide/GUIDE.md
- guide/EFFECTS.md (fetched; read for foreign-import mechanics only)
- WONTFIX.txt (all): https://github.com/bendlang/bend/blob/main/WONTFIX.txt
- CHANGELOG.md (searched for template, residual, verdict and elaboration entries; read 2.0.10–2.0.18 and 2.0.34–2.0.41 template/sharing entries in full)
- AGENTS.md (file roles)
- bend2/bend.ts (4,021 lines): header comment (syntax, sugars, theory) in full; term types and constructors; `term_higher`, `term_lower`, `term_key`, `book_adt`; `parse_term_base`, `parse_def`, `parse_book`; `term_compare` header and ADT case; `term_check` Mat/Rfl/Rwt cases; `def_check`, `def_inst`, `book_valid`
- bend2/comp.ts (6,451 lines): `main_pure` (the derived printer) in full; `js_expr` Ctr case; `js_tag`; `CID_T` emission; outline otherwise
- bend2/base.bend (3,665 lines): type section, `Word`, `Pair`/`Exists`/`Or`, IO, handles, `List.*` and `Array.*` templates, `Maybe.*`, `Nat.is_eq`, `String.eq`/`String.cmp` laws
- bend2/docs/BendTT/main.typ (paper source): §1–§3 (Tour, Paradoxes, Calculus incl. Terms, Datatypes, Kinds, Matches, Equality, Typing) and §6 (*What Affinity Costs*) in full; section list otherwise. PDF: https://github.com/bendlang/bend/blob/main/paper/BendTT.pdf
- demos/proof_typed_eval/{main,LAWS,PROOF}.bend (all)
- demos/pure_hvm5_mini/main.bend (header comment and type list)
- Repository tree: https://api.github.com/repos/bendlang/bend/git/trees/HEAD?recursive=1
- Local: [design.md](../../design.md) (§4, §5.1, §5.5, §6, §8, open questions 1, 2, 6, 15), [concepts.md](../../concepts.md), [Zig metaprogramming](../zig/metaprogramming.md) (for format)

Not read: `bend2/safe.ts` beyond its role (the `--verdict` translator), `bend2/bendtt.lean`, BendRT paper (covered on [runtime](runtime.md)), the other demos.

Unverified: every block marked **(sketch)** (the schema/`Rec`/`partial`/`pick` code, `partial_length` here; `IsGet`, `OneOf`, `Method` on [type-system](type-system.md#6-literal-unions-and-enumerations)). In particular, whether `Maybe<El(t)>` checks as written (it is `Maybe<&1, El(t)>`, and `El` returns `Type`), whether the nested `match f:` inside `Rec`'s `Con` arm is accepted, and whether the checker reduces `Rec(partial(Order()))` to the nested pair type on its step budget.
