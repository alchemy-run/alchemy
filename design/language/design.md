# The language: design

> **Superseded by [spec.md](./spec.md)**, which holds the current design draft. This file is the earlier input list: the requirements that came from verifying TypeScript + effect, ideas raised in discussion, and open questions. "Leaning" below means "an idea someone floated", not a decision.

Working name: **unnamed** (see [open question 14](#open-question-14-name)).

All syntax is **provisional**: it exists so ideas can be shown in code ([open question 5](#open-question-5-surface-syntax)).

---

## 1. Requirements

Every item below is something we hit while verifying TypeScript + effect models with `crates/symbolic` (paths in this section refer to branch `symbolic-compat`, [PR #4673](https://github.com/alchemy-run/alchemy/pull/4673)). The language must make each one impossible by construction, not handled by refusal.

### 1.1 JavaScript's value model

| Problem we hit | Requirement |
| --- | --- |
| Object identity and aliasing mutation; equal effect HashMaps with different trie shapes, memoized hashes, WeakMap caches. Deciding "same state?" became a design problem. | Immutable values, no observable identity, one canonical form per value: equal ⇔ same canonical bytes ⇔ same hash. |
| Prototypes, `this`, classes, getters, `dual` dispatching on `arguments.length` or a runtime test. | No prototypes, receivers, getters, or arity dispatch. Functions over ADTs; overloading resolved statically. |
| Exceptions from any property read, `JSON.parse`, library internals; every throw became "not followed". | No exceptions. Failure is a typed effect. Total functions are total. |
| One IEEE `number`: `-0`, `NaN`, 2^53, `0.1 + 0.2`, float formatting, float remainder; BigInt separate and throwing when mixed. | Distinct exact numeric types (`Int`, `Nat`, `Decimal`, `Rational`), `Float` only where asked, no implicit conversion, each with a faithful SMT theory. |
| Coercions: `"3" > 0`, `+` concatenating, `==`, truthiness. | No coercions; no truthiness. |
| UTF-16 strings, lone surrogates, locale/Unicode-table-dependent case and trim, backtracking regex with stateful flags. | `Text` = sequence of Unicode scalar values; locale and Unicode version are explicit parameters; regex is total and non-backtracking. |
| Objects as maps: integer-key reordering, `__proto__`, `undefined` vs missing, JSON dropping `undefined`/writing `-0` as `0`. | Records (fixed fields) and `Map` (ordered by key) are distinct; no `undefined`; one canonical encoding. |
| Ambient nondeterminism: `Date.now`, `new Date(string)`, named zones, locale, `Math.random`, `randomUUID`. | Clock, randomness, locale, zones, IO are effects in types. |
| Async and generators under `Effect.gen`. | Effects are native; no promise or generator protocol. |

### 1.2 TypeScript's types

| Problem | Requirement |
| --- | --- |
| Erased and unsound (`any`, casts, bivariance, `as never`); the engine re-derives everything at runtime. | Sound types that the verifier consumes directly. One trust boundary (`extern`). |
| Invariants and refinements are runtime values (`invariants: {...}`, `Schema.isGreaterThan(0)`). | Invariants and refinements are types; checked statically, proof obligations otherwise. |

### 1.3 effect as a moving implementation

| Problem | Requirement |
| --- | --- |
| ~1,800 functions whose semantics live in HAMTs, Chunk trees, in-place `mutate`, string "symbols"; ~700 hand ports; releases invalidate them. | A small standard library whose definitions *are* the contracts, with proved lemmas, pinned by content hash. |
| Schema: 410 exports, transformations with arbitrary user functions, Effect-valued defaults, types vs encoded sides; ~200 behaviours reimplemented in Rust. | Codecs derived from types. A refinement type's decoder yields a proof. |
| Optics as classes of closures; reimplemented as a `Step` list in Rust. | Optics derived from types, as data. |
| Fibers, interruption, scheduling, `Scope`, `Layer`, `Context`; only a sequential subset modeled. | Effects and Layers are part of the language runtime with a specified semantics. |

### 1.4 Crossing between real code and the engine

| Problem | Requirement |
| --- | --- |
| Values crossed as JSON and lost library types (`BigDecimal` as `{ _id, value, scale }`), fixed by a `$library` wire format. | The wire format is the canonical encoding of the type; both sides derive the same codec. |
| Stores hold encoded forms, code holds type forms; comparison needed fallbacks. | Decode/encode are inverse by construction (a lemma per derived codec). |
| Every proof assumed "effect behaves as our copy says"; a false proof has no trace to replay. | No copies: the code the prover reasons about is the code that runs. |

### 1.5 The prover

| Problem | Requirement |
| --- | --- |
| ~20 hand summaries of library functions; everything else on a symbolic value is "not followed". | The standard library is written for symbolic reasoning: ADTs, sequences, finite maps, structural recursion, lemmas. |
| Induction only over shapes the model declares (each/whole/across/tally/settled). | General induction over any inductive type; strategies become library lemmas and tactics. |

### 1.6 Additional requirements (from the design discussion)

1. Purely functional; not imperative. *(Tentative; see [open question 22](#open-question-22-purely-functional).)*
2. Dependent types.
3. Literal types, union types, intersection types.
4. Typed JSX whose element type is the **exact literal tree**, unlike `JSX.Element`.
5. Typed DSLs such as dataframes with slicing.
6. IAM policies expressed in the type system, **inferred**, and **least privilege guaranteed** (not "good enough" like today's bindings).
7. Effects and Layers in the language runtime.
8. Compiles to native code via LLVM, and to JavaScript for the frontend.
9. Total reflection of code at runtime.
10. Closure serialization.
11. Interoperates with TypeScript and effect in both directions.

---

## 2. Goals and non-goals

**Goals**

- One semantics with four uses: **execute** (native, wasm, JS), **search** (explicit-state and random walks), **prove** (kernel + SMT), **deploy** (infrastructure diff and IAM).
- Alchemy's concepts (resources, lifecycle, bindings, stages) and Domain's concepts (events, commands, aggregates, sagas, invariants) are expressible directly and understood by the verifier.
- Everyday code reads like a modern typed functional language with TS-grade inference; proofs appear only where the user states laws.

**Non-goals**

- Running arbitrary JavaScript or effect code inside the verifier. Foreign code is callable, never reasoned through.
- Being a general proof assistant for mathematics.
- Source compatibility with TypeScript.

---

## 3. Principles

1. **The meaning is the specification.** There is no implementation behind the standard library that differs from its definitions.
2. **Honest verdicts.** Every check reports one of four grades and never claims more (named after Ship's `Domain.Prove` verdicts; Ship does not document how they are reached):

   | Verdict | Meaning | Today's engine |
   | --- | --- | --- |
   | `Proved` | Kernel-checked, or SMT-discharged with the trust recorded | `prove.rs` |
   | `Checked` | Exhaustive within stated bounds (for an engine that stores state fingerprints, as TLC does, only up to a fingerprint-collision probability, which the bound should state: [TLA+ memory §3](./languages/tla/memory.md#3-who-frees-and-when)) | `explicit` |
   | `Sampled` | Tested on generated inputs | `walk` |
   | `Unknown` | Not followed, with the reason | "not run" / "not followed" |

3. **Capabilities are visible.** Anything a function can do to the world is in its type, and that type is also its IAM policy.
4. **Everything durable is content-addressed.** Definitions, proofs, test results, and shipped closures are cached and identified by hash.
5. **No ambient authority, no ambient nondeterminism.**

---

## 4. Core calculus

*Leaning.*

A small dependent type theory as the trusted kernel (Lean-style), with everything else elaborated into it:

- Dependent functions and pairs, inductive families, universes.
- Proof irrelevance for propositions (proofs erased at run time).
- Quotient types, needed for canonical forms such as `Set` and `Map` ([open question 7](#open-question-7-quotients-and-canonical-forms)).
- Totality by default: structural recursion or a decreasing measure.

```
total fn length<A>(xs: List<A>) -> Nat = match xs {
  []        => 0,
  [_, ..tl] => 1 + length(tl),
}

law length_map<A, B>(f: A -> B, xs: List<A>): length(map(f, xs)) == length(xs)
```

Non-termination is either an effect (`Div`, Koka-style) or a `partial` marker that makes the definition opaque to the logic (Lean-style) ([open question 3](#open-question-3-non-termination)).

The kernel's semantics is the reference for every backend. [Open question 1](#open-question-1-interaction-nets) asks whether that reference semantics should be interaction nets.

---

## 5. Values and kinds

*Leaning.*

### 5.1 Three kinds of runtime thing

```
kind data   // first-order, canonical: serialize, hash, compare structurally
kind code   // closure = (hash of body, captured values); serializable iff all captures are
kind cap    // live handler or credential: never serialized, never captured across stages
```

- States, events, commands, resource props and attributes, wire values: `data`.
- `data` types get equality, ordering, hashing, codecs and optics automatically (§6.4).
- Structural vs nominal identity of *types* follows Unison: `type` declarations are nominal by default (a fresh identity), `structural type` opts into shape identity ([open question 8](#open-question-8-structural-vs-nominal-types)).
- **Durable `data` types are versioned.** Unison cannot read data stored under an old type hash after the type changes. Anything persisted (events, state snapshots, resource attributes in state) carries its type's `@id` and version, and a type change that affects stored data requires a migration function, checked like any other definition.

  ```
  type AccountEvent @v2 = Deposited(Money) | Withdrawn(Money) | Frozen(reason: Text)
  migrate AccountEvent @v1 -> @v2 = fn (Frozen) => Frozen(reason: "") | e => e
  ```

- **`cap` is linear** (at minimum; whether more is linear is [open question 21](#open-question-21-linearity)). A credential or live handler must be consumed or explicitly released; dropping one silently is a compile error (Blood's `linear` kinds: "linear value must be consumed before scope exit", used for tasks, permits and connections; [Blood type-system](./languages/blood/type-system.md#linear-types-compile-time-must-consume-real)). Capture rules follow Scala 3's capture checking, e.g. a shipped closure's type is `any.except[cap]`.

### 5.2 Numbers

| Type | Semantics | SMT theory |
| --- | --- | --- |
| `Nat`, `Int` | Unbounded integers | Int |
| `U8`…`U64`, `I8`…`I64` | Fixed width; overflow is a proof obligation or explicit `wrapping_*` | BitVec or Int + bounds |
| `Decimal(s)` | Exact fixed scale `s` ([open question 9](#open-question-9-decimal)) | Int (scaled) |
| `Rational` | Exact | Real |
| `Float32`, `Float64` | IEEE, only where declared ([open question 10](#open-question-10-floats-in-verified-code)) | FP |

No implicit conversion between any two. Division by zero is impossible by type (`d: Int where d != 0`) or returns an `Option`.

### 5.3 Text

`Text` is a sequence of Unicode scalar values; `length` counts scalars. Graphemes, case mapping, normalization, collation take an explicit `Unicode` version and, where relevant, a `Locale`. Regex is a total, non-backtracking (RE2-class) library with a specified semantics.

### 5.4 Collections

`List`, `Seq` (finger-tree-like), `Map<K, V>` and `Set<K>` ordered by `K`'s canonical order, `Array` (contiguous, in-place when unique). Specified as mathematical objects (sequences, finite maps) with lemmas; implementation representation is invisible to the semantics.

### 5.5 Records, rows, unions, literals

```
type Point = { x: Int, y: Int }                     // closed record
type Method = "GET" | "POST"                         // literal union
type Id = Text | Int                                 // untagged union; values carry runtime tags
type Named<R: Row> = { name: Text, ..R }             // row extension
fn port(m: Method) -> Nat = match m { "GET" => 80, "POST" => 443 }   // exhaustive, narrowed
```

Untagged unions are possible because every `data` value has a canonical runtime tag. Overlapping unions (`Int | Nat`) need a rule ([open question 6](#open-question-6-unions-in-a-dependent-language)).

---

## 6. Types

### 6.1 Refinements and dependent types

*Leaning: both, layered.* Refinements are the everyday surface; SMT discharges their obligations; full dependent types and explicit proofs are available when automation is not enough.

```
type Balance = Int where self >= 0

fn withdraw(b: Balance, amt: Nat where amt <= b) -> Balance = b - amt   // obligation → SMT

type Vec<A, n: Nat> = { items: Array<A> where length(items) == n }
fn zip<A, B, n: Nat>(a: Vec<A, n>, b: Vec<B, n>) -> Vec<(A, B), n>
```

`where` is used instead of `{ x: T | p }` because `|` is the union operator ([open question 5](#open-question-5-surface-syntax)).

### 6.2 Type-level computation

Types are values, so TypeScript's mapped, conditional and template-literal types are ordinary functions:

```
fn Partial(r: Row) -> Row = r.map(fn (_, t) => Option(t))
fn Getters(r: Row) -> Row = r.mapKeys(fn (k) => "get" ++ capitalize(k)).map(fn (_, t) => () -> t)
type Arn(bucket: Text) = "arn:aws:s3:::" ++ bucket ++ "/*"
```

Evaluated at compile time (§8.1); termination is guaranteed by totality.

### 6.3 Inference

*Leaning.* Bidirectional inference at TypeScript's level for ordinary code: local types, generic arguments, literal types, effect rows. Annotations are required on top-level signatures that carry contracts, and inside proofs. Bend 2's "nothing is inferred" is explicitly rejected.

### 6.4 Derivation

*Leaning: automatic for `data`.* Every `data` type has, without declaration: equality, total order, hash, canonical encoding (binary and JSON), decoder (whose result carries the refinement proof), optics (paths as data), and an arbitrary-value generator for `Sampled` checks. A type can opt out of encoding (Ship's `Std.Derive.except`), e.g. secrets, and the opt-out propagates.

Derivation is written as ordinary `comptime` code over reflected type descriptions. Reflection and reification use the same data shape, so reflecting a type and building it back gives the same type; that is a library law (Zig's `@typeInfo` and its 0.16+ type-building builtins share one shape but don't state the law). Derived code expands to exhaustive matches, not `if` chains (Zig's `inline else`).

```
type Order = { id: OrderId, qty: Nat where qty > 0, total: Decimal(2) }
let o: Order = Json.decode(raw)?       // decoding proves qty > 0
let qtyL = Order.qty                    // optic, a value the prover can read
```

---

## 7. Effects, errors, handlers, Layers

*Leaning: algebraic effects with handlers, rows in types; Layers are handlers with dependencies.*

### 7.1 Rows

```
fn place(o: Order) -> Receipt
  needs { Inventory, Payments, Clock }
  fails { OutOfStock, PaymentDeclined }
```

Pure functions have empty rows and are checked to be pure. `decide` and `evolve` in a domain model are pure by type.

### 7.2 Services and handlers

```
service Clock { op now() -> Instant }
service Inventory { op reserve(sku: Sku, n: Nat) -> Unit fails { OutOfStock } }

handler FixedClock(t: Instant) : Clock { now() => t }
handler InventoryMem(stock: Map<Sku, Nat>) : Inventory { ... }   // state threaded purely
```

Handlers may resume continuations (one-shot by default; multi-shot is [open question 11](#open-question-11-continuations)).

### 7.3 Layers

A Layer is a handler that itself needs other services, resolved at compile time:

```
layer S3Live : S3 needs { AwsCredentials, Http }
layer HttpLive : Http needs { Net }

main = run(app) with { S3Live, HttpLive, CredsFromRole }   // a missing handler is a type error
```

### 7.4 Dispatch

*Leaning.* One semantics, two compilations: when the handler is statically known the compiler monomorphizes it away (Blood's static dispatch is still a vendor claim, but its compiler rules fit it: each `provide` appears to be resolved at compile time (Inferred, medium), and a closure stored as a value can't use services; its layers never resume a continuation, [Blood effects](./languages/blood/effects.md#how-dispatch-works)); otherwise it is dynamic (needed by the verifier's search and by distributed closures).

```
main  = run(app) with static { S3Live }   // zero-cost
check = run(app) with { S3Model }          // interpreted by search and prover
```

### 7.5 Runtime

Fibers, interruption, scopes and finalizers are runtime effects (`Fiber`, `Scope`, `Par`). Whether the verifier models concurrency (interleavings) or treats `Par` as opaque is [open question 12](#open-question-12-concurrency-in-the-verifier).

---

## 8. Stages

*Leaning.*

### 8.1 Three stages

| Stage | Runs | Examples |
| --- | --- | --- |
| `comptime` | In the compiler, hermetic (Zig, Ship) | Type computation, derivation, macros, DOM attribute tables |
| `deploy` | During plan/apply | Construction: declaring resources, building closures |
| `runtime` | On Lambda, Workers, containers, browsers | The shipped closures |

```
let photos = S3.Bucket("photos")                // deploy
let thumb = Lambda.Function("thumb", fn (k: Key) =>
  S3.get(photos, k)                             // runtime code capturing a deploy value
)
```

Underneath, a runtime closure is a quote and a captured deploy value is a splice (Scala 3):

```
Lambda.Function("thumb", '{ fn (k: Key) => S3.get(${photos}, k) })
```

Whether users write the quotes or the compiler infers them is [open question 13](#open-question-13-implicit-or-explicit-stages).

### 8.2 Closure serialization

A `code` value is `(body hash, captures)`. Shipping a closure to a runtime is sending its hash and encoded captures; the runtime fetches missing hashes (Unison). Consequences:

- **Captures are bindings.** `${photos}` becomes the bucket's identity in the function's environment.
- **The closure hash is the code identity.** Deploy diffing compares hashes; no bundler heuristics.
- **The kind system forbids leaking credentials.** A `cap` cannot be captured:

  ```
  let bad = fn () => ${awsCredentials}.sign(req)
  //  ✗ cap captured into a shipped closure — capture the resource, get an IAM grant instead
  ```

### 8.3 Reflection

*Open ([open question 2](#open-question-2-reflection)).* The requirement is **total reflection at runtime**: every value and every closure (including its syntax tree, which the content hash already carries) can be inspected.

The conflict: if code can observe syntax, extensionally equal functions become distinguishable, so the prover cannot rewrite freely and parametricity (free theorems) is lost.

```
let f = fn x => x + 0
let g = fn x => x
f == g                        // extensionally true; the prover rewrites f to g
reflect(f) == reflect(g)      // false: different trees, different hashes
```

Leaning: **total but tracked** — everything is reflectable, but reflection is an effect, so pure code stays parametric and rewritable:

```
fn describe(f: code) -> Syntax needs { Reflect }
```

Closure serialization does not need `Reflect` (it treats the body as an opaque hash).

---

## 9. Proofs and verdicts

*Leaning.*

### 9.1 Laws

Laws are declarations (Bend 2), checked on every edit. Proofs are ordinary definitions, tactic scripts, or omitted when automation succeeds.

```
law withdraw_keeps_balance(b: Balance, a: Nat where a <= b): withdraw(b, a) + a == b
// no proof given → SMT; verdict Proved (smt) or Unknown with the reason
```

### 9.2 Trust

- Kernel-checked proofs: fully trusted given the kernel.
- SMT-discharged obligations: trusted with the solver recorded in the verdict; optionally reconstructed into kernel proofs ([open question 4](#open-question-4-smt-trust)).
- `extern` contracts: assumed, property-tested against the real implementation, and shown as assumptions in every verdict that depends on them.

### 9.3 Caching and early cutoff

Proofs are cached by hash (Unison, Ship). A definition's signature, including its contract, has its own hash (Ship's `def_sig_hash`). Editing a body re-proves that body against its contract; proofs of callers depend only on the signature hash and stay cached. This is modular verification falling out of the hash ladder.

---

## 10. Verification engines

*Leaning.* The same definitions feed every engine; no engine reimplements the language.

| Engine | Input | Output |
| --- | --- | --- |
| Interpreter / search | Kernel terms with dynamic handlers | `Checked` within bounds, or a counterexample trace |
| Walk | Same, seeded | `Sampled`, or a trace |
| Prover | Kernel terms → SMT-LIB + library lemmas | `Proved`, or `Unknown` with the failing obligation |
| Kernel | Proof terms | Accept / reject |

Handlers make the search's world explicit: `FixedClock`, simulated services, and fault injection (Blood's std ships these as layers, including a simulated disk with crash-cut sweeps and seeded deterministic fibers; [Blood effects](./languages/blood/effects.md#fault-injection-real)). Alchemy's reconciler doctrine becomes a checkable law:

```
law reconcile_converges(p: BucketProps):
  forall fault in faults(S3):
    run(reconcile(p) then reconcile(p)) with { S3Sim.failAt(fault), FixedClock(0) }
      ensures converged(p)
```

Domain proof strategies from `prove.rs` (own, relations, whole, each, across, tally, settled, kinds, decisions) become library lemmas and tactics over general induction.

---

## 11. Libraries on the core

These are libraries over the core plus syntax extension, not built-in language features ([open question 15](#open-question-15-native-constructs-or-libraries)).

### 11.1 Infrastructure

A resource type is a value of a record of lifecycle functions over `data` props and attributes:

```
resource Bucket {
  props { name: BucketName?, tags: Map<Text, Text> }
  attrs { name: BucketName, arn: Arn }
  diff(olds, news) -> Diff = ...
  read(id, attrs?) -> Attrs? needs { S3 } = ...
  reconcile(id, news, attrs?, olds?) -> Attrs needs { S3 } fails { ... } = ...
  delete(id, attrs) -> Unit needs { S3 } = ...
}
```

- **Logical ID** is the definition's stable `@id` (§13); **instance changes** follow content hashes.
- **Outputs** (attributes known only after deploy) are deploy-stage values. Whether they are staged values or inverse values (`~Arn`, Vine) is part of [open question 1](#open-question-1-interaction-nets).
- **Reconcile laws** (convergence, idempotent delete) are stated once in the library and proved or checked per provider.

### 11.2 IAM from effect rows

A capability is an effect operation; its resource arguments are refined. The policy of a runtime closure is computed from its effect row:

```
fn thumbnail(k: Text where startsWith(k, "uploads/")) -> Unit
  needs { S3.GetObject(Photos, k), S3.PutObject(Thumbs, "t/" ++ k) }

// derived:
//   s3:GetObject  arn:aws:s3:::photos/uploads/*
//   s3:PutObject  arn:aws:s3:::thumbs/t/uploads/*
```

**The guarantee, stated precisely:** the derived policy is the least IAM policy (in IAM's own pattern language) that covers every request the program's types permit. It cannot be the exact set of requests, which depends on runtime values. Unrefined arguments widen to `*`, and the compiler reports each widening; refining the argument type tightens the policy. Policies are `data`, so diff gates can reject widenings (§13.3).

Open: how IAM's condition keys, resource-based policies, and cross-account trust map onto rows ([open question 16](#open-question-16-iam-model)).

### 11.3 Domain

```
aggregate Account {
  state { balance: Balance, frozen: Bool }
  initial = { balance: 0, frozen: false }

  decide Withdraw(amt: Nat) -> [Withdrawn] fails { Frozen, Insufficient } =
    if frozen { fail Frozen }
    else if amt > balance { fail Insufficient }
    else { [Withdrawn(amt)] }

  evolve Withdrawn(a) = { self with balance = balance - a }   // obligation: a <= balance

  invariant balance >= 0
}
```

`decide`/`evolve` are pure by type; the invariant is a type on `state`, so `evolve` cannot compile unless it preserves it (or the obligation is reported). Sagas, policies, views, projections and decisions follow `@alchemy.run/domain` and Ship's `Std.Domain`. One invariant compiles to a proof obligation, a runtime check at decode boundaries, and (where a database is used) a constraint.

### 11.4 Typed DOM

The element's type is its exact tree; the HTML content model is a type-level relation:

```
let card = <ul class="list"><li>{name}</li></ul>
// card : Html<"ul", { class: "list" }, [Html<"li", {}, [Text]>]>

<ul><div/></ul>     // ✗ no proof of Permits<"ul", "div">
<a hrefx="/">        // ✗ unknown attribute for "a"
```

Attribute and content-model tables are generated at `comptime` from the HTML specification's data. Event handlers are closures with a `Dom` effect; the frontend runtime is a JS handler. Whether `Html` types are exposed in full or abbreviated by default (they get large) is part of [open question 17](#open-question-17-typed-dom-ergonomics).

### 11.5 Dataframes and other DSLs

```
let df: Frame<n, { name: Text, age: Nat }> = Csv.read(file)?
let adults = df[df.age >= 18]        // Frame<m, {name, age}> with m <= n
let names  = adults["name"]          // Column<m, Text>
df["agee"]                           // ✗ no such column
df[0..k]                             // obligation k <= n
```

Column labels are literal types; row counts are indices; slicing bounds are obligations. Surface syntax (`df[expr]`) comes from the syntax-extension mechanism ([open question 15](#open-question-15-native-constructs-or-libraries)).

---

## 12. Memory model

*Open.* The semantics is pure; the question is how it runs fast on LLVM and JS.

| Option | Source | For | Against |
| --- | --- | --- | --- |
| Reference counting with in-place reuse (FBIP / Perceus) | Lean 4, Koka | Well understood; sharing is free; uniqueness invisible to semantics | RC traffic; cycles impossible in pure data but closures need care |
| Mode axes (locality, linearity, uniqueness) | Ship | Precise control; zero-allocation guarantees testable | More annotations surface to users |
| Value semantics + lexical ownership | Blood | No GC; borrowed, `mut` and `move` parameters; arenas as a provided service freed at block exit | Reference counts remain for recursive enums, closure environments and `Shared<T>`; explicit `.clone()` where sharing is needed; reconstructed from the public prebuilt compiler, std source and app code, the compiler source is private ([Blood memory](./languages/blood/memory.md)) |
| Affine values, RC for shared `Data` | Bend 2 | Simple | Affine closures and arrays can't be shared |
| Linear-by-default ownership, proved allocator | Rattle | No GC and no RC in the language (`std` ships `Rc`/`Arc`); leaks are not ruled out ([Rattle memory](./languages/rattle/memory.md)) | Borrow annotations; Rust-like surface |
| Interaction nets | Vine/HVM | No GC, implicit parallelism, optimal sharing | See [open question 1](#open-question-1-interaction-nets) |
| Per-request arena, persistent state outside the heap | Ur/Web | No GC and no RC; heap reset per request, close to Lambda and Worker invocations | Nothing in memory may outlive a request; long-lived state is a database round trip ([Ur/Web memory](./languages/urweb/memory.md#19-takeaways-as-options)) |

Leaning: Perceus-style RC with Ship-style *optional* mode annotations for code that must guarantee zero allocation. Blood's compiler binary and standard library source are now public; see [Blood memory](./languages/blood/memory.md) and [perspectives/memory.md](./perspectives/memory.md), which supersede this table.

---

## 13. Codebase: store, identity, gates

*Leaning.*

### 13.1 Identity

Every definition has a stable `@id` and a ladder of hashes (Ship):

| Hash | Covers | Used for |
| --- | --- | --- |
| `content_hash` | Canonical tree, without docs and names | Renames and doc edits hit caches |
| `sig_hash` | Signature including contract | Early cutoff for typechecking **and proofs** |
| `closure_hash` | Transitive closure including comptime reads | Evaluation, test and deploy identity |

Mapping to Alchemy: `@id` ≈ Logical ID, `content_hash`/`closure_hash` ≈ what diff compares.

### 13.2 Where code lives

*Open ([open question 18](#open-question-18-where-code-lives)).* Leaning toward: the store is the source of truth; a checkout projects editable files; saving re-ingests a file into definitions; git mirrors topics for GitHub review. Editors and AI agents keep working on files.

### 13.3 Gates

Policies over structural diffs (Ship), extended to infrastructure semantics:

```
gate @live reject (!removed (resource _ :stateful))   ; no data loss without an exempt topic
gate @live reject (!widened (iam _))                   ; any privilege widening needs review
gate @live reject (!changed (law _) _)                 ; changing a proved law needs sign-off
```

---

## 14. Compilation and interop

*Leaning.*

| Target | Used for | Route |
| --- | --- | --- |
| Native | Lambda (custom runtime), containers, CLI | LLVM |
| Wasm | Cloudflare Workers | LLVM wasm target |
| JavaScript | Frontend DOM, and any JS-only host | Dedicated backend |

Proof facts and refinements feed LLVM to remove bounds, overflow and tag checks (Blood, Ship; Blood discharges integer bounds and overflow with what looks like a difference-constraint solver, not SMT, and keeps unproved checks as traps, [Blood type-system](./languages/blood/type-system.md#how-checks-are-discharged-inferred)).

**Calling TypeScript / effect:**

```
extern "npm:@libsql/client" fn execute(q: Text) -> Rows needs { Net }
  ensures length(result) >= 0       // assumed; property-tested; visible in verdicts
```

Arguments and results cross as `data` through derived codecs. Whether verified modules may call `extern` directly or only through injected handlers is [open question 19](#open-question-19-trust-boundary).

**Being called from TypeScript:** generate `.d.ts` and an ESM wrapper, so existing Alchemy stacks can import modules written in the language. Adoption must be incremental.

---

## 15. First slice

*Leaning.* Domain models first: events, commands, aggregates, `decide`/`evolve`, invariants, sagas. They compile to the existing `@alchemy.run/domain` runtime and are verified natively. This is where the porting pain is, and its surface is bounded. Resources, bindings and stages come second; DOM and dataframes after.

---

## 16. Open questions

### Open question 1: Interaction nets

**Should interaction nets (interaction combinators) be the language's reference semantics, a backend, a library, or nothing?** Not settled; Sam is not convinced they should be abandoned.

For:

- **Implicit parallelism.** Strong confluence means every redex can reduce in parallel without the programmer writing parallel code. Our heaviest workloads (explicit-state search, proof checking, kernel normalization) are pure and parallel.
- **No GC, affine by construction.** Duplication and erasure are explicit agents (erasers drop values, so nets are affine, not linear). A linear `cap` would still need types that refuse copy and drop, as Vine does for its linear `IO`. Gives a memory model without RC or GC.
- **Optimal sharing.** Avoids duplicated work under lambdas, which matters for evaluating proofs by normalization (definitional equality checks).
- **Inverse types match Alchemy Outputs.** A resource attribute is consumed before it exists and supplied by the deploy; cycles currently need `precreate`. In a net, a later-supplied value flowing to earlier consumers is primitive (Vine's `~T`, `sub_min`). This might model Outputs and circular bindings more directly than staged values.
- **Determinism.** Reduction order cannot change results, which aligns with "the meaning is the specification".

Against (or unknown):

- **Bend moved off HVM, for speed.** Victor Taelin: "I could not make them as fast as lower-order variants on everyday hardware"; "the graph overhead prevents us from compiling to maximally efficient assembly"; "bend2 is basically inets without the overhead". The BendRT paper: it "keeps the goals and drops the mechanism … Lost is optimal reduction of shared redexes". Bend 2 gets parallelism from static single-ownership (affine kinds) instead of a net runtime. Nets are **not** abandoned at HOC: HVM4/HVM5 continue for workloads that need β-optimality (e.g. SupGen program search). See [bend2.md](./languages/bend2/runtime.md).
- **Measured cost.** Vine's docs report ~63M interactions/s; our estimate from its `stream_primes` example is roughly 50–100× slower than native per core (unverified estimate, see [vine.md](./languages/vine/overview.md)).
- **SMT translation.** The prover needs a term semantics. Nets would need a sound correspondence with the λ-calculus kernel (true for interaction-combinator encodings of λ-terms, with known caveats about duplicating duplicators).
- **LLVM and JS backends.** Compiling nets to efficient native code and to JS DOM code is unproven at our scale; single-threaded performance and cost-model predictability lag strict evaluation.
- **IO ordering and effects.** Vine uses extrinsics; algebraic effect handlers with continuations over nets need design work.
- **Debuggability** and stack traces.

Possible positions:

```
A. Reference semantics:  kernel terms ≡ nets; every backend must agree with net reduction
B. Execution backend:    λ-kernel is the reference; a net backend runs pure, total code
                         (search, proof checking, batch workloads) in parallel
C. Dataflow library:     inverse/expectation values for deploy-time Outputs and cycles,
                         without nets underneath
D. None
```

Research so far (2026-12-20): Bend's history points to **B** for workloads that need optimal sharing, with ownership-based parallelism (no nets) as the default execution model. Vine's inverse `~T` supports **C** without nets: a filled-exactly-once value models deploy-time Outputs, and a circular binding with no stub is exactly Vine's "vicious circle" (deadlocked net), which `precreate` breaks. Position A looks unlikely. Still open.

What would settle it: (1) ~~why Bend 2 dropped HVM~~ answered above; (2) a prototype that runs our explicit-state search over a net backend and compares throughput with the current Rust engine; (3) a sketch of Outputs/cycles as inverse values vs staged values on a real Alchemy stack with a circular binding.

### Open question 2: Reflection

Unrestricted (lose free theorems and free rewriting), tracked by a `Reflect` effect (leaning), or only quoted code (Scala). See §8.3.

### Open question 3: Non-termination

`Div` as an effect (Koka), `partial` making a definition opaque to the logic (Lean), or Lean's newer `partial_fixpoint`, which keeps a non-terminating definition's equations usable in proofs when it is monotone in an order (e.g. `Option`)? Does the explicit search refuse anything carrying `Div`?

```
total fn evolve(s: State, e: Event) -> State = ...
fn serve(reqs: Stream<Req>) -> Never needs { Div, Http } = ...      // effect
partial fn serve(reqs: Stream<Req>) -> Never needs { Http } = ...    // marker
```

### Open question 4: SMT trust

Accept SMT results as trusted (recorded in the verdict), reconstruct proofs into the kernel (slower, fully trusted), or both depending on a project setting? Lean's model is a candidate: each external decision (`native_decide`, `bv_decide`) adds one named axiom, and `#print axioms` lists everything a theorem rests on. A verdict could list its axioms the same way (SMT calls, `extern` contracts).

### Open question 5: Surface syntax

```
// TS-like
fn withdraw(b: Balance, amt: Nat where amt <= b): Balance => b - amt
// Lean/ML-like
def withdraw (b : Balance) (amt : Nat) (h : amt ≤ b) : Balance := b - amt
// Python-like (Bend)
def withdraw(b: Balance, amt: Nat{amt <= b}) -> Balance: return b - amt
```

Also: refinement notation (`where` vs `{x: T | p}`, which collides with union `|`), and effect notation (`needs`/`fails` vs `! {…}`).

### Open question 6: Unions in a dependent language

How do untagged unions interact with dependent types and narrowing? Overlapping members (`Int | Nat`), unions of refinements (`Int where p | Int where q` — is that `Int where p ∨ q`?), and whether unions are set-theoretic (CDuce/Elixir) or a sugar over tagged sums with automatic injection.

### Open question 7: Quotients and canonical forms

`Set` and `Map` must have one canonical form. Built-in canonical representations (sorted) with quotient semantics in the kernel, or quotient types exposed to users? Leaning canonical representatives: Lean's manual recommends them when one exists (no respect proofs, normalized computation), and Lean rejects quotients under nested inductives. `Int` in Lean is `ofNat n | negSucc n` for the same reason.

### Open question 8: Structural vs nominal types

Unison's split (`structural type` vs `unique type`). Default nominal (leaning) or structural? How do nominal types hash across edits (tied to `@id`)?

### Open question 9: Decimal

```
Decimal(scale: 2)   // fixed scale; result scale of each operator in the type
Decimal             // arbitrary scale; rounding explicit wherever lossy
Rational            // exact; Decimal = Rational with a finite-expansion refinement
```

### Open question 10: Floats in verified code

Allowed with SMT floating-point semantics (exact, slow), or confined to runtime-only modules with `Unknown` verdicts for code that touches them?

### Open question 11: Continuations

One-shot only (cheap on LLVM and JS) or multi-shot (needed for some search and backtracking handlers)? Could the verifier's search use multi-shot handlers while production code is restricted to one-shot?

### Open question 12: Concurrency in the verifier

```
fn place(o) -> Receipt needs { Payments } = ...           // sequential: verified
fn fanout(xs) -> Seq<R> needs { Par, Payments } = ...     // Par: verified by interleavings, or out of scope?
```

### Open question 13: Implicit or explicit stages

```
Lambda.Function("thumb", fn (k) => S3.get(photos, k))         // implicit: inferred stages
Lambda.Function("thumb", '{ fn (k) => S3.get(${photos}, k) })  // explicit quotes
```

Leaning implicit, with the explicit form as the model and shown on hover.

### Open question 14: Name

Unnamed.

### Open question 15: Native constructs or libraries

Are `aggregate`, `resource`, JSX and dataframe syntax built into the compiler, or libraries over Lean/Ship-style syntax extension (leaning)? Built-ins give better errors and tooling; libraries keep the core small and let users build their own DSLs with the same power.

### Open question 16: IAM model

How do condition keys, resource-based policies, service-linked roles, cross-account trust, and non-AWS permission systems (Cloudflare token permission groups, GCP IAM) map onto effect rows? Is "least policy expressible in the target's pattern language" the right guarantee for each provider?

### Open question 17: Typed DOM ergonomics

Exact literal tree types grow with the tree. Show abbreviated types by default? Allow widening to `Html<"ul">` at component boundaries? How do components (functions returning `Html<...>`) and dynamic children (lists of unknown length) appear in types?

### Open question 18: Where code lives

```
A: files are the source of truth; the store is a derived cache
B: the store is the source of truth (Ship, Unison)
C: the store is the source of truth; a checkout projects editable files and re-ingests them (leaning)
```

Unknown: how Ship handles edits made outside its tools.

### Open question 19: Trust boundary

May verified modules call `extern` directly (contracts assumed, shown in verdicts), only through injected handlers, or not at all?

### Open question 20: Relationship to Ship

After a full reading ([ship.md](./languages/ship/overview.md)), the overlap is narrower than first thought. Ship is an ML-family language with GC, mutable fields and OxCaml-style modes; invariants are checked at run time and proved only for constant inputs; HTML components are typed as `Unit` plus a `Sink` effect, not as trees; `Std.Domain` is mostly prose. Its strong part is the codebase store: a `ship-serve` daemon owning one SQLite file, edits sent as S-expression batches with a `--why`, verified fail-closed merges, topics instead of branches. Ship has no public source or license. Remaining question: is the store design worth adopting closely (and how does it sync with git, which the book doesn't document), or only its ideas?

### Open question 21: Linearity

Which values are linear (used exactly once), affine (at most once), or unrestricted? Not decided; §5.1's "`cap` is linear" is only the narrowest option.

```
// A: only capabilities are linear; data is unrestricted, updated in place when unique (Lean/Koka RC)
fn sign(creds: AwsCredentials /* linear */, req: Request) -> Signed

// B: linear by default, explicit copy/borrow (Rattle; Blood is not linear by default: an unmarked type is affine, and `linear` is an opt-in kind for resources, [Blood memory](./languages/blood/memory.md#6-linearity-affinity-uniqueness-in-the-types))
fn total(xs: &List<Nat>) -> Nat

// C: a quantity on every binder (Bend 2: erased / once / reusable)
fn replicate(-A: Type, n: Nat, +x: A) -> List<A>
```

Linear-by-default gives in-place updates and parallelism without reference counting and forces resources to be consumed (though no studied language rules out every leak: see [perspectives/memory.md](./perspectives/memory.md)); it costs annotation burden and makes ordinary functional code (`map` with a reused function) harder, as Bend 2's affine closures show. Interacts with the memory model (§12), interaction nets ([open question 1](#open-question-1-interaction-nets): nets are affine by construction), and closure serialization (§8.2).

### Open question 22: Purely functional

Requirement 1.6.1 says purely functional. That is tentative: Rattle and Blood show linear/imperative surfaces with value semantics that still verify well (mutation of a uniquely owned value is observationally pure; Blood's prover covers integer bounds, overflow and `requires`/`ensures` inequalities only, [Blood type-system](./languages/blood/type-system.md#refinements-and-check-elision)). Is the surface purely functional (Lean, Bend), or imperative-looking over value semantics (Rattle, Blood, Vine's places)?

---

## 17. Decision log

| Date | Decision | Notes |
| --- | --- | --- |
| 2026-12-20 | Build our own language rather than run effect's real code in the verifier | Follows the porting/heap analysis; psychoscript considered and declined earlier |
| 2026-12-20 | Interaction nets kept open | Sam unconvinced they should be abandoned; see open question 1 |
| 2026-12-20 | Per-language deep dives written from full doc readings | Changed: Ship is further from our design than assumed; Unison needed stable names (strengthens `@id`, adds versioned durable types); Bend left HVM for speed; Lean favours canonical representatives over quotients |
