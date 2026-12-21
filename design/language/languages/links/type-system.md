# Links: type system

Links is call-by-value ML with Hindley–Milner inference, extended in four directions: **row polymorphism** (one mechanism for records, polymorphic variants, effects and session choices, with presence and absence of labels), **subkinding** (type variables restricted to base types for database queries, to unlimited or linear types for sessions, to session types for channels), **linear types and session types**, and **first-class polymorphism** by FreezeML. It has no type classes or overloading, no dependent or refinement types, no literal types, no arrays, and a basic module system. Records and variants are structural and need no declaration. Back to [overview](overview.md).

Version read: Links `master` at `7100e28` (2025-06-20; 0.9.8 is the last release). Snippets are **(real)** when copied or lightly abridged from a cited source (REPL output included), **(sketch)** when written for this page and not compiled.

---

## 1. Values and data

| Type | Notes |
| --- | --- |
| `Int` | OCaml `int` on the server (63-bit); a JavaScript number on the client ([tiers §5](tiers.md#5-which-values-may-cross)) |
| `Float` | Separate operators `+.`, `*.`, `/.`; no overloading |
| `Bool`, `Char`, `String` | `String` is now its own base type with `^^` for concatenation; the old manual's "alias for `[Char]`" is out of date |
| `[A]` | Immutable linked list; the only collection. "Links does not support arrays" (Chevalier 2025, §4) |
| Records `(l: A, …)`, tuples | Tuples are records with labels `1`, `2`, … |
| Variants `[\| L: A, … \|]` | Polymorphic, structural |
| `Xml`, `DomNode`, `Page`, `Formlet(a)` | Immutable XML forests; mutable DOM references; pages; forms |
| `TableHandle(r, w, n)`, `Database` | Typed tables ([tiers §8](tiers.md#8-the-database-tier-translation-guaranteed-by-an-effect)) |
| `Process({hear: a})`, `AP(s)`, session types | Concurrency ([effects](effects.md)) |
| `DateTime` | Since 0.9.x; temporal tables |

Variables are single-assignment; `var x = e;` shadows. **(real, quick-help, "Typing")**

```links
links> (  price = 1.95, drinkName = "Latte" );
(price=1.95,drinkName="Latte") : (drinkName:String,price:Float)

links> [2, 4, 6, 8, "Who do we appreciate?"];
<stdin>:1: Type error: Cannot unify abstract type 'List' with type 'Int'
In expression: [2, 4, 6, 8, "Who do we appreciate?"].
```

## 2. Numbers and text

There is no numeric tower and no overloading. "As Links does not yet have any support for overloading, the floating point versions are distinguished using the '.' suffix" (`doc/lang-ref/expressions.rst`). **(real, same)**

```
   +     : (Int, Int) -> Int
   /     : (Int, Int) -> Int
   +.    : (Float, Float) -> Float
   /.    : (Float, Float) -> Float
```

An open pull request (#1207, Feb 2025) proposes "subkind `Numeric` for ad hoc arithmetic operations"; it was not merged as of 2026-12-20. Regular expressions are a lexical form (`s =~ /…/`), anchored on both ends, not first-class values, and translate to SQL `LIKE` inside queries.

## 3. Records: structural, extensible, undeclared

A record type lists its fields; a **row variable** (`|r`) stands for "any further fields". Field names need no declaration and may have different types in different records. **(real, `tests/records.tests`)**

```links
Passing two different closed rows to an open-row function arg
fun foo(x) { x.a } (foo((a="a", b=2)), foo((a=1, c=3)))
stdout : ("a", 1) : (String, Int)

Row types preserved across functions
(fun (x) { var (r=r|s) = x; (r=3|s) })((r=3,s=4)).s
stdout : 4 : Int

With syntax (different type)
((x = 3) with x = "four")
stdout : (x = "four") : (x:String)
```

Extension `(l = v | r)` requires `l` to be absent from `r`; update `(r with l = v)` requires it present and may change its type. Punning: `(=hello, world = 5)`. Projection sections: `(.x)`. Labels must be literal; there is no computed label (`("drink" + "name" = …)` is "NOT OK", quick-help).

Absence is a typing fact. **(real, `tests/records.tests`)**

```links
Missing absent label (1)
fun (r : (|a)) {(l=42|r)}
stderr : @.
exit : 1

Possibly absent label in a closed row
fun (x : (a{%b}|%c)) {x : ()}
stdout : fun : (()) -> ()
```

The first is rejected because `a` might already contain `l`; annotating `r : (l-|a)` (`l` absent) is the fix the next test checks.

## 4. Rows: records, variants and effects share one mechanism

A **row** is a finite map from labels to **presence** (`Pre(A)`, written `l:A`; `Abs`, written `l-`; or a presence variable `l{p}`), plus an optional row variable. Rows are Rémy-style: unification with "lacks" constraints carried in the kind, no subtyping. The TLDI 2012 paper's types show the kinds explicitly: "Each row kind is annotated with a set of labels which cannot appear in an instantiation of the row variable." **(real, Lindley & Cheney 2012, §1.4)**

```
∀ρ^BaseRow∅.∀σ^BaseRow∅.∀ε^Row{wild}.∀ε1^Row∅.∀ε2^Row∅.
  Table(ρ) →ε1 (⟨ρ⟩ →(wild°:⟨⟩;ε) Bool) →ε2 (⟨ρ⟩ →(wild°:⟨⟩;ε) ⟨σ⟩) →(wild°:⟨⟩;ε) List ⟨σ⟩
```

| Thing | Row syntax | Example |
| --- | --- | --- |
| Record | `(l: A, … \| r)` | `(x:Int\|r)` |
| Polymorphic variant | `[\| L: A, … \| r \|]` | `[\|Red:Int \| a\|]` |
| Effect row | `{Op: A => B, wild, hear: M \| e}` | `{Choose:Bool\|e}` |
| Session choice | `[+\| … \|+]`, `[&\| … \|&]` | `[&\|Add:?Int.?Int.!Int.End\|&]` |
| Table rows | three rows in `TableHandle(r, w, n)` | readable, writable, needed |

Type aliases may take row arguments (curly braces). **(real, quick-help, "Type aliases")**

```links
links> typename R(r::Row) = (x:Int|r);
R = a.(x:Int|a)
links> (x=1, y=true) : R({x:Int, y:Bool});
(x=1,y=true) : R ({ x:Int,y:Bool })
```

### What rows give a mapped-types goal, and what they do not

Rows express "a record with at least these fields" and "these fields are absent", and extension/removal by one literal label. They do not express a type-level function over all labels (TypeScript's `{ [K in keyof T]: F<T[K]> }`); there is no `keyof`, no iteration over a row, no type-level computation ([metaprogramming](metaprogramming.md#2-type-level-computation)). The one place Links maps over a row is built in: a table's write and needed rows are derived from its read row by `readonly`/`default` constraints (§9).

## 5. Polymorphic variants and extensible cases

A variant constructor needs no declaration and gets an open type. **(real, quick-help)**

```links
links> Red(7);
Red(7) : [|Red:Int | a|]
```

A `switch` without a catch-all closes the row; with a catch-all it stays open. The pattern `-A as x` matches "any variant except `A`", binding `x` at a type where `A` is absent, which encodes Blume et al.'s first-class cases. **(real, `examples/extensible-case.links`)**

```links
# sig add_A : (([|A- |a|]) -> String) -> ([|A:()|a|]) -> String
fun add_A(f) (e) {
  switch (e) {
    case A -> "A"
    case -A as x -> f(x)
  }
}

fun nocases(e:[||]) { switch (e) { } }

var f = add_A(add_B(add_C(nocases)));
(f(A), f(B), f(C))
```

Recursive types are equi-recursive and written with `mu`. **(real, quick-help)**

```links
fun firstChildId(tree) {
  switch (tree:mu a.[|Node:(a, b, a) | Leaf|]) {
    case Node(Node(_, id, _), _, _) -> Some(id)
    case _ -> None
  }
}
```

Since 0.9, mutually recursive types and functions go in a `mutual { … }` block.

## 6. Unions and literals

There are no untagged unions and no literal types. A string constant has type `String`; a "union of literals" is a variant with nullary tags (`[|Red | Orange | Yellow|]`). Pattern matching on constants exists at the term level (`case "Ezra" -> …`) but does not refine types.

## 7. Polymorphism: ML, explicit, first-class

Inference is HM with let-generalisation and a value restriction. Type annotations may be partial: `%a` (or `%`) is a **flexible** variable that inference fills in; `_` is an anonymous rigid one. **(real, quick-help, "Type variables")**

```links
links> (1, (2, ((3, fun (x) {x}), "a")), true) : (Int, %, Bool);
(1, (2, ((3, fun), "a")), true) : (Int, (Int, ((Int, (a) -> a), String)), Bool)
```

0.9 added **FreezeML** (Emrich, Lindley, Stolarek, Cheney, Coates, PLDI 2020): first-class polymorphism without guessing. `~x` freezes a variable (do not instantiate it), `$(e)` generalises, `@` instantiates explicitly. **(real, `tests/freezeml.tests`)**

```links
Polymorphic Instantiation (2)
choose(id)
stdout : fun : ((a) -b-> a) -c-> (a) -b-> a

Polymorphic Instantiation (2•)
choose(~id)
stdout : fun : (forall a,b::Row.(a) -b-> a) -c-> forall a,b::Row.(a) -b-> a
```

There are no type classes, traits or implicits. Equality and ordering are built-in polymorphic functions, checked at run time. **(real, `core/lib.ml`)**

```ocaml
"==", (p2 (fun v1 v2 -> Value.box_bool (equal v1 v2)), datatype "(a,a) -> Bool", PURE);
...
| l, r -> runtime_error (Printf.sprintf
     "Comparing %s with %s which either does not make sense or isn't implemented." ...)
```

So `f == g` on two functions type-checks and fails when run.

## 8. Kinds and subkinding

Kinds classify types: `Type`, `Row`, `Presence` (and `Eff`, an alias for effect rows). Each is refined by a **linearity** (`Unl` or `Lin`/`Any`) and a **restriction** (`Any`, `Base`, `Session`, `Mono`). A variable of subkind `Base` may only be instantiated with base types, which is how a query's result is forced to be flat. **(real, quick-help, "Kinds and subkinding")**

```links
links> fun (e) {query {e}};
fun : ([(|a::Base)]) -> [(|a::Base)]
```

Lindley & Morris (2017 §1.3) give the session/linearity lattice: "A primary kind K is parameterized by a linearity Y and a restriction Z. The linearity can be either unlimited (•) or linear (◦). The restriction can be session typed (π) or unconstrained (⋆)", with `• ≤ ◦` and `π ≤ ⋆`, and "Our notion of linearity corresponds to usage, not alias freedom. Thus, any unlimited type can be used linearly, but not vice versa." The printer shows them. **(real, `tests/sessions.tests`)**

```links
Linear identity
fun (x) {x}
stdout : fun : (a::Any) -> a::Any

Non-linear dup
fun (x) {(x, x)}
stdout : fun : (a) -> (a, a)

Receive value
fun (c) {receive(c).1}
stdout : fun : (?(a::Any)._::(Unl,Session)) ~> a::Any
```

Read `a::Any` as "may be linear", plain `a` as "unlimited", `::Session` as "a session type". `fun (x) {(x, x)}` duplicates `x`, so `a` must be unlimited.

## 9. Ownership and linearity in the types

**Linear** means "used exactly once". Linear functions are written `linfun` and typed with `-@` / `~@`; a closure that captures a linear value must be linear. **(real, `tests/sessions.tests`)**

```links
Linear function annotation
sig h : ((a::Any) -e-@ a::Any, a::Any) -e-> a::Any fun h(f, x) {f(x)}
stdout : () : ()

Non-linear use of linear function
sig h : ((a::Any) -e-@ a::Any, a::Any) -e-> a::Any fun h(f, x) {f(f(x))}
stderr : @..*
exit : 1
```

Inference prefers unlimited types and is incomplete for linearity. "In Links, we prefer unlimited function types τ →• τ′ to linear function types τ →◦ τ′ when inferring the types of functions. The programmer is always free to override this choice by explicitly providing types. This approach preserves the simplicity of the language and of type reconstruction, but at the cost of some completeness" (Lindley & Morris 2017 §1.5.2). Linearity is only about channels and closures over them; it is not used for memory ([memory §6](memory.md#6-linearity-affinity-uniqueness-in-the-types)). Effect rows have a linearity too, for control-flow linearity ([effects §8](effects.md#8-linear-values-meet-multi-shot-continuations)).

## 10. Session types

**(real, `examples/sessions/two-factor.links`, abridged)**

```links
typename Checker(s::Session) = [+|Accept:s, Reject:!Error.EndBang|+];
typename TwoFactor = ?User.Checker(!Int.?Int.Checker(!Data.EndBang));

sig serve : (TwoFactor, Data) ~> EndBang
fun serve(s, data) {
  var (user, s) = receive(s);
  if (validUser(user)) {
    var s = select Accept s;
    var nonce = generateNonce();
    var s = send(nonce, s);
    var (h, s) = receive(s);
    if (validHash(h, nonce)) { var s = select Accept s; send(data, s) }
    else { reportError("Invalid hash", s) }
  } else { reportError("Invalid username or password", s) }
}
```

Session types are parameterised by kind `Session`, so a type alias can abstract over "the rest of the protocol" (`Checker(s::Session)`). Duality is `~S`. `End` (closed with `close`/`wait`) and `EndBang` (one side waits for the other) are both linear. Recursive protocols use `mu` or recursive aliases. Formal properties from Lindley & Morris: the core (no recursion, no access points) is "deadlock-free, deterministic, and terminating"; recursion keeps deadlock freedom; access points lose it.

## 11. Dependent and refinement types

None. Types never mention values; there are no refinements, no indexed types, no proofs. The closest features are subkinds (`Base`, `Session`) and the presence/absence of labels. See [verification](verification.md).

## 12. Modules

Modules are namespaces. **(real, `doc/lang-ref/modules.rst`)**

```links
module Foo {
  typename FooInt = Int;
  sig bar : FooInt
  var bar = 5;
  fun baz() { print(intToString(bar)) }
}
fun main() { Foo.baz(); open Foo; baz() }
```

`import Foo` loads `foo.links`; `open import Foo` also opens it. "The current Links module system is rather basic. We are currently extending the module system to allow a more ML-like module system, including abstract types, functors, and module signatures" (same page). Branches `abstract-types` and `proper-modules` exist on GitHub; neither is merged. There are no abstract types in the language as read, so every type alias is transparent.

## 13. Soundness and known holes

| Hole | Status |
| --- | --- |
| Multi-shot handlers duplicate linear channels (#544): deadlock, and a segmentation fault from a string/int confusion (POPL 2024 §1) | Fixed only under `--track-control-flow-linearity`, off by default ([effects §8](effects.md#8-linear-values-meet-multi-shot-continuations)) |
| `==`/`<` typed `(a, a) -> Bool` for every `a` | Run-time error on functions and other incomparable values |
| Locations not in types | Client/server misuse found at run time ([tiers §2](tiers.md#2-location-annotations)) |
| Values crossing tiers are decoded without type checks (`UnsafeJsonSerialiser`, OCaml `Marshal`) | A forged payload is an ill-typed value inside a well-typed program ([tiers §4.2](tiers.md#42-security-implications)) |
| `Int` differs between tiers | JS number vs OCaml int |
| Old hole: `String` as `[Char]` let non-SQL string code into queries (quick-help) | Fixed by making `String` a base type |
| Access points | Deadlock possible by design (Lindley & Morris 2017) |
| Partial functions (`hd`, `tl`), `error` | Run-time failure; no totality checking |

The formal calculi have proofs (CoreLinks in TLDI 2012; FST; EGV; `F°eff` in POPL 2024; FreezeML); the implementation is an OCaml type checker with no mechanised link to them ([verification](verification.md)).

## 14. Compared with TypeScript

| | Links | TypeScript ([type-system](../typescript-effect/type-system.md)) |
| --- | --- | --- |
| Records | Structural, rows with absence, extension and update change the type | Structural, width subtyping, `Omit`/spread |
| Sums | Polymorphic variants, open or closed, `-A as x` | Untagged unions, discriminated by literal fields |
| Literal types | None | Pervasive |
| Mapped / conditional types | None | Central |
| Inference | HM, principal (modulo linearity), first-class polymorphism via FreezeML | Local, bidirectional |
| Overloading | None | Overloads, structural typing |
| Linearity, sessions | Yes | No |
| Soundness | Intended sound; known holes above | Unsound by design in places |

## 15. Options this suggests

| Option | Evidence from Links | Cost |
| --- | --- | --- |
| One row mechanism for records, variants, effects, protocols | Consistent inference across all four | No type-level iteration over rows: not a mapped-types solution |
| Absence (`l-`) in rows | Static "field not present" and "case already handled" | Presence variables appear in inferred types |
| Subkinds as lightweight constraints (`Base`, `Session`, `Lin`) | Flat-query results, session-only variables, linearity, with HM inference | Each new constraint is a new kind; no user-defined ones |
| Linearity by subkinding (Mazurak et al.) instead of a separate linear language | Reuses all polymorphic code; channels are first-class | Inference must default (to unlimited), losing completeness |
| FreezeML for first-class polymorphism | Small surface (`~`, `$`, `@`), complete inference | Users must know when to freeze |
| No overloading | Simple inference | `+.`; run-time equality failures on functions |

## Sources

- Source (`master` at `7100e28`): `core/lib.ml` (equality, primitive types), `core/value.mli` (base values), `core/irtojs.ml` (client integer operators), `prelude.links`, `tests/records.tests`, `tests/sessions.tests`, `tests/freezeml.tests`, `tests/patterns.tests`, `tests/parser.tests`, `tests/strings.tests`, `examples/extensible-case.links`, `examples/sessions/two-factor.links`.
- Documentation: `doc/old/quick-help.pod` (read in full: literals, records, variants, typing, kinds, type variables, effects), `doc/lang-ref/expressions.rst` (read in full), `doc/lang-ref/modules.rst`, `CHANGES.md` (0.6–0.9.8 read in full).
- Lindley & Cheney, "Row-based effect types for database integration", TLDI 2012: https://homepages.inf.ed.ac.uk/slindley/papers/corelinks.pdf (§1 read in full).
- Lindley & Morris, "Lightweight Functional Session Types", 2017: https://homepages.inf.ed.ac.uk/slindley/papers/fst.pdf (§1.1–§1.3, §1.5).
- Emrich, Lindley, Stolarek, Cheney, Coates, "FreezeML", PLDI 2020 (not read; syntax from CHANGES.md 0.9 and tests).
- Tang, Hillerström, Lindley, Morris, "Soundly Handling Linearity", POPL 2024: https://arxiv.org/abs/2307.09383 (§1).
- Chevalier, "A WebAssembly backend for Links", internship report 2025: https://links-lang.org/papers/interns/chevalier.pdf (the remark on arrays).
- GitHub pull request #1207 "Added subkind `Numeric`" (open): https://github.com/links-lang/links/pull/1207.
