# Vine: type system

Data types, traits, linearity, places and the inverse `~T`. Back to [overview](overview.md). Generic programming over types (impl search, structural views, deriving, `if const`) is on [metaprogramming](metaprogramming.md); patterns and conditions on [surface](surface.md); how values become wires on [runtime](runtime.md). Snippets are copied from the docs or repo; features marked *(source only)* are not in the docs.

---

## 1. Data

### Primitive types

Statically typed; type parameters in square brackets.

| Type | Notes |
| --- | --- |
| `N32` | Naturals, 32-bit; `46`, `0x2e`, `1_000_000` |
| `I32` | Sign required: `+46`, `-46` |
| `F32` | Decimal point required: `4.6e1` |
| `Char` | Unicode scalar; `'a' + 4`, `'G' - 'A'` |
| `Bool` | `and`/`or`/`!` and non-short-circuit `&`/`|`/`^` |
| `IO` | Cannot be constructed; passed to `main` ([effects](effects.md)) |

No implicit casts: `45 as F32 + 1.0`. The root library also has `N64`, `Nat`, `Int`, `F64` (API docs only). At runtime `N32`, `I32`, `Char` and `Bool` are all the same `N32` extrinsic value.

### Standard and composite types

`String` and `List[T]` (O(1) `++`, push/pop at both ends), `Array[T]` (O(log n) index), `Map[K, V]` and `Set[T]` (sorted by key, O(log n)). Tuples and anonymous objects are mutable in place:

```vi
let a = (1, 'a', 4.6);              // (N32, Char, F32)
let b = { p: false, q: "xyz" };      // object
a.2 *= 10.0;
b.p = !b.p;
```

