# Bend 2: type system

Datatypes, kinds, quantities, affinity, equality, literal-like types, termination, numbers and the BendTT theory. Back to [overview](overview.md). Types-as-terms, templates in depth, reflection and mapped types are on [metaprogramming](metaprogramming.md); laws and proofs on [verification](verification.md). Snippets are copied from the sources unless marked **(sketch)**.

---

## 1. Datatypes and kinds

A `type` declares constructors and a kind. `is Data` means values may be copied; `is Type` means they are affine (used at most once).

```python
import Base

type Shape is Data:
  Circle{r: U32}
  Square{s: U32}

def area(x: Shape) -> U32:
  match x:
    case Circle{+r}:
      (3 * r * r : U32)
    case Square{+s}:
      (s * s : U32)
```

Kinds are `Kind(q)` for a quantity `q ∈ {&0, &1, &2}`: `Type = Kind(&1)`, `Data = Kind(&2)`. Generic types carry their quantity, so a list is exactly as copyable as its elements.

```python
# from Base
type List<a, -A: Kind(a)> is Kind(a):
  Nil{}
  Con{head: A, tail: List<a, A>}

type Either<a, b, -A: Kind(a), -B: Kind(b)> is Kind(a <&> b):   # <&> = min quantity
  Inl{value: A}
  Inr{value: B}

type Array<-T: Type> is Type:        # always affine: one owner, in-place writes
  ALeaf{value: T}
  ANode{xs: Array<T>, ys: Array<T>}
```

