# Ship: type system

Records, variants and tags, collections, mutability, modules, behaviors, modes, invariants. Back to [overview](overview.md). Inference (including modes) is shown in [overview.md](assessment.md#inference-includes-modes); error rows in [effects.md](effects.md#error-rows).

## Records

### `with`, `Project`, `sparse`

```ship
type SeatSummary = Project(Account, .handle, .seats);
```

```ship
#expect.type(report.seats, Int),
```

`Project` picks fields by name. Field names are written `.handle`: field labels are first-class tokens, not strings. Whether `Project` is user-definable or built in is not stated. Updates use `{ t with done = true }`.

### Sparse patches

```ship
/// A sparse patch derived from Account where every field is independently optional
type AccountPatch = sparse { ..Account };
```

`sparse` makes every field `Option`, so `bio: Option(String)` becomes `Option(Option(String))`: keep, clear, replace.

```ship
let keep = AccountPatch(),
let clear =
  AccountPatch { bio = Std.Option.None },
let change =
  AccountPatch {
    bio = Std.Option.Some("Writer")
  },
#expect clear.bio ==
    Std.Option.Some(Std.Option.None),
```

Unlike TypeScript's `Partial<T>`, the derived type keeps the base type's field `ensure`s. A constant patch is checked against the base type's `ensure` at compile time:

```lisp
  ;> field `.age` fails `User` `ensure` at compile time: (:neg_age -1)
  (fn bad_ensure () (UserPatch .age -1)))
```

### Nominal `embed`

```ship
type Player = {
  embed pos: Position;
  embed health: Health;
  name: String
};
```

```ship
#expect hero.x == 3,
#expect manhattan(hero) == 7,
let p: Position = hero,
```

Inner fields promote (`hero.x`), and a `Player` passes where a `Position` is expected, by projection, not subtyping. Clashing inner names (`.port` in both `ServerConfig` and `DbConfig`) are not promoted and must be qualified (`cfg.server.port`).

### Field functions: computed fields

```ship
module struct Rgb {
  fn field green(pixel: t): Int =
    match pixel {
      | t(bits) ->
        Std.Bits.to_int(
          Std.Bits.and(
            Std.Bits.shift_right(bits, by = 8),
            0xff
          )
        )
    };

  type t = new Std.Bits;
}
```

`pixel.green` reads like a stored field; it must be pure and infallible and cannot shadow a stored field. Its address is `ship:apps/book#BookApp/Chapters/Records/Rgb/green`.

## Variants, tags, narrowing

### Nominal variants and pattern matching

```ship
fn describe_shape(shape: Shape): String =
  match shape {
    | Shape.Point -> "point"
    | Shape.Circle { radius = 0 } -> "point"
    | Shape.Circle { .. } -> "circle"
    | Shape.Rect { width = w, height = h } when w ==
        h -> "square"
    | Shape.Rect { .. } -> "rectangle"
  };
```

Exhaustiveness is strict about guards: "the arms of `match` cover nothing when their guards are false: end with an arm without one". Refutable patterns in `let`, `for` and parameters are errors. A rejected batch shows a slice pattern:

```lisp
(mount Std)

(add
  (fn middle (numbers)
    (match numbers
      ([.. x ..] x)
      (_ 0))))
```

### Polymorphic tags: open and closed rows

Nominal variants and open polymorphic tags coexist. `:tag` values are structural variants whose rows are inferred, like OCaml's polymorphic variants. `[> :rogue]` is "at least", `[< :color]` "at most", and `'r` a row variable. Error rows are the same thing: `errors [:frozen | :insufficient_funds]`.

```lisp
;> the branches of `if` differ: `:rogue` is [> :rogue ] and `x` is [ 'r | :old ]
(fn rogue_tag_on_rigid_join (types (open 'r)) ((c Bool) (x (tags 'r :old)))
  (returns (tags 'r :old))
  (if c :rogue x))
```

```lisp
  ;> the branches of `if` differ: `:timeout` is [> :timeout ] and `x` is 'r
  (fn unlacked_rigid_branch_join (types (open 'r)) ((c Bool) (x 'r))
    (returns 'r)
    (if c :timeout x))

  ;> the branches of `if` differ: `:a("str")` is [> :a(String) ] and `x` is [ :a(Int) | :b ]
  (fn payload_mismatch_branch_join ((c Bool) (x (tags (:a Int) :b)))
    (returns (tags (:a Int) :b))
    (if c (:a "str") x))
```

### Flow-sensitive narrowing

`matches(x, (:ok _))` narrows `x` to `[ :ok(Int) ]`. Mutation invalidates it:

```lisp
  ;> `only_ok` takes [ :ok(Int) ] for `x`, but `y` is [ :err(String) | :ok(Int) ]
  (fn mutable_local_invalidated ((x Outcome) (other Outcome)) (returns Int)
    (do
      (let (mut y) x)
      (if (matches y (:ok _)) (do (set y other) (only_ok y)) 0))))
```

### No string or number literal types

Literal patterns are not types: matching `0` and `1` never makes a match on `Int` exhaustive.

```lisp
  ;> literals never cover what `n` may be: end the `match` with an arm for the rest, `_` if nothing reads it
  (fn missing_literal ((c SmallChoice)) (returns String)
    (match c
      ((SmallChoice n)
        (match n
          (0 "zero")
          (1 "one")))))
```

Where TypeScript uses `"GET" | "POST"`, Ship uses tags (`:get | :post`) or a variant. Finite literal domains live as tags; numeric ranges live in `ensure`. The CSS macro uses a closed tag row as a DSL grammar ([metaprogramming.md](metaprogramming.md#scoped-css)).

## Tuples

The tuples chapter was read; these notes record nothing tuple-specific beyond their use as return types, e.g. `pair_ids(): (Int, Int)` in [effects.md](effects.md#services-and-provide).

## Collections

```ship
fn default_ports(): Std.Map(String, Int) =
  Std.Map %{
    "https" => 443,
    "http" => 80,
    "postgres" => 5432
  };
```

Maps are ordered and keys need a canonical `Std.Order`; duplicate literal keys are compile errors, including keys that compare equal under a custom order. Also: `Std.Set`, `Std.Bits`, SIMD (`Std.Simd.I16x8`), packed buffers, and `Std.AppendArray`, whose indices carry their owner in the type:

```ship
let first: names.Index =
  Std.AppendArray.push(names, "oak"),
```

## Mutability

```ship
type Tally = { label: String; count: mut Int };

fn bump(t: Tally, delta: Int): Int = {
  t.count := t.count + delta;
  t.count
};
```

The test calls `bump(t, 3)` then `bump(t, 4)` and expects `t.count == 7`: mutation is visible through every alias. Top-level values are constants. Builders (`Array.Buf`) are mutable objects.

## Modules and functors

### Structural interfaces and functors

```ship
module interface Price {
  op each(): Int;
}

module Cart(P: Price) {
  fn total(count) = count * P.each();
}

module Shop = Cart(Standard);
```

Interfaces are structural ("any module with a matching `each` satisfies `Price`"), arguments may be inline (`Cart({ fn each() = 3; })`), and applications nest.

### Type equalities flow through functor stacks

Constraints are transparent by default, so a decorator stack keeps type identities without OCaml's `with type` equations: `MemStore.Id == Audited(MemStore).Id == Cached(Audited(MemStore)).Id`.

```ship
module Audited(S: Store) {
  type Id = S.Id;
  type Item = S.Item;
  fn get(id: Id): Std.Option(Item) = S.get(id);

  fn put(id: Id, item: Item): Unit =
    S.put(id, item);
}

module LiveStore = Cached(AuditedMem);
```

`include` deduplicates members by CAD origin, so diamonds merge (`Store.Filter` + `Store.Write`, both including `Store.Crud`) and genuine clashes need `override`. Library functors that generate whole APIs are in [metaprogramming.md](metaprogramming.md#library-functors-generate-whole-apis).

### `private type`, `seal type`, contract-inferred signatures

```ship
module Step {
  contract {
    private type Size = new Int;
    fn at_least_one(n: Int): Size;
  }
  fn at_least_one(n: Int): Size =
    Size(if n > 0 { n } else { 1 });
}
```

`private` lets callers read and match but not construct; `seal` hides the layout. Implementations may omit everything the contract states (types, defaults, effects, errors, modes, generic binders); the compiler fills them in and checks overrides by subsumption:

```ship
  fn connect(host, timeout) =
    if timeout <= 0 {
      error :bad_timeout(host)
    } else {
      t(host, timeout)
    };
```

## Behaviors

A behavior (typeclass) is a module interface over a type parameter; `canonical` registers the one instance resolution picks.

```ship
module behavior interface Summarize('a) {
  op summary(value: 'a): String;
}

module behavior canonical Summarize(Ticket) {}

fn badge('a: Summarize)(item: 'a): String =
  f"[${Summarize.summary(item)}]";
```

The canonical body is empty in both views, yet `Summarize.summary(ticket) == "#7 Fix typo"`. Where that implementation comes from is not shown (**unverified**: a hidden default, a deriver, or elision in the code reference). What is derived, and how derivers work, is in [metaprogramming.md](metaprogramming.md#behaviors-and-derivation).

## Modes

Three axes on every value, with no runtime tags:

| Axis | Lattice | Controls |
| --- | --- | --- |
| Locality | `@ shared <: @ global <: @ local` | Lifetime, stack vs heap, crossing domains |
| Linearity | `@ many <: @ once` | How often a closure may run |
| Uniqueness | `@ unique <: @ aliased` | Sole reference, enabling destructive reuse |

The book says outright that the design comes from OxCaml, with `@ shared` moved to the locality axis and meaning immutable only. Crossing domains with `@ shared` is in [effects.md](effects.md#crossing-domains-with--shared).

### Locality: borrow without allocating

```ship
fn length_squared(p: Point @ local): Int =
  p.x * p.x + p.y * p.y;

fn right(p: Point @ local): Point @ global =
  Point { x = p.x + 1, y = p.y };
```

```lisp
;> returns `user`, which may be local, but its result is global
(fn leak ((user (at (local) User))) (returns (at (global) User)) user)
```

### Borrowed callback views

```ship
fn verb_of(
  request: Std.Bytes.Buf,
  len: Int
): Std.Bytes =
  Std.Bytes.Buf.with_slice(
    request,
    to = len,
    f = fn(view) { Std.Clone.clone(view) }
  );
```

The lambda parameter inherits `@ local`; returning `view` is "borrowed @ local for the call, but the result must outlive the call".

### Mode polymorphism

```ship
fn map('a, 'b, mode 'm, mode 'n)(
  option: t('a) @ 'n,
  ~f: fn('a @ 'n) -> 'b @ 'm
): t('b) @ 'm effects [] errors [] =
```

### Uniqueness: in-place pipelines with no annotations

```ship
fn transform_scores(
  scores: Std.Array(Int) @ unique
): Std.Array(Int) effects [] errors [] =
  Std.Array.reverse(
    Std.Array.map(
      Std.Array.filter(
        scores,
        f = fn(x) { x >= 10 }
      ),
      f = fn(x) { x * 2 }
    )
  );
```

On a unique receiver this compiles to in-place loops (`#expect.allocates(..., heap: 0)`); on an aliased one the same call copies. Fresh allocations start unique; unannotated parameters default to aliased; passing a unique binding to a `@ local` parameter borrows it without losing uniqueness.

```ship
// error: cannot satisfy `@ unique`: `b` is `@ aliased` (aliased by multiple uses of `b`)
```

### Linearity interlocks with uniqueness

```ship
fn run_once(work: (fn() -> String) @ once): String =
  work();
```

A closure that consumes a unique capture must be `@ once`: "captured by a `@ many` closure (which may run more than once); mark the closure `@ once`". Syntax passed to expanders is linear too ([metaprogramming.md](metaprogramming.md#type-directed-expanders-on-behaviors)).

## `ensure` invariants

```ship
type PortRange #{
  ensure = fn(r: PortRange) {
    if r.low > r.high {
      error :inverted(r.low, r.high)
    }
  };
} = {
  low: Int #{ ensure = check_port; };
  high: Int #{ ensure = check_port; }
};

/// Constant construction is proven at compile time, so its error row is empty
fn standard_web_ports(): PortRange errors [] =
  PortRange { low = 80, high = 443 };
```

`ensure` runs on construction, `with` updates and `Std.Wire.Decode`. For constant inputs the compiler evaluates it and the error row disappears; otherwise it is a runtime check with a typed error. `ensures` postconditions also exist and "cannot provide or handle effects", but the book never shows one being proved. Compiler-internal proofs that delete checks are Facts ([runtime.md](runtime.md#facts-proofs-used-to-delete-checks)).

## Value-dependent types: instance types

The one dependent feature: a type can belong to a value. Each graph has its own `Node` type:

```ship
module struct Graph {
  type Label = new String;
  fn add_node(self: t): self.Node = {
    let node = self.Node(self.size);
    self.size := self.size + 1;
    node
  };
  type self.Node = new Int;
  type t = { size: mut Int };
}
```

`Graph.is_last(b, first)` fails with "expected b.Node, got a.Node". Identity follows immutable aliases; a `with` copy gets a fresh path. Arenas use it to keep expression and statement ids apart (`type self.Expr = self.exprs.Index`), and `Std.C.Tree` gives each parsed file its own node-id types:

```ship
let tree = unit.tree,
let f: tree.Decl =
  Std.C.Tree.decl_at(
    tree,
    Std.C.Tree.top(tree),
    0
  ),
```

Passing one file's `tree.Decl` to another file's tree is a type error. There is no computation *in* these types: they are path-indexed (`self.Node`, `a.ID`, `self.nodes.Index`), not term-indexed.

## Scorecard

| Feature | Ship | Notes |
| --- | --- | --- |
| Records | Strong | `with`, `Project`, `sparse`, `embed`, field functions |
| Variants and tags | Strong | Nominal variants + inferred open/closed tag rows, flow-sensitive narrowing |
| Literal types | Partial | Tags only; no string or number literal types |
| Mutability | Tracked, not pure | `mut` fields shared through aliases |
| Modules | Strong | Structural interfaces, transparent functors, origin-deduplicated `include` |
| Modes | Strong | Three OxCaml-style axes, inferred, polymorphic |
| Invariants | Runtime | `ensure` checked at run time, compile time only for constants |
| Dependent types | Partial | Path-indexed instance types only |

Scored against Sam's goals in [metaprogramming.md](metaprogramming.md#scorecard).

## What we take

| Idea | Where it goes |
| --- | --- |
| Mode axes, defaults that need no annotations, mode polymorphism | [§12](../../design.md#12-memory-model) optional annotations over RC/FBIP |
| `sparse { ..T }` with three states and kept invariants | Our `Partial` should be `Option(Option(t))` for optional fields and keep refinements ([§6.2](../../design.md#62-type-level-computation)) |

## What we leave

| Ship choice | Why not for us |
| --- | --- |
| Shared mutable record fields, mutable builders as values | Breaks canonical forms and the verifier's notion of state ([§1.1](../../design.md#11-javascripts-value-model)) |
| `ensure` as runtime validation, proofs only for constants | We want refinements proved, with runtime checks only at decode ([§6.1](../../design.md#61-refinements-and-dependent-types)) |
| No literal string/number types | [§5.5](../../design.md#55-records-rows-unions-literals) has `"GET" \| "POST"` and template-literal types like `Arn(bucket)` |

## Sources

Book: [inference](https://ship-lang.dev/book/inference/), [functions](https://ship-lang.dev/book/functions/), [pattern-matching](https://ship-lang.dev/book/pattern-matching/), [records](https://ship-lang.dev/book/records/), [variants](https://ship-lang.dev/book/variants/), [tuples](https://ship-lang.dev/book/tuples/), [collections](https://ship-lang.dev/book/collections/), [mutability](https://ship-lang.dev/book/mutability/), [modules](https://ship-lang.dev/book/modules/), [behaviors](https://ship-lang.dev/book/behaviors/), [modes](https://ship-lang.dev/book/modes/), [uniqueness](https://ship-lang.dev/book/uniqueness/), [errors](https://ship-lang.dev/book/errors/). Code reference: [records](https://ship-lang.dev/code/records/), [behaviors](https://ship-lang.dev/code/behaviors/), [std-option](https://ship-lang.dev/code/std-option/), [std-array](https://ship-lang.dev/code/std-array/). All read 2026-12-20; full list in [overview.md](assessment.md#sources).