Tuples and objects are **structural**; generic code can take them apart field by field ([metaprogramming](metaprogramming.md#3-structural-reflection-through-builtin-traits)). Unions exist in the compiler *(source only)*.

### Structs

Nominal wrappers around one content type; `!` unwraps; content is private to the defining module unless `pub`.

```vi
struct* Point((N32, N32));
let p = Point(1, 2);
p!       // (1, 2)
p.0      // 1   (the ! can be omitted for field access)

mod points {
  pub struct* Point(pub (N32, N32));   // content visibility
}
```

### Enums

```vi
enum* Shape {
  Point(),
  Circle(F32),
  Rect({ width: F32, height: F32 }),
}

fn perimeter(shape: Shape) -> F32 {
  match shape {
    Shape::Point() { 0.0 }
    Shape::Circle(radius) { 6.28 * radius }
    Shape::Rect({ width, height }) { 2.0 * (width + height) }
  }
}
```

`Option[T]` and `Result[T, E]` are ordinary enums. The `*` is the type's **flexibility** (see [Fork and Drop](#fork-and-drop-linearity-as-flexibility)).

---

## 2. Traits

### Traits and implementation parameters

Implementations are **named values**; generic functions take them after `;`. The name is how ambiguity is resolved by hand.

```vi
// docs/features/traits/intro.typ, verbatim
trait Equal[T] {
  fn .equal(x: T, y: T) -> Bool;
}

impl equal_list[T; Equal[T]]: Equal[List[T]] { ... }

fn not_equal[T; Equal[T]](a: T, b: T) -> Bool {
  !a.equal(b)
}
```

Operators are traits (`Add`, `Eq`, `Ord`, `Cast` for `as` and interpolation, `Concat` for `++`, `Show` for pretty-printing). Elementwise tuple arithmetic is an opt-in import ([metaprogramming](metaprogramming.md#element-wise-arithmetic-computes-its-output-type)). Explicit impl arguments, trait constants, inherent parameters and how impls are found are on [metaprogramming](metaprogramming.md#1-traits-and-generics).

### Fork and Drop: linearity as flexibility

The net's δ and ε ([runtime](runtime.md#the-three-combinators-lafont-1997-symmetric-form-mazza)) surface as two traits. Every use beyond the first is a `fork`; no use is a `drop`.

```vi
trait Fork[T] { fn .fork(&self: &T) -> T; }
trait Drop[T] { fn .drop(self: T); }

let n = 123;
(n, n)              // ≡ (n.fork(), n)
```

Flexibility annotations read like regex quantifiers, on types, type parameters and closures:

| Mark | Uses | Struct / enum | Closure |
| --- | --- | --- | --- |
| (none) | exactly 1 | linear | `fn` called once |
| `?` | 0–1 | affine | `fn?` |
| `+` | ≥ 1 | relevant | `fn+` |
| `*` | any | unrestricted | `fn*` |

```vi
fn lots_of[T*](value: T, length: N32) -> List[T] { ... }   // ≡ [T; Fork[T], Drop[T]]
```

On a struct or enum the mark derives `Fork`/`Drop` impls ([metaprogramming](metaprogramming.md#flexibility-derives-fork-and-drop)). `IO` implements neither ([effects](effects.md#the-linear-io-handle)). For any type, `Fork`/`Drop` bottom out in inline Ivy (`duplicate`, `erase`: [metaprogramming](metaprogramming.md#inline-ivy-writing-nets-by-hand)).

---

## 3. Values, spaces, places and references

### Values, spaces and places

Each expression yields a **value** (data out), a **space** (data in), or a **place** (both). The position decides which; a place is coerced with `Fork` (place→value) or `Drop` (place→space).

```vi
let x = 1 + 2;   // value 3
x + 1;           // x in value position: fork x's place
x = 5;           // x in space position: drop old value, fill space
x *= 2;          // x in place position: read 5, write 10
```

In net terms a place is two wire ends: the current value and the hole for the next value. This is what makes mutation *pure*: `x = 5` is just reconnecting a wire.

### References

`&x` packages a place as a value; `*r` / `.*` dereferences; `&Pair(*x, *y)` splits a reference into field references.

```vi
fn increment(&n: &N32) { n += 1; }

fn increment_pair(r: &Pair) {
  let &Pair(*x, *y) = r;   // x: &N32, y: &N32
  increment(x);
  increment(y);
}

let x = [1, 2, 3];
x.get(2).* = 4;
```

Passing by value forks when the variable is used again afterwards; a last use is a move with no fork ([memory](memory.md#what-the-compiler-inserts)). `List::len` takes `&self` only to avoid the fork. In the net, `&T` is a pair `(current value, ~next value)` — commented in the docs as `&(value; space)`.

---

## 4. The inverse `~T`

The docs page calls itself "bad", "niche, low-level", "left here for posterity"; the real examples below come from current tests and examples.

### Expectations and out parameters

`~T` is an *expectation* of a `T`; `~~T = T`. `~` turns a space into a value and back. Out parameters:

```vi
fn foo(~n: ~N32) { n = 123; }

let x: N32;
foo(~x);
x // 123
```

### DIY functions

A function built by hand from an inverse, showing that a λ is just "an expectation of input paired with an output":

```vi
let add_one: (~N32, N32) = do {
  let x: N32;
  (~x, x + 1)
};
let (~i, o) = add_one;
i = 1;
o // 2
```

### Writes that flow backwards

Inverting every use of a variable makes writes flow to **earlier** reads:

```vi
let ~x: String;
~x = "a";
io.println("0: " ++ ~x);   // prints b
~x = "b";
io.println("2: " ++ ~x);   // prints c
~x = "c";
```

### Time travel: `sub_min` (real example)

Subtract a list's minimum from every element in one pass. The current example uses `let loop` *(source only)*, a variable whose final assignment is visible in every iteration; the docs' older version writes the same with `let ~min` and `val -= ~min`.

```vi
pub fn sub_min(&list: &List[N32]) {
  let loop min: N32;
  let min_acc = None[N32]();

  for &val in list.iter_ref() {
    if min_acc is Some(m) impl val < m {
      min_acc = Some(val);
    }
    val -= min;          // uses the minimum that is computed after the loop
  }

  min = min_acc.assume();
}
```

This is Bird's **repmin** circular program (1984), which Haskell writes with laziness and knot-tying. In a net it is just a wire that every iteration shares, filled at the end. 1,033 interactions for `[4, 3, 7, 9]`.

### Inverse as a data structure: a λ-calculus evaluator (real example)

`tests/programs/lambda.vi` represents a binder as the list of **expectations** of its uses, so substitution is filling holes:

```vi
pub enum Term {
  Lambda(List[~Term], Term),   // the uses of the bound variable, as holes
  Apply(Term, Term),
  Spine(String, List[Term]),
}

fn bind(uses: List[~Term], term: Term) {
  for ~out in uses.iter() {
    out = safe duplicate(&term);
  }
  safe erase(term);
}
```

The parser reports errors backward through an expectation stored in its own state: `error: ~Option[String]`, set by whichever call fails, read by the caller after parsing.

### Session types from inverses (real example)

`tests/programs/par.vi` builds typed channels: a `Send` is a channel whose payload is an expectation.

```vi
struct Channel[T, S](T, S);
type Recv[T, S] = Channel[T, S];
type Send[T, S] = Channel[~T, S];

pub fn .send[T, S](Channel[~T, S](~out, s), value: T) -> S {
  out = value;
  s
}

type Round  = Send[Move, Recv[Outcome, ()]];
type Player = Recv[Move, Send[Outcome, ()]];   // the dual of Round
```

Duality (`Send` ↔ `Recv`) is literally `~`. Linear by default, so a protocol cannot be skipped or repeated.

---

## Scorecard

Summary of the facts above (type-level computation and reflection are scored on [metaprogramming](metaprogramming.md#9-scorecard-vs-sams-goals)).

| Feature | Vine |
| --- | --- |
| Numbers | `N32`, `I32`, `F32` in the docs; `N64`, `Nat`, `Int`, `F64` in the root library; one `N32` representation at run time for `N32`/`I32`/`Char`/`Bool`; no implicit casts |
| Records | Structural tuples and anonymous objects, mutable in place |
| Nominal types | `struct` wraps one content type (content visibility separate); `enum` with payloads; `Option`/`Result` ordinary enums |
| Generics | Type parameters in `[...]`, implementation parameters after `;` |
| Traits | Named impls; operators are traits |
| Substructural | Linear by default; `?` affine, `+` relevant, `*` unrestricted, on types, parameters and closures |
| Mutation | Values, spaces, places; mutation is rewiring, so pure |
| References | `&T` = (current value, `~`next value); split into field references |
| Inverse types | `~T`, `~~T = T`; out parameters, circular programs, session-type duality |
| Dependent / literal types | None ([metaprogramming](metaprogramming.md#9-scorecard-vs-sams-goals)) |

## What we take

- **`~T` expectations** as the surface for Outputs and circular bindings: linear, exactly-once fill, `~~T = T`, duality for request/response (`Send` = `Channel[~T, S]`). See the [assessment](assessment.md#position-c-inverse-values-as-the-model-for-outputs-and-cycles).
- **Flexibility marks** (`T`, `T?`, `T+`, `T*`; `fn?`, `fn*`) as a compact syntax for our `cap` vs `data` kinds and for one-shot vs multi-shot continuations.

## What we leave

- Places, spaces, references and mutable-looking surface: our surface is purely functional.
- `N32`-only numerics at runtime and `F32` as the default float.

## Questions for us

1. Should `cap` be "no `Fork`, no `Drop`" exactly as Vine's `IO`, and `data` be `*`? See [§5.1](../../design.md#51-three-kinds-of-runtime-thing).
2. Does flexibility (`fn?` vs `fn*`) answer [open question 11](../../design.md#open-question-11-continuations): one-shot by default, multi-shot only for `*` continuations, which the search engine may request?

## Sources

- Vine docs: [types](https://vine.dev/docs/features/types/), [primitives](https://vine.dev/docs/features/types/primitives), [standard](https://vine.dev/docs/features/types/standard), [composite](https://vine.dev/docs/features/types/composite), [structs](https://vine.dev/docs/features/types/structs), [enums](https://vine.dev/docs/features/types/enums), [traits](https://vine.dev/docs/features/traits/), [traits/intro](https://vine.dev/docs/features/traits/intro), [traits/standard](https://vine.dev/docs/features/traits/standard), [fork-drop](https://vine.dev/docs/features/traits/fork-drop), [values-spaces-places](https://vine.dev/docs/features/values-spaces-places), [references](https://vine.dev/docs/features/references), [inverse](https://vine.dev/docs/features/inverse)
- Repository: `vine/examples/sub_min.vi`, `tests/programs/{inverse,lambda,par}.vi`, `tests/snaps/examples/sub_min/stats`, `vine/src/features/{let_,union}.rs`
- Bird, *Using circular programs to eliminate multiple traversals of data* (1984), from our own knowledge
- Full list: [overview](assessment.md#sources)