`List<U32>` is short for `List<&1, U32>`, `+List<U32>` for `List<&2, U32>`. A `Data` type may only have `Data` fields, so a `Data` value at run time is labels, pairs and equality proofs: never a function. The meet `a <&> b` is itself computed by the checker (→ [metaprogramming: kinds compute too](metaprogramming.md#kinds-compute-too)).

## 2. Definitions and quantities

Every binder has a quantity: `-x` erased (types and proofs only), `x` affine (default), `+x` reusable (only at `Data` kinds, paid for with a reference count when actually shared).

```python
import Base

def replicate(-A: Data, n: Nat, +x: A) -> List<A>:
  match n:
    case 0n:
      Nil{}
    case 1n+p:
      x <> replicate(A, p, x)
```

Nothing is inferred at the type level (memory is the exception: the compiler infers sharing and borrowing, see [memory](memory.md#6-linearity-affinity-uniqueness-in-the-types)): every def has a signature and every operator expression names its type, `(a + b : U32)`. The checker is one linear bidirectional pass; annotating is the price of speed (→ [verification: checker speed](verification.md#checker-speed-and-caching)).

## 3. Pattern matching

`match` takes one or more variables and nests patterns. `Nat` patterns are `0n` and `1n+p`; list sugar is `h <> t` and `[a, b]`. There is no `if`; branch on `True{}`/`False{}`.

```python
def ack(+m: Nat, n: Nat) -> Nat:
  match m:
    case 0n:
      1n+n
    case 1n+p:
      match n:
        case 0n:
          ack(p, 1n)
        case 1n+q:
          ack(p, ack(1n+p, q))

def le_case(x: Nat, h: Nat) -> Or(Spec.LE(x, h), Spec.LE(h, x)):
  match x h:                    # two scrutinees at once
    case 0n b:
      Inl{Unit{}}
    case 1n+a 0n:
      Inr{Unit{}}
    case 1n+a 1n+b:
      le_case(a, b)
```

Restrictions: only a parameter or a pattern-bound variable may be matched (`match f(x):` is rejected; pass it to a helper), and a `let` may not precede a match on a parameter. Both come from the kernel having no unification: the goal is refined by abstracting the scrutinee variable.

## 4. Affinity: closures, templates, what cannot be shared

### Closures are affine

A closure is affine: callable at most once, even if everything it captures is `Data`. Top-level defs are not variables and may be called freely.

```python
def adder(k: U32) -> U32 -> U32:
  x => (x + k : U32)

def main() -> U32:
  add2 = adder(2)
  add5 = adder(5)
  add5(add2(1))        # each closure used once: fine
```

The ordinary `map` is rejected because it uses `f` twice (once applied, once passed on):

```python
def map(f: Nat -> Nat, l: List<Nat>) -> List<Nat>:
  match l:
    case Nil{}:
      Nil{}
    case Con{h, t}:
      Con{f(h), map(f, t)}
# Error:
# - expected : f
# - observed : f (consumed more than once)
```

### Templates as the workaround

The workaround is a template parameter `~f`, substituted at compile time (one copy per distinct argument). It must be closed: no captured locals.

```python
def twice(~f: U32 -> U32, x: U32) -> U32:
  f(f(x))

def main() -> U32:
  twice(~(x => (x + 1 : U32)), 40)
```

Base's `List.map` is written this way (code, instance keys and checking on [metaprogramming: templates](metaprogramming.md#templates-substitution-of-syntax)). To capture a runtime value, write the loop as its own def with the value as a `+` parameter.

### What cannot be shared

| Thing | Kind | Shared? | What happens |
| --- | --- | --- | --- |
| `Nat`, `U32`, `F32`, `String`, user `is Data` types | `Data` | Yes, with `+` | A reference count on a redirect word, only for "hot" types the compiler finds shared; since 2.0.39 a hot type "counts the fields of every node, shared or not", while `Nat` below 2^48 and `U32`/`F32` are packed words and never counted ([memory](memory.md#3-who-frees-and-when)) |
| Functions, closures, partial applications | `Type` | Never | `f (consumed more than once)` |
| `Array<T>` | `Type` | Never | Reads hand the array back: `a[i]` returns `Array & elem` |
| Handles | `Type` (law) | Never | Threaded through every effect ([effects](effects.md#handles)) |
| `Chan(A)` | `Data` (law) | Yes | Ref-counted native block |

```python
law dupf:
  for +f: Nat -> Nat     # ask for a copyable function
  Nat
# Error:
# - expected : Data
# - observed : Type
```

```python
def main() -> Array<U32> & U32:
  a = [0 : U32*8n]   # 8 slots
  a[5] <- 42         # in-place write; rebinds a
  a[5]               # returns (array, element)
```

Consequences: Church encodings of iteration are unusable in live code (`two(f, x) = f(f(x))` is rejected); a higher-order evaluator must count down fuel; `@unsafe` `Array.fork`/`Array.join` plus `Array.atomic.*` give shared mutable arrays outside the proof guarantees.

## 5. Equality types

`{a == b : T}` is propositional equality, `{==}` is reflexivity (both sides compute to the same term). `{a != b : T}` is `{a == b : T} -> Empty`; `match e:` with no cases closes a branch where `e : Empty`. Rewriting with `%e`, laws and proofs are on [verification](verification.md#laws-and-proofs).

Types are terms, so dependent types are defs returning `Type`:

```python
def LE(a: Nat, b: Nat) -> Data:
  match a b:
    case 0n b0:
      Unit
    case 1n+a1 0n:
      Empty
    case 1n+a1 1n+b1:
      LE(a1, b1)
```

## 6. Literal unions and enumerations

### Singletons by equality

Bend has no literal types. A type with exactly one inhabitant is an equality, `{x == v : T}`, whose only value is `{==}`. A "literal type" is a value paired with that proof.

```python
# (sketch) a string that is exactly "GET"
def IsGet(s: String) -> Type:
  {s == "GET" : String}

def Get() -> Type:
  &s: String -> IsGet(s)        # Exists(String, s => IsGet(s))

def get() -> Get():
  ("GET", {==})
```

`law ... for y: B where P(y)` desugars to exactly this pair (`bend.ts`, `parse_book`: a `where` clause becomes `Exists(A, y => P)`).

```ts
// bend.ts parse_book (law clause), verbatim
A = App(App(Ref(parse_own(p, "Exists"), ws), A, s), Lam(c, i, w, s), s);
```

### A literal union as a computed type

A union of string literals is a disjunction of equalities, computed by recursion over a list of allowed values. Using it means building an `Or` proof (here `Inl`/`Inr`), not narrowing.

```python
# (sketch) "GET" | "POST" as a type-level function over a list
def OneOf(+s: String, ls: List<&2, String>) -> Type:
  match ls:
    case Nil{}:
      Empty
    case Con{l, rest}:
      Or({s == l : String}, OneOf(s, rest))

def Method() -> Type:
  &s: String -> OneOf(s, ["GET", "POST"])

def post() -> Method():
  ("POST", Inr{Inl{{==}}})
```

There is no flow-sensitive narrowing. Matching on the proof refines the goal by rewriting (`%e : P`), so `match m: case "GET": ...` in the TypeScript sense is written as a match on the `Or` evidence followed by a rewrite.

### What the core already has: label enumerations

BendTT's core *does* have literal unions: an enumeration type `<k1, k2>` whose values are labels `.k`, and a label match `λ{.k: h; m}` whose fallback `m` sees the enumeration **without** `k`. Every surface datatype compiles to a pair of a label and its fields (a dependent pair; see [BendTT](#9-bendtt-type--type-consistent-by-affinity)).

```
# BendTT paper §3.2, Nat as Bend compiles it (verbatim)
Nat.arms : ∀t : <Zero, Succ> -> *2 =
  λ{.Zero: <()>;
  λ{.Succ: Σp : Nat -> <()>;
  λ{}}}

Nat : *2 =
  Σt : <Zero, Succ> -> (Nat.arms t)
```

So in the core, `<GET, POST>` is a literal union, `Nat.arms` is a type computed by matching on a literal, and the case rule is TypeScript's narrowing (`m : ∀(s : <L \ k>). P`). The surface hides all of it behind `type`.

### Residuals: subtraction of constructors

The default checker keeps a trace of this in surface types: an `ADT` term carries `r`, the constructors already matched away. The fallback arm of a match is checked against the datatype minus the constructor just handled, and subtyping says removing more fits removing fewer.

```ts
// bend.ts, verbatim: the term node and the match-check goal
| { $: "ADT"; k: Name; x: TermOf<B>[]; r: Name[] }   // A<x0,x1,...>

const m_gol = All(t_wnf.q, t_wnf.k, t_wnf.i,
  ADT(a_wnf.k, a_wnf.x, tm.s, a_wnf.r.concat([ctr.k])), t_wnf.B, tm.s);

// compare_go, ADT case: removing more constructors fits removing fewer
return b.r.every((c) => a.r.includes(c)) && a.x.every(...);
```

It prints as `Shape - Circle{}` in errors (`term_show`). Users cannot write it; there is no parser rule. It is TypeScript's `Exclude<Shape, Circle>` kept internally to make fallback arms exhaustive.

## 7. Termination and opt-outs

Live recursion must descend: arguments are compared left to right against the parameters; each must be passed unchanged until one is a strictly smaller piece obtained by matching, after which the rest are free (a foetus-style lexicographic check). Mutual recursion is forbidden; a def may only call defs written above it.

```python
def sum(xs: List<U32>, acc: U32) -> U32:   # put the shrinking argument first
  match xs:
    case Nil{}:
      acc
    case Con{h, t}:
      sum(t, (acc + h : U32))
```

Opt-outs and idioms:

```python
@unsafe def serve(sock: Socket) -> IO(Unit):   # recurses freely; may call defs below
  ...

def loop?(x: U32) -> U32:                       # sugar for @unsafe def loop(...)
  loop(x)

def serve(fuel: Nat, sock: Socket) -> IO(Unit): # the safe idiom: count down fuel
  ...
```

`bend` runs `@unsafe` code, but any check prints `SOME PROOFS FAIL` and names every def that relies on it. Mutual recursion becomes one def with a selector argument. HN: codata or coroutines for non-termination are planned "in the upcoming versions" (unverified roadmap).

## 8. Numbers and strings

| Type | Representation | Provable? | Limits |
| --- | --- | --- | --- |
| `Nat` | Unary in the theory (`Zero`/`Succ`); a 48-bit immediate when compiled | Yes | A compiled result above 2^48−1 stops the program |
| `U32` | `U32{data: Word(32n)}`, a 32-bit vector of `Bool` in the theory; a machine word when compiled | Yes, bit-level (`U32.add_comm` is proved in Base), but slow to reason about | Wraps |
| `F32` | Every operation is a law with no def (axiom) | No | NaN payload bits differ between C and JS |
| `Char`, `String` | `Chr{code: U32}`; linked list of chars | Yes | Text processing is slow |

```python
law F32.add:       # Base: an axiom, nothing can be proved about it
  for a: F32
  for b: F32
  F32
```

`Word(n)`, the type `U32` is built on, is a type-level def ([metaprogramming](metaprogramming.md#computing-a-type-by-matching-on-a-value)). No `U64`, `I64`, `F64` (Metal has no `f64`); both are on the SOON list and the team will not merge outside PRs for them. Operators are sugar for `T.add` etc. and require an enclosing `( .. : T)`.

## 9. BendTT: `Type : Type`, consistent by affinity

BendTT has `Type : Type`, impredicative function types and **no positivity check**, and is still consistent. The argument: Girard's and Curry's paradoxes both **copy a function**, and live code cannot copy functions. Types never run, so they may mention variables any number of times.

```python
type R is Type:
  Fold{f: R -> Empty}          # negative datatype: accepted

def app(r: R) -> Empty:
  match r:
    case Fold{f}:
      f(Fold{f})               # rejected: f consumed more than once
```

Every term is split into **live** (code that runs) and **dead** (types, annotations, erased arguments, rewrite motives). Live code obeys three rules: affinity, copy only at `Data`, call only earlier defs or yourself on smaller arguments. Dead code obeys none: the paper type-checks all of Hurkens' paradox in erased lets, and the kernel accepts the file, because no live code can reach the resulting `false` (a match must take a live argument).

The core calculus is tiny: no built-in datatypes, no fixpoint. A datatype is a dependent pair of a label and its fields (see `Nat.arms` [above](#what-the-core-already-has-label-enumerations)); recursion goes through definition names.

Proved in Lean (Theorems 1–8): confluence (Takahashi, no types needed), subject reduction, progress, termination of live code (a Dershowitz–Manna multiset measure on call labels, **untyped**, relying only on affinity never copying an unfired call), soundness of the checker, consistency (no accepted def has type `Empty`), and adequacy (a closed live proof of `a == b` means `a ≡ b`). Consistency is syntactic: no normalization of types is ever needed, which is why `Type : Type` is harmless. Conversion is undecidable under `Type : Type`; the checker runs with a step budget, which can reject a correct book but never accept a wrong one. The Lean artefact and `--verdict` are on [verification](verification.md#the---verdict-kernel).

Open, per the paper: no semantic model yet, intensional equality only, and whether descent can be relaxed to size-change termination while staying untyped.

## Scorecard

Against [design.md](../../design.md) requirements; every cell restates a fact above.

| Area | Bend 2 | One line |
| --- | --- | --- |
| Dependent types | Strong | Defs return `Type`; indexed families; `Type : Type` |
| Copyability in kinds | Strong | `Data` vs `Type` is computed through `Kind(q)` and `<&>` |
| Inference | None | Every def and operator annotated |
| Literal types | Partial | Equality singletons and `Or` unions at the surface; label enums only in the core |
| Termination | Strict | Left-to-right descent, no mutual recursion, `@unsafe`/fuel otherwise |
| Numbers | Weak | `Nat`/`U32`/`F32` only; floats axiomatic; no 64-bit |
| Reusable closures | None | Closures affine; templates and `+` loop params instead |

## What we take

- **Kinds that carry copyability.** `Data` vs `Type` is almost exactly our `data` vs `code`/`cap` split ([§5.1](../../design.md#51-three-kinds-of-runtime-thing)). Handles as constructor-less, affine, Base-only types is a working model for `cap`: unforgeable, never duplicated, threaded through effects ([effects](effects.md#handles)).
- **The live/dead (run vs erased) split** as the semantics of erasure and proof irrelevance ([§4](../../design.md#4-core-calculus)), including that a match may not take an erased argument.
- **Literal unions as label enumerations with subtractive matching.** BendTT's `<k1, k2>` and `λ{.k: h; m}` (where `m`'s domain lacks `k`) are a clean kernel account of [§5.5](../../design.md#55-records-rows-unions-literals)'s `"GET" | "POST"` and exhaustive narrowing. Residuals (`T - C{}`) show the same rule working at the surface.

## What we leave

- **No inference** ([§6.3](../../design.md#63-inference) already rejects it).
- **Affine closures and arrays as the only model.** We want sharing with in-place reuse when unique; Bend shows the cost (no `map` over a captured closure) is real.
- **`Type : Type`.** Clever, but Lean-style universes are what the rest of our kernel and SMT translation assume; we do not need negative datatypes badly enough.
- **The numeric tower** (`Nat`/`U32`/`F32`, axiomatic floats, unary-in-theory `Nat`). Our [§5.2](../../design.md#52-numbers) needs exact `Int`, `Decimal`, fixed widths with SMT theories.
- **Equality proofs as the only singleton.** Fine in the kernel; at the surface we want `"GET"` as a type and narrowing by `match`.

## Questions for us

1. Bend's termination check is strict left-to-right descent with no mutual recursion, and servers count down fuel. Is that acceptable for Domain `decide`/`evolve`, or do we need size-change termination or measures ([open question 3](../../design.md#open-question-3-non-termination))?
2. Bend proves consistency **syntactically** (untyped termination measure relying on affinity). Could our `cap` kind's affinity buy similar simplicity anywhere in our kernel, or is that only interesting with `Type : Type`?
3. **Are our literal types kernel label enumerations?** If `"GET" | "POST"` elaborates to a BendTT-style enumeration with subtractive matching, then open-ended `Text` literals (`"arn:aws:s3:::" ++ bucket`) need a second story. Is that the refinement `Text where self == "GET"`, with enumerations only for closed unions ([open question 6](../../design.md#open-question-6-unions-in-a-dependent-language))?

## Sources

- Guide: https://github.com/bendlang/bend/blob/main/guide/GUIDE.md
- Base library: https://github.com/bendlang/bend/blob/main/bend2/base.bend (type section, `Word`, `Pair`/`Exists`/`Or`, `List.*`/`Array.*`, U32/F32 sections)
- `bend2/bend.ts`: term types, `parse_book`, `term_compare` ADT case, `term_check` Mat case
- BendTT paper source: https://github.com/bendlang/bend/blob/main/bend2/docs/BendTT/main.typ (PDF: https://github.com/bendlang/bend/blob/main/paper/BendTT.pdf), §1–§3 and §6
- WONTFIX: https://github.com/bendlang/bend/blob/main/WONTFIX.txt
- Hacker News launch thread: https://news.ycombinator.com/item?id=49746163
- Demo laws/proofs: `demos/proof_insertion_sort/{LAWS,SPEC,main}.bend`
- Unverified: every **(sketch)** block (`IsGet`, `Get`, `OneOf`, `Method`, `post`).
- Full list: [overview](assessment.md#sources)
