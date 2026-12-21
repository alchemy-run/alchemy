# Language design (draft 2)

The design as it stands on 2026-12-21, after the second design pass. Goals first, then the language section by section, then how Alchemy is built in it as library code.

Draft 1 modelled hosts and services as classes with constructors. Draft 2 replaces classes with functions and closures, reduces the stages to two (`Construct` and `Effect`), and moves closure serialization, bundling and policy inference out of the compiler and into libraries. The [decision log](#19-decision-log) records what was superseded.

**Conventions.** The language does not exist. Every snippet is a sketch that has never been compiled, and the syntax can change. Each section starts with its status:

- **Decided**: Sam chose it.
- **Proposed**: worked out in the design thread and used here; not yet confirmed.

Source files end in `.alch`, for now (**Decided**). Snippets are fenced as `ts` only so that they are highlighted.

Where the two mix, the section says which part is which. Background: [goals.md](./goals.md) (goals, claims to validate), [concepts.md](./concepts.md), [memory-concepts.md](./memory-concepts.md), and the research in [perspectives/](./perspectives/overview.md). Earlier notes are in [design.md](./design.md).

---

## 1. Goals

**Decided.**

> When AI can write arbitrarily complex programs, the argument for trading performance for syntax becomes weaker and weaker.

| # | Goal |
| --- | --- |
| 1 | One declarative language for a program and the infrastructure it runs on: code, effects, resources and bindings |
| 2 | Least-privilege policies inferred from types, not declared |
| 3 | Abstraction never loses or widens a permission |
| 4 | Closures are entry points: they can be serialized, shipped, and walked to find the code and resources they reach |
| 5 | Proof at the level of Lean and Bend 2, strong enough to build verified frameworks such as Alchemy Domain |
| 6 | Looks and feels like TypeScript |
| 7 | Performs like Rust: memory is modelled, no garbage collector, no manual memory management |
| 8 | Compiles to native code (LLVM) and to JavaScript, so it runs in the browser and drives the DOM |
| 9 | Literals and templates are exact; the program's values, types and syntax can be computed over |
| 10 | Purely functional; effects are values; colors are defined in user land |
| 11 | A type is a schema: data modelling, validation and transformation live in the type system |
| 12 | Notation is overloadable and extensible from libraries |
| 13 | The compiler knows nothing about clouds. `Effect`, `Construct`, closure serialization, bundling and policy inference are library code over general primitives |
| 14 | Syntax is extensible by libraries through keywords (SQL, Markdown, JSX) and through modifiers on declarations, and what either expands to is visible and typed |
| 15 | The browser is one more place code runs: a frontend calls its backend through a typed handle, each side ships only its own code, and the types stop backend code and secrets reaching the client |

---

## 2. Basics

### 2.1 Bindings and literals

**Proposed** (exact literals; `const` for locals; `let` for a local that will change).

```ts
const method = "GET"                     // : "GET"
const port = 8080                        // : 8080
const path = `/users/${id}/avatar`       // : `/users/${UserId}/avatar`
let count = 0                            // : number   (it will change, so it widens)
```

### 2.2 Functions

**Decided** (`func` declares a named function; `export` is a modifier on any declaration; anonymous functions are arrows; a function may be curried, and each stage may declare its own type parameters; a curried function is formatted with each stage on its own line). **Proposed** (the body follows `=>`; the name sits alone above the stages).

```ts
func double(n: number): number => n * 2

export func total(orders: Order[]): number =>
  orders
    ->filter(order => order.paid)
    ->map(order => order.amount)
    ->sum()

const triple = (n: number) => n * 3
```

`Order` is any struct with `paid: boolean` and `amount: number`. A declaration without `export` is private to its file.

A curried function has one line per stage. Each stage runs when it is called, which can be at a different time from the stage before it:

```ts
export func scale
  <Factor: number>(factor: Factor) =>
  <T: Scalable>(value: T) =>
    value->times(factor)
```

`Scalable` is any trait with a `times` method. `Factor` is fixed when `scale(2)` is called; `T` is chosen at each call of the function it returns.

A type can be passed as a value (§3.1):

```ts
func first<T>(items: T[]): T | None => …
func decode<T>(schema: Type<T>, input: Json): Result<T, DecodeError> => …
```

Bodies shown as `…` are elided. `None`, `Json`, `Result` and `DecodeError` are library types.

### 2.3 Blocks, `if` and `match` are expressions

**Decided** (ordinary `if`/`else` and `match`, used as expressions). **Proposed** (a block's last expression is its value, so there is no `return`).

```ts
struct Circle {
  radius: number
}

struct Square {
  side: number
}

func area(shape: Circle | Square): number =>
  match (shape) {
    Circle { radius } => 3.14159 * radius * radius
    Square { side } => side * side
  }

func describe(count: number): string => {
  const noun = if (count == 1) {
    "item"
  } else {
    "items"
  }
  `${count} ${noun}`
}
```

An arrow that returns a record wraps it in parentheses, as in TypeScript: `() => ({ x: 1 })`.

### 2.4 The pipe

**Decided.** `x->f(a)` means `f(x, a)` for any function in scope. It binds as tightly as the dot. The dot is for real members only. `|` is the union operator and nothing else. Because the pipe supplies the first argument, a library needs only the data-first form of a function.

```ts
const total = orders
  ->filter(order => order.paid)
  ->map(order => order.amount)
  ->sum()
```

### 2.5 Struct literals

**Decided** (`Access { … }` and `Access({ … })` are both valid).

```ts
Access { action: "s3:GetObject", resource: photos.arn, paths: ["/*"] }
Access({ action: "s3:GetObject", resource: photos.arn, paths: ["/*"] })
```

`Access` is defined in §16.3. A name followed by braces is also how a keyword block is written (§13); which one it is depends on what the name resolves to.

---

## 3. Types

### 3.1 Types are values

**Decided** (a type is a value; `Type<T>` is the type of the value that represents `T`; a function inspects a type with `match`). **Proposed** (the constructors of `Type`).

There are three different things, and the language has one namespace for them:

| | Example | Its type |
| --- | --- | --- |
| A value of the type | `Order { id: "o-1", total: 3 }` | `Order` |
| The value representing the type | `Order`, written where an expression is expected | `Type<Order>` |
| The type | `Order`, written where a type is expected | |

`Type<T>` has exactly one value, the representation of `T`. Plain `Type` means "the representation of some type". A result can therefore depend on the type passed in:

```ts
func decode<T>(schema: Type<T>, input: Json): Result<T, DecodeError> => …

const order <- decode(Order, input)      // order: Order
```

A type is data of this shape:

```ts
type Type =
  | Primitive { name: string }
  | Literal { value: string | number | boolean }
  | Template { parts: (string | Type)[] }
  | Singleton { value: Any }
  | Struct { name: string, fields: Record<string, Type> }
  | Applied { constructor: string, arguments: Type[] }
  | Function { parameters: Type[], result: Type }
  | Union { members: Type[] }
  | Refined { base: Type, where: Syntax }
```

A function takes one apart with `match`. A pattern names a type constructor and binds its arguments:

```ts
func elementOf<T>(type: Type<T>): Type =>
  match (type) {
    Array<item> => item
    _ => never
  }
```

TypeScript's conditional type `T extends X ? A : B` is this same `match`, written in a type position:

```ts
type Element<T> = match (T) {
  Array<item> => item
  _ => never
}
```

Code that runs while checking must be total and must not run effects. A type's representation exists at run time only where a program uses it as a value.

### 3.2 One notation, read by what is expected

**Proposed.** Where a type is expected, type notation applies. It stands for ordinary `Type` values.

```ts
type Method = "GET" | "PUT"

const methods: Type<Method> = Method

const wrong = "GET" | "PUT"            // error: `|` is not defined for two strings
```

### 3.3 Records, unions, intersections

**Decided** (`|`, `&`). **Proposed** (exactness, width).

```ts
type Point = { x: number, y: number }
type Method = "GET" | "PUT"
type Person = Named & Aged
```

`Named` and `Aged` are any two record types. A function that takes `{ name: string }` accepts wider records and keeps their other fields.

### 3.4 Dependent types and singleton types

**Proposed.** A type can mention a value. Every variable and field path has its own singleton type, written `typeof x`, whose only value is `x`.

```ts
const images <- S3.Bucket("Images", {})

// typeof images is a type with one value, `images`
// S3.PutObject<typeof images, "logo.png"> is a type that contains that value
```

`S3.Bucket` and `S3.PutObject` are defined in §16.

A type parameter bounded by a value type, such as `B: S3.Bucket`, stands for the singleton type of one bucket. Written where an expression is expected, `B` is that bucket, so `B.arn` is its `arn` field.

```ts
func replicate<A>(count: Nat, item: A): Vec<A, count> => …
func concat<A>(left: Vec<A, n>, right: Vec<A, m>): Vec<A, n + m> => …
```

`Nat` and `Vec` are library types.

### 3.5 Widening when a variable leaves scope

**Proposed.** When a type mentions a variable and the type is used outside that variable's scope, the checker replaces the variable's singleton type with its declared type. Variables still in scope stay exact.

```ts
type OrderId = `o-${string}`

const keyFor = (id: OrderId) => `eu/${id}.json`

// keyFor: (id: OrderId) => `eu/${typeof id}.json`
// result type, asked for from outside the arrow: `eu/${OrderId}.json`
```

This one rule decides how precise an inferred policy is (§10.2): what a closure captured stays exact, and what it is called with becomes the wildcard its type allows.

### 3.6 Refinements

**Proposed.** A type plus a condition. The predicate is an ordinary function, kept wherever the type is used as a value: `decode(Port, raw)` reads it off the type and runs it once, where data enters. The evidence that one value satisfies it is erased: a `Port` in compiled code is a bare number, never re-checked. A fixed decidable fragment (linear arithmetic, string literals and prefixes, set containment) is checked automatically; anything else needs a proof.

```ts
type Segment = string where !self.includes("/")
type Port = number where 1 <= self && self < 65536
type Range<T: Ord> = { start: T, end: T } where self.start <= self.end
```

A template type is a refinement whose predicate is a pattern. Put shape in the template and everything else in `where`: a pattern is data that `patternsOf` (§16.3) can read, and a `where` body is not.

```ts
type UserId = `u-${string}`                           // pattern: u-*
type UserId = string where self.startsWith("u-")      // the same values; whether the checker reduces this to the pattern is open
type UserId = `u-${string}` where self.length == 12   // pattern: u-*, length checked by decode
```

### 3.7 Structs

**Proposed.** `struct` is nominal: a name that can own invariants, trait instances and versions. `type` stays structural.

```ts
struct User {
  id: UserId
  email: string where isEmail(self)
  age?: number where 0 <= self && self < 150
}

const user = User { id, email: "sam@example.com" }
```

`isEmail` is a library predicate. An empty struct with type parameters, such as `struct Need<A: Access> {}`, has no run-time content and exists only to carry its parameters in a type (§16.3).

### 3.8 Layout

**Proposed.** What the checker knows never changes layout. Only the declared type does.

| Declared | Checker knows | Native layout |
| --- | --- | --- |
| `path: string` with a literal value | The exact string | A string |
| `method: "GET" \| "PUT"` | One of two values | A one-byte tag |
| `struct Target<P: string> { path: P }` | The exact string, as a parameter | Specialised per `P`; the field takes no space |
| `port: number where self < 65536` | The bound | A number |

---

## 4. Traits

### 4.1 Traits, instances and laws

**Decided** (higher-kinded types; laws are declared on traits and every instance answers for each law). **Proposed** (the syntax, coherence).

```ts
trait Semigroup<T> {
  func combine(self: T, that: T): T

  law associativity(a: T, b: T, c: T): a->combine(b)->combine(c) == a->combine(b->combine(c))
}

trait Monoid<T>: Semigroup<T> {
  func empty(): T

  law leftIdentity(a: T): empty()->combine(a) == a
  law rightIdentity(a: T): a->combine(empty()) == a
}
```

An instance either proves a law or records that it has not:

```ts
impl Monoid<string> {
  empty: () => ""
  combine: (self, that) => self + that

  proof associativity: by String.concatAssociative
  unproved leftIdentity
  unproved rightIdentity
}
```

`String.concatAssociative` stands for a library theorem. One instance per trait and type, program-wide. An instance lives with its trait or its type.

- An `unproved` law is recorded and can be listed across a program.
- A law is a function from inputs to an equation, so the compiler can generate a property test from an unproved one.
- A proved law is also a rewrite the compiler may apply.

### 4.2 Notation is a trait

**Decided** (overloading through traits). **Proposed** (the trait names).

| You write | Trait |
| --- | --- |
| `a + b`, `a * b` | `Add<A, B>`, `Mul<A, B>` |
| `a == b`, `a < b` | `Eq<A>`, `Ord<A>` |
| `a \| b`, `a & b` | `Or<A, B>`, `And<A, B>` |
| `xs[i]` | `Index<C, I>` |
| `f(x)` | `Call<F, Args>` |
| `const x <- e`, `<- e` | `Monad<M>`, and `Lift<From, To>` across two types |
| `throw e` | `Throw<M>` |
| `for (const x of xs)` | `Iterable<C>` |
| `"text"`, `42`, `` `a${b}` `` | `FromString<T>`, `FromNumber<T>`, `FromTemplate<T>` |

Notation traits such as `Add` declare no laws. Lawful traits such as `Monoid` are separate, so a type can support `+` without claiming associativity.

### 4.3 The category hierarchy

**Decided** (the standard hierarchy is built out: `Monad` extends `Applicative` extends `Functor`, with `pure` and `flatMap`; each carries its laws). **Proposed** (partial application of a type constructor; accumulation by subtyping).

```ts
trait Functor<F> {
  func map<A, B>(self: F<A>, f: (value: A) => B): F<B>

  law identity<A>(self: F<A>): self->map(value => value) == self
  law composition<A, B, C>(self: F<A>, f: (value: A) => B, g: (value: B) => C):
    self->map(f)->map(g) == self->map(value => g(f(value)))
}

trait Applicative<F>: Functor<F> {
  func pure<A>(value: A): F<A>
  func zip<A, B>(self: F<A>, that: F<B>): F<[A, B]>
}

trait Monad<F>: Applicative<F> {
  func flatMap<A, B>(self: F<A>, next: (value: A) => F<B>): F<B>

  law leftIdentity<A, B>(value: A, next: (value: A) => F<B>): pure(value)->flatMap(next) == next(value)
  law rightIdentity<A>(self: F<A>): self->flatMap(pure) == self
  law associativity<A, B, C>(self: F<A>, f: (value: A) => F<B>, g: (value: B) => F<C>):
    self->flatMap(f)->flatMap(g) == self->flatMap(value => f(value)->flatMap(g))
}

trait Foldable<F> {
  func fold<A, M: Monoid>(self: F<A>, f: (value: A) => M): M
}

trait Traversable<F>: Functor<F> & Foldable<F> {
  func traverse<G: Applicative, A, B>(self: F<A>, f: (value: A) => G<B>): G<F<B>>
}
```

The `Applicative` laws are omitted for length. Instances are given for partially applied types, where `_` marks the parameter the trait ranges over:

```ts
impl<E, N> Monad<Effect<_, E, N>> { … }
impl<E, D> Monad<Construct<_, E, D>> { … }
impl<E> Monad<Result<_, E>> { … }
impl Monad<Array> { … }
impl Traversable<Array> { … }
```

Instance bodies are elided; `Effect` and `Construct` are defined in §9 and §16. Errors and requirements accumulate by subtyping. `Effect` is covariant in its second and third parameters, so at each `flatMap` the checker picks the smallest `E` and `N` that fit both sides:

```ts
// first: Effect<Bytes, S3Error, S3.GetObject<B, Key>>
// next:  (image: Bytes) => Effect<void, Throttled, S3.PutObject<B, Thumb>>

first->flatMap(next)

// F = Effect<_, S3Error | Throttled, S3.GetObject<B, Key> | S3.PutObject<B, Thumb>>
```

`Throttled` is an error struct (§6); the S3 types are in §16. For `<-` the compiler builds the `flatMap` call itself and computes the unions directly. For a hand-written `flatMap` between values with different parameters, inference may need an annotation.

`zip` on `Effect` is sequential, so that it agrees with `flatMap` as the laws require. Concurrency belongs in a separate applicative (**Proposed**).

---

## 5. Sequencing with `<-`

### 5.1 Bind and eval

**Decided.** No `async`/`await`, no built-in effect type, and no keyword. A function whose body uses `<-` is a sequencing function, over any type with a `Monad` instance. `<-` has two positions and never sits next to `=`:

- **Bind**: `const name <- effect` runs the effect and names its result.
- **Eval**: `<- effect` runs the effect where an expression is expected: a statement whose result is unused, a branch's value, an argument, or a block's last line.

```ts
func processJob(queue: JobQueue, photos: PhotoStore): Effect<Receipt, JobError, never> => {
  const job <- queue.take()
  const url <- photos.put(job.key, move job.body)->retry(Schedule.recurs(3))
  Receipt { id: job.id, url }
}

const table = if (audit) {
  <- DynamoDB.Table("Audit", { key: "orderId" })
} else {
  None
}

const page = render(<- loadUser(id), <- loadTheme())
```

`JobQueue`, `PhotoStore`, `Receipt`, `JobError`, `loadUser`, `loadTheme` and `render` are placeholders; `retry` and `Schedule` are in §6.4; `DynamoDB.Table` is a resource (§16.2).

### 5.2 The rules

**Proposed.**

- A body with no `<-` and no `throw` is an ordinary function. What it evaluates to is returned as written.
- A body that uses `<-` has its final value wrapped by `pure`.
- `<-` belongs to the nearest enclosing function. A branch of an `if` is not a function, so a `<-` in a branch sequences in the function around it, and only when that branch is taken.
- Which type a body sequences over comes from its declared return type, or from its first `<-`.
- `<-` binds looser than calls and the pipe: `<- send(message)->retry(policy)` runs the whole piped effect.
- `<-` is one token. A comparison with a negative number needs a space: `a < -b`.
- Arguments that use `<-` are evaluated left to right.

### 5.3 What it desugars to

**Decided** (`Monad` with `pure` and `flatMap`). **Proposed** (`Lift`).

```ts
const image <- S3.getObject(bucket, key)
rest

// becomes
S3.getObject(bucket, key)->flatMap(image => rest)
```

When the operand's type differs from the body's, the compiler looks for a `Lift` instance and inserts it. If there is none, it is a type error.

```ts
trait Lift<From, To> {
  func lift<A, E, N>(from: From<A, E, N>): To<A, E, N>
}
```

A library draws a line between two kinds of code by which `Lift` instances it provides (§9.2).

### 5.4 Compilation

**Proposed, and required by the premise.** A `<-` function over `Effect` compiles to a state machine, not to a tree that is interpreted. As written, each `<-` is a `flatMap` with a closure; getting loops and long handlers down to state machines needs the compiler to inline `Monad` instances, or a library transform over syntax (§11).

---

## 6. Errors

### 6.1 `throw`

**Decided** (errors are first class; `throw` fails in the error channel of the surrounding `Effect` or `Construct`).

```ts
const lookup = (id: UserId) => {
  const name <- KV.get(names, `user/${id}`)
  if (name == None) {
    throw UnknownUser { id }
  }
  name
}

// lookup: (id: UserId) => Effect<string, UnknownUser, KV.Get<typeof names, `user/${UserId}`>>
```

`names` is a KV namespace and `KV.get` returns `string | None` (§16.8). `throw` is an expression of type `never`, so the code after it sees `name` narrowed to `string`, and it can be a branch's value.

**Proposed**: `throw e` means "fail with `e` in this body's type", through a `Throw` trait. A body with `throw` and no `<-` takes its type from the declared return type, and defaults to `Result<A, E>`. The error type of a function is the union of everything thrown or propagated and not caught.

### 6.2 Errors are structs; categories are traits

**Decided** (catch by name, and by trait so that a category is a trait). **Proposed** (the `Error` trait and its one method).

```ts
trait Error {
  func message(self): string
}

trait NotFound: Error {}

trait Retryable: Error {
  func retryAfter(self): Duration
}

struct UnknownUser {
  id: UserId
}

impl Error for UnknownUser {
  message: error => `no user ${error.id}`
}

impl NotFound for UnknownUser {}

struct Throttled {
  waitMs: number
}

impl Error for Throttled {
  message: error => `throttled for ${error.waitMs}ms`
}

impl Retryable for Throttled {
  retryAfter: error => Duration.millis(error.waitMs)
}

struct BadRequest {
  reason: string
}

impl Error for BadRequest {
  message: error => error.reason
}
```

`Duration` is a library type. `throw` requires its operand to implement `Error`.

### 6.3 Catching

**Decided** (there is no `try`/`catch` syntax; catching is a library function used with the pipe; `catch` takes what to match as a type argument; `catchIf` takes a predicate). **Proposed** (the `is` operator; leading type arguments).

```ts
func catchIf<A, E, N, E2: E, B, E3, N2>(
  self: Effect<A, E, N>,
  when: (error: E) => error is E2,
  handle: (error: E2) => Effect<B, E3, N2>,
): Effect<A | B, Exclude<E, E2> | E3, N | N2> => …

func catch<Caught, A, E, N, B, E2, N2>(
  self: Effect<A, E, N>,
  handle: (error: E & Caught) => Effect<B, E2, N2>,
): Effect<A | B, Exclude<E, Caught> | E2, N | N2> =>
  self->catchIf(error => error is Caught, handle)
```

`catchIf`'s body is elided; `Exclude` is a library type. `Caught` appears in a type position in the signature and as a value in `error is Caught`, which is what "types are values" allows.

```ts
func userOf(req: Request): Result<UserId, BadRequest> => …

func greet(id: UserId): Effect<string, UnknownUser | Throttled, never> => …

func respond(req: Request): Effect<Response, BadRequest | UnknownUser | Throttled, never> => {
  const id <- userOf(req)
  const text <- greet(id)
  Response.text(text)
}

export func fetch(req: Request): Effect<Response, never, never> =>
  respond(req)
    ->catch<BadRequest | UnknownUser>(error => succeed(Response.status(400, error.message())))
    ->catch<Retryable>(error => succeed(Response.retryLater(error.retryAfter())))
```

`userOf` and `greet` are shown by signature only. `Request`, `Response` and `succeed` are library names.

- **A union matches any of its members.**
- **A trait matches every member that implements it**, and the handler can call the trait's methods.
- **With no type argument, `Caught` is all of `E`.**
- `error is T` tests a type or a trait and narrows. It is resolved against the union at compile time, so the compiled code is a switch on the error's type.
- A predicate with an extra condition narrows what the handler sees but leaves the type in the channel:

```ts
->catchIf(error => error is Throttled && error.waitMs < 1000, handle)
```

A call may give its leading type arguments and infer the rest, which is why `Caught` is declared first.

A pipe applies to one expression. To catch across several statements they must be a function of their own, as `respond` is above.

### 6.4 Retry, repeat and timeout

**Decided** (library functions used with the pipe, not syntax, so users can add their own). **Proposed** (the signatures; `Schedule` is borrowed from Effect and not designed).

```ts
func retry<A, E, N>(self: Effect<A, E, N>, policy: Schedule<E>): Effect<A, E, N> => …
func repeat<A, E, N>(self: Effect<A, E, N>, policy: Schedule<A>): Effect<A, E, N> => …
func timeout<A, E, N>(self: Effect<A, E, N>, limit: Duration): Effect<A, E | TimedOut, N> => …

export func retryTransient<A, E, N>(self: Effect<A, E, N>, times: number): Effect<A, E, N> =>
  self->retry(
    Schedule.exponential(Duration.millis(100))
      ->upTo(times)
      ->while(error => error is Retryable),
  )

const text <- greet(id)->retryTransient(5)->timeout(Duration.seconds(2))
```

The first three bodies are elided; `TimedOut` is a library error. None of these change `N`, so how an effect is retried does not affect its inferred policy.

### 6.5 Stack traces

**Proposed.** The trace belongs to the failure, not to the error struct. Every `throw`, and every `<-` an error passes through, appends its source location, which the compiler knows as a constant.

```ts
struct Frame {
  func: string
  file: string
  line: number
}

struct Trace {
  frames: Frame[]
}
```

```
UnknownUser: no user u-42
  at lookup      KvNameStore.alch:6     throw
  at greet       LocalGreeter.alch:4    <-
  at fetch       ApiHandler.alch:9      <-
```

It costs one append per propagation step, it is the same on both targets, and a `Trace` is plain data that can cross a remote call. It shows the path the error took, not the full call stack at the throw. The handler given to `catch` may take the trace as a second parameter.

A typed `throw` is an expected failure. A defect, such as an index out of range, needs a separate path that is not in `E` (open, §18).

---

## 7. Ownership

### 7.1 Parameters

**Decided** (`mut`, `move`; no collector, no hidden counting). **Proposed** (markers required at the call site).

```ts
func total(cart: Cart): number => …                 // default: a read-only borrow for the call
func add(mut cart: Cart, item: Item): void => …     // updates the caller's value in place
func send(move message: Message): void => …         // ownership transfers

let cart = emptyCart()
add(mut cart, apple)
send(move draft)
```

`Cart`, `Item`, `Message`, `emptyCart`, `apple` and `draft` are placeholders.

### 7.2 Still pure

**Decided** (purely functional). **Proposed** (assignment as notation).

```ts
func add(mut cart: Cart, item: Item): void => …
// means (cart: Cart, item: Item) => Cart, with the result written back

func sorted(items: number[]): number[] => {
  let copy = items.clone()
  sort(mut copy)
  copy
}
```

Updating a value only you can see is not an effect. Updating something others can see (a shared cell, storage, the DOM) is an `Effect`.

### 7.3 Views and regions

**Decided** (a borrow can be stored; its lifetime is an ordinary value parameter). **Proposed** (the name `View`).

```ts
struct Lexer<r: Region> {
  src: View<string, r>
  pos: number
}

func next<r: Region>(mut self: Lexer<r>): View<string, r> | None => …
func first(items: Item[]): View<Item> => …           // region inferred
```

### 7.4 Sharing and must-use values

**Proposed.**

```ts
const config: Shared<Config> = share(loaded)        // reference counted, because the source says so

struct File: !Copy, !Discard {
  descriptor: number
}

func close(move file: File): Effect<void, IoError, never> => …
```

`Config`, `loaded` and `IoError` are placeholders.

### 7.5 With `<-`

**Proposed.**

```ts
const upload = photos.put(key, move body)            // the description owns body

func checkout(carts: Carts): Effect<Receipt, CartError, never> => {
  let cart <- carts.load()
  <- addItem(mut cart, apple)->retry(Schedule.recurs(3))     // written back when the step completes
  receipt(cart)
}

close(move file)->retry(Schedule.recurs(3))
// error: this effect consumes `file`, so it cannot run more than once
```

`Carts`, `CartError`, `addItem` and `receipt` are placeholders. A must-use value may cross a `<-` where the rest of the function runs once (`Effect`), and not where it runs many times (`Stream`).

### 7.6 On JavaScript

**Proposed.** `mut` is a real in-place update, safe because exclusivity was proved. `move`, borrows and regions compile to nothing. The host's collector frees memory.

---

## 8. Interfaces and functions

Draft 1 had classes with constructors here. There are none in draft 2.

### 8.1 An interface is the declaration; a function is the implementation

**Decided** (services are interfaces implemented by functions that return closures; a service reaches its user as an ordinary argument; there are no Layers and no `provide`; needs are explicit type parameters on the interface).

```ts
// Greeter.alch
type UserId = `u-${string}`

export interface NameStore<Lookup> {
  lookup(id: UserId): Effect<string, UnknownUser, Lookup>
}

export interface Greeter<N> {
  greet(id: UserId): Effect<string, UnknownUser, N>
}
```

```ts
// KvNameStore.alch
type GetName<K: KV.Namespace> = KV.Get<K, `user/${UserId}`>

export func KvNameStore<K: KV.Namespace>(names: K): NameStore<GetName<K>> => ({
  lookup: id => {
    const name <- KV.get(names, `user/${id}`)
    if (name == None) {
      throw UnknownUser { id }
    }
    name
  },
})
```

```ts
// LocalGreeter.alch
export func LocalGreeter<N>(names: NameStore<N>): Greeter<N> => ({
  greet: id => names.lookup(id)->map(name => `hello ${name}`),
})
```

`UnknownUser` is from §6.2; `KV` is in §16.8. Neither function sequences anything. They are pure functions from dependencies to an implementation. The declaration states its type parameters and types; the lambdas inside take theirs from the interface.

`LocalGreeter` is generic over `N`, so it cannot depend on what the need is. Whatever `names` needs becomes what the greeter needs.

### 8.2 Traits and interfaces

**Proposed.**

| | `trait` + `impl` | `interface` + a function |
| --- | --- | --- |
| Found by | The type | The argument that was passed |
| Decided | At compile time | Where the program is assembled |
| How many | One per type | Many, swappable |
| State, resources, dependencies | No | Yes, in the closures |
| Run-time cost | None | A value passed along |

The test: could two correct programs want different answers for the same type? If no, a trait. If yes, an interface.

### 8.3 Declarations state their type parameters

**Decided** (every declaration states its type parameters; a call may infer its type arguments or give them). **Proposed** (a declared need must be exactly what the body needs: declaring less is unsound and declaring more would widen the policy, so both are errors).

```ts
export func Wide<K: KV.Namespace>(names: K): NameStore<GetName<K> | KV.Put<K, string>> => ({
  lookup: id => KV.get(names, `user/${id}`)->orFail(UnknownUser { id }),
})
// error: `lookup` declares KV.Put<K, string> but never needs it
```

`orFail` is a library function that turns `None` into a failure.

---

## 9. Two phases: `Construct` and `Effect`

### 9.1 What each is

**Decided** (two types, both defined in a library: `Construct` for what runs at plan and deploy, `Effect` for what runs in the deployed host; an `Effect` may be run inside a `Construct`; a value crosses from one to the other only by being captured in a closure, and a captured value must be serializable). **Proposed** (the parameter lists).

| Type | Runs | Parameters |
| --- | --- | --- |
| `Construct<A, E, D>` | At plan and deploy. Declares resources, places hosts, builds closures. | Value, errors, what the deployer needs |
| `Effect<A, E, N>` | In the deployed host, per event. Also inside a `Construct`, at deploy. | Value, errors, what the host needs |

Draft 1's `Static` and `Output` stages are gone as stages. A value known only after deploy is an `Output<T>` placeholder inside resource props (§16.1).

### 9.2 Where the line is

**Proposed.** Three rules, none of them built into the compiler:

- A body's type comes from its `<-` (§5.2), so each arrow is in one phase.
- The library provides `Lift<Effect, Construct>` and no `Lift<Construct, Effect>`. An `Effect` can run at deploy; a resource cannot be declared at run time.
- A function created in a `Construct` body and called in the host crosses the line as a value. The host function that receives it (§16.4) reads its syntax and its captured variables and never calls it.

### 9.3 One program, with what is inferred

```ts
type OrderId = `o-${string}`

struct Order {
  id: OrderId
  total: number
}

struct Limits {
  maxTotal: number
}

struct TooLarge {
  total: number
}

impl Error for TooLarge {
  message: error => `total ${error.total} is over the limit`
}

func loadLimits(url: string): Effect<Limits, HttpError, never> => …

export func SaveReceipt<Prefix: string>(prefix: Prefix, limitsUrl: string) => {
  const receipts <- S3.Bucket("Receipts", {})
  const limits <- loadLimits(limitsUrl)
  <- Lambda.Function("save", (order: Order) => {
    if (order.total > limits.maxTotal) {
      throw TooLarge { total: order.total }
    }
    <- S3.putObject(receipts, `${prefix}/${order.id}.json`, encode(order))
  })
}
```

`loadLimits` is shown by signature only; `HttpError` is a library error; `encode` turns a `Portable` value into `Bytes`; `S3` and `Lambda.Function` are in §16.

```ts
// outer body: its first `<-` is applied to a Construct, so the body is a Construct
const receipts <- S3.Bucket("Receipts", {})    // receipts: S3.Bucket, with its own type `typeof receipts`
const limits <- loadLimits(limitsUrl)          // limits: Limits; an Effect run at deploy

// inner body: its `<-` and `throw` are in an Effect
(order: Order) => { … }
//   type:     (order: Order) => Effect<void, TooLarge | S3Error,
//                                      S3.PutObject<typeof receipts, `${Prefix}/${typeof order.id}.json`>>
//   captures: { receipts, prefix, limits }

// at Lambda.Function: In = Order, Out = void, E = TooLarge | S3Error
//   N = S3.PutObject<typeof receipts, `${Prefix}/${OrderId}.json`>     (order widened, captures kept)

// SaveReceipt: (prefix: Prefix, limitsUrl: string) =>
//   Construct<Lambda.Handle<Order, void, TooLarge | S3Error>, HttpError, never>
```

The handle's type has no `N` in it. The need mentions `typeof receipts`, a local, so it is used up at `Lambda.Function` and cannot appear in `SaveReceipt`'s result. Needs on a private resource are therefore discharged in the scope that declares it, as a consequence of ordinary scoping.

### 9.4 What the line rejects

```ts
(order: Order) => {
  const extra <- S3.Bucket(`orders-${order.id}`, {})
}
// error: S3.Bucket(…) is a Construct, and this body is an Effect body

const cache <- Cache.open()
<- Lambda.Function("save", (order: Order) => {
  <- cache.get(order.id)
})
// error: the handler captures `cache: Cache`, which cannot be serialized
```

`Cache` stands for any in-memory value.

### 9.5 State that lives in the host

**Decided** (a Durable Object is a function that returns a per-instance function that returns the implementation, as in Alchemy today). **Proposed** (a Worker takes the same shape for once-per-isolate setup).

```ts
export func R2Album
  <B: R2.Bucket>(photos: B) =>
  (state: DurableObject.State): Effect<Album<SaveFile<B>, ListFiles<B>>, never, never> => {
    const saved <- state.storage.get("title")
    const title = if (saved == None) {
      state.name
    } else {
      saved
    }
    ({
      add: (file, bytes) => R2.put(photos, `${state.name}/${file}`, bytes),
      list: () => R2.list(photos, `${state.name}/`),
      title: () => succeed(title),
    })
  }
```

`Album`, `SaveFile`, `ListFiles`, `R2` and `DurableObject.State` are in §16.8. Each line is one stage:

- `R2Album(photos)` runs in a `Construct`, at deploy. `photos` is captured as data.
- `(state) => …` runs in the host, once per object instance. `title` is read once and held in memory there, so it never needs to be serializable.
- `add`, `list` and `title` run per call.

### 9.6 Conditional and private resources

**Decided** (ordinary `if`/`else`; the `<-` goes on the resource, not on the `if`).

```ts
export func AuditedSave<B: S3.Bucket, Audit: boolean>(bucket: B, audit: Audit) => {
  const table = if (audit) {
    <- DynamoDB.Table("Audit", { key: "orderId" })
  } else {
    None
  }

  <- Lambda.Function("save", (order: Order) => {
    <- S3.putObject(bucket, `orders/${order.id}.json`, encode(order))
    if (table != None) {
      <- DynamoDB.putItem(table, { orderId: order.id, total: order.total })
    }
  })
}
```

`DynamoDB.putItem` has need `DynamoDB.PutItem<T>` for its table.

**Proposed**: a branch on a value whose type is a literal has a dependent type. `table` has type `Audit extends true ? DynamoDB.Table : None`, not the plain union. At `AuditedSave(images, false)` that is `None`, the `putItem` branch is unreachable, and its need is `never`: no table is created and the policy has no DynamoDB statement. Without this rule the policy would name a table that does not exist.

---

## 10. Closures

### 10.1 A function value is its syntax plus its scope

**Proposed.** Every function value has two readable fields:

- `syntax`: the tree of the arrow as written, with names resolved and a type on every node (§11.1).
- `scope`: a record of the outer variables it uses, with their current values.

```ts
func Save
  <B: S3.Bucket, P: string>(bucket: B, prefix: P) =>
  (order: Order) =>
    S3.putObject(bucket, keyOf(prefix, order.id), show(order.total))

func keyOf<P: string, I: OrderId>(prefix: P, id: I): `${P}/${I}.json` => `${prefix}/${id}.json`

const images <- S3.Bucket("Images", {})
const save = Save(images, "eu")
```

`show` turns a number into a string. Running `Save(images, "eu")` evaluates down to the inner arrow and stops, because nobody has called it:

```ts
save.scope = { bucket: images, prefix: "eu" }

save.syntax = Arrow {
  parameters: ["order"],
  body: Call {
    callee: Global { declaration: S3.putObject },
    arguments: [
      Captured { name: "bucket" },
      Call {
        callee: Global { declaration: keyOf },
        arguments: [Captured { name: "prefix" }, Field { object: Local { name: "order" }, name: "id" }],
      },
      Call {
        callee: Global { declaration: show },
        arguments: [Field { object: Local { name: "order" }, name: "total" }],
      },
    ],
  },
}
```

Spans and node types are left out of this listing. Closure serialization, tree-shaking and bundling are library functions over these two fields (§16.5).

### 10.2 How a function's type comes to carry what it needs

**Proposed.** Each line is one expression, its type, and the rule that gave it. Nothing here is special to permissions.

```ts
// inside the inner arrow of Save
bucket                         : B                                  // parameter
prefix                         : P                                  // parameter
order.id                       : typeof order.id                    // a path has its own singleton type
keyOf(prefix, order.id)        : `${P}/${typeof order.id}.json`     // keyOf's signature, P := P, I := typeof order.id
S3.putObject(bucket, <key>, …) : Effect<void, S3Error, S3.PutObject<B, `${P}/${typeof order.id}.json`>>

// the inner arrow
(order: Order) => …            : (order: Order) => Effect<void, S3Error, S3.PutObject<B, `${P}/${typeof order.id}.json`>>

// the call
Save(images, "eu")             : (order: Order) => Effect<void, S3Error, S3.PutObject<typeof images, `eu/${typeof order.id}.json`>>
```

`keyOf` keeps the key precise only because its return type is a template. If it returned `string`, the key's type would be `string` and the policy would be `*`.

### 10.3 Reading the need out of the type

```ts
func needOf<In, A, E, N>(handler: (input: In) => Effect<A, E, N>): Type<N> => N

needOf(save)     // : Type<S3.PutObject<typeof images, `eu/o-${string}.json`>>
```

`N` is declared outside the arrow, so it cannot mention `order`. The widening rule (§3.5) replaces `typeof order.id` with `OrderId`. `images` is still in scope, so it stays exact. `needOf` uses `N` as a value, so the caller passes its representation, which is this data:

```ts
Applied {
  constructor: "S3.PutObject",
  arguments: [
    Singleton { value: images },
    Template { parts: ["eu/o-", Primitive { name: "string" }, ".json"] },
  ],
}
```

That is the whole of "least privilege relative to the type": anything fixed in the lexical scope is exact, and anything that varies per call becomes the wildcard its refinement allows.

---

## 11. Reflection

### 11.1 Syntax is data

**Decided** (a declaration's syntax tree is a value whose type is exact and literal; reflection derives new declarations and never changes an existing one). **Proposed** (the node set; reading it through `syntax` on a function value).

```ts
struct Span {
  file: string
  line: number
  column: number
}

struct Symbol {
  module: string
  name: string
}

struct Declaration {
  symbol: Symbol
  syntax: Syntax
}

type Syntax =
  | Constant { value: string | number | boolean, span: Span }
  | Local { name: string, span: Span }
  | Captured { name: string, type: Type, span: Span }
  | Global { declaration: Declaration, span: Span }
  | Field { object: Syntax, name: string, span: Span }
  | Call { callee: Syntax, arguments: Syntax[], span: Span }
  | Arrow { parameters: string[], body: Syntax, type: Type, span: Span }
```

This is the tree after the compiler's own rewrites, so `<-` appears as a `flatMap` call. Every node has a type; the listing shows it only where later sections use it. The full node set (records, templates, `match`, struct literals) is not written out.

### 11.2 Walking it

```ts
func children(syntax: Syntax): Syntax[] =>
  match (syntax) {
    Field { object } => [object]
    Call { callee, arguments } => [callee, ...arguments]
    Arrow { body } => [body]
    _ => []
  }

func globalsIn(syntax: Syntax): Declaration[] =>
  match (syntax) {
    Global { declaration } => [declaration]
    _ => children(syntax)->flatMap(globalsIn)
  }

func capturedIn(syntax: Syntax): Record<string, Type> =>
  match (syntax) {
    Captured { name, type } => { [name]: type }
    _ => children(syntax)->map(capturedIn)->mergeAll()
  }
```

`mergeAll` merges an array of records. These are ordinary functions.

### 11.3 Building it

**Proposed.** `quote(…)` builds a `Syntax` value from code, and `splice(…)` inserts one into it. A tree becomes a new declaration only by being exported as one.

```ts
const tree = double.syntax
const tracedTree = traced(tree)                    // a new tree; `tree` and `double` are unchanged
export const doubleTraced = splice(tracedTree)     // a new declaration, type-checked like hand-written code
```

`double` is from §2.2 and `traced` is any function from `Syntax` to `Syntax`. Bodies are therefore part of a declaration's public surface: a dependency that rewrites a body can break a program that reflects on it.

### 11.4 Source maps and symbols

**Decided** (source maps and symbol generation are supported). **Proposed** (how).

- Every node carries a `span`. The compiler keeps spans through its rewrites, so the `flatMap` a `<-` turns into carries the span of the `<-` line. A node built by reflection defaults to the span of the node it was derived from.
- Every declaration carries a `Symbol`. A generated name is derived from its parent, so the same source always produces the same names:

```ts
func Symbol.derive(parent: Symbol, label: string): Symbol =>
  Symbol { module: parent.module, name: `${parent.name}$${label}` }
```

- A printer returns text plus mappings, and two printed pieces combine by shifting the second piece's offsets. `Printed` is a `Monoid`:

```ts
struct Mapping {
  offset: number
  span: Span
  name: string | None
}

struct Printed {
  text: string
  mappings: Mapping[]
}

impl Monoid<Printed> {
  empty: () => Printed { text: "", mappings: [] }
  combine: (self, that) => Printed {
    text: self.text + that.text,
    mappings: [
      ...self.mappings,
      ...that.mappings->map(mapping => Mapping { ...mapping, offset: mapping.offset + self.text->length() }),
    ],
  }

  unproved associativity
  unproved leftIdentity
  unproved rightIdentity
}

func plain(text: string): Printed =>
  Printed { text, mappings: [] }

func marked(span: Span, name: string | None, text: string): Printed =>
  Printed { text, mappings: [Mapping { offset: 0, span, name }] }
```

`SourceMap.encode(mappings)` is a library function that writes the standard version 3 format. Error traces (§6.5) use spans directly and need no source map; the emitted map is for debuggers and for stack traces from defects. The native target needs the compiler's code generator to write debug information from the same spans.

### 11.5 What the compiler has to provide

- Keep the typed, resolved tree of each function and expose it as `syntax`.
- Record which outer variables each arrow uses and expose their values as `scope`.
- Represent types as `Type` values where a program uses them.
- Keep a `Span` on every node and a `Symbol` on every declaration.

Keeping `syntax` on every function is needed only in the program that runs a `Construct`. A shipped bundle does not need it unless it serializes functions itself.

---

## 12. Templates

**Decided** (the literal text is in the type).

```ts
const Research = Process("Research")`
  Answer one question using ${Grep} on ${Fast}.
`
// : Process<"Research", Template<["\n  Answer one question using ", " on ", ".\n"], [Grep, Fast]>>
```

`Process`, `Grep` and `Fast` are placeholders from Alchemy's AI library.

---

## 13. Keywords: syntax defined by libraries

### 13.1 A keyword is an imported name with a trait instance

**Decided** (syntax is extended by libraries through keywords; a keyword's output is part of the language and its type system; what it expands to is visible, with types; JSX is such a keyword and not built in; the block form is `name { … }`). **Proposed** (the trait, the hole rule, the limits).

```ts
struct Text {
  value: string
  span: Span
}

struct Hole {
  expression: Syntax
  span: Span
}

struct Template {
  parts: (Text | Hole)[]
}

struct Diagnostic {
  message: string
  span: Span
}

trait Keyword<K> {
  const holes: "braces" | "dollar"
  func expand(template: Template): Result<Syntax, Diagnostic[]>
}
```

A keyword is used in one of two forms. In both, the host language finds where the keyword's text ends and where its holes are, and parses each hole as a normal expression. Parsing a file never runs keyword code.

- **A tagged template**: `` name`…` ``, with `${…}` holes.
- **A block**: `name { … }`. The block runs to the matching brace; the host tracks brace depth and skips double-quoted strings. With `holes: "braces"` every `{…}` directly inside is a hole. With `holes: "dollar"` only `${…}` is, for languages where braces are part of the grammar.

### 13.2 A small keyword, complete

```ts
// Markdown.alch
export struct md {}

export struct Markdown {
  source: string
}

export struct Inserted {
  content: string
}

export struct Document {
  parts: (Markdown | Inserted)[]
}

func partOf(part: Text | Hole): Syntax =>
  match (part) {
    Text { value } => quote(Markdown { source: splice(Syntax.constant(value)) })
    Hole { expression } => quote(Inserted { content: show(splice(expression)) })
  }

impl Keyword<md> {
  holes: "dollar"
  expand: template =>
    ok(quote(Document { parts: splice(Syntax.array(template.parts->map(partOf))) }))
}
```

`Syntax.constant`, `Syntax.array` and `ok` are library functions.

```ts
import { md } from "./Markdown.alch"

const receipt = md`# Receipt ${order.id}
Total: ${order.total}`

// expands to
const receipt = Document { parts: [
  Markdown { source: "# Receipt " },
  Inserted { content: show(order.id) },
  Markdown { source: "\nTotal: " },
  Inserted { content: show(order.total) },
] }

// receipt: Document
```

The expansion is ordinary code. The editor can show it on demand, hover gives its type, and `syntax` on the enclosing function contains it.

### 13.3 A keyword that reads types: SQL

```ts
struct Shop {
  orders: Table<{ id: OrderId, total: number }>
}

const find = (id: OrderId) =>
  sql<Shop>`select id, total from orders where id = ${id}`

// expands to
const find = (id: OrderId) =>
  Query {
    text: "select id, total from orders where id = $1",
    parameters: [id as OrderId],
  } as Query<{ id: OrderId, total: number }, SqlError, SQL.Select<Shop, "orders">>
```

`Table`, `Query`, `SqlError` and `SQL.Select` are library names. A keyword that takes a type argument also receives `Type<Shop>` and matches on it to find tables and columns. Because the output is plain typed code:

- The row type is inferred.
- An unknown column is a `Diagnostic` at the column's span. A hole of the wrong type fails the normal check, at the hole.
- `SQL.Select<Shop, "orders">` is the effect's need, so a function that uses the query gets a policy for that table by the same inference as S3.

### 13.4 JSX

```ts
const Receipt = (order: Order) =>
  html {
    <section class="receipt">
      <h1>Receipt {order.id}</h1>
      <Total amount={order.total} />
    </section>
  }
```

`Total` is another component. What this expands to is up to whichever `html` was imported. One that builds a tree of nodes:

```ts
element("section", { class: "receipt" } as Elements["section"], [
  element("h1", {} as Elements["h1"], [text("Receipt "), text(show(order.id))]),
  Total({ amount: order.total }),
])
```

One in the style of Solid, which creates DOM nodes once and updates only what changes:

```ts
{
  const section = Dom.create("section")
  Dom.setAttribute(section, "class", "receipt")
  const heading = Dom.create("h1")
  Dom.append(heading, Dom.text("Receipt "))
  Dom.append(heading, Dom.bound(() => show(order.id)))
  Dom.append(section, heading)
  Dom.append(section, Total({ amount: order.total }))
  section
}
```

`element`, `text`, `Elements` and `Dom` belong to each keyword's package. A lowercase tag is checked against `Elements`, a struct mapping each tag to its props type. An uppercase tag is a function call. Inside a hole the code is the host language again, so nested markup opens a new block:

```ts
html {
  <ul>
    {items->map(item => html { <li>{item.name}</li> })}
  </ul>
}
```

### 13.5 Rules

**Proposed.**

- A keyword is imported, never global. The language server finds its implementation through the import.
- `expand` is a pure function run at compile time, with no file or network access. A SQL keyword reads its schema from a type in the code, not from a live database.
- The output is core syntax and is type-checked normally.
- Every output node carries a span into the original text.
- Generated names are derived symbols (§11.4), so a keyword cannot capture a user's variable.
- `name { … }` has the same outline as a struct literal. The parser reads both as a name followed by balanced braces and decides once imports are resolved, which reads a module's exported declarations and does not run its code.

Inside holes, completion, hover and rename work already. Inside the keyword's own text the editor knows only the diagnostics `expand` reports; highlighting, completion and formatting there need further optional trait methods that are not designed.

### 13.6 Modifiers on declarations

**Decided** (libraries can define their own modifiers for `func`, `struct`, `type` and the other declarations; `export` is the built-in one). **Proposed** (the trait; whether a modifier may replace what it is applied to).

A modifier is an imported name with a trait instance that takes the declaration as data and returns declarations. For this, `Declaration` (§11.1) becomes a union with one case per kind:

```ts
type Declaration =
  | FuncDeclaration { symbol: Symbol, syntax: Syntax, span: Span }
  | StructDeclaration { symbol: Symbol, fields: Record<string, Type>, span: Span }
  | TypeDeclaration { symbol: Symbol, type: Type, span: Span }

trait Modifier<M> {
  func apply(target: Declaration): Result<Declaration[], Diagnostic[]>
}
```

```ts
// Tracing.alch
export struct traced {}

func withSpan<A, E, N>(name: string, effect: Effect<A, E, N>): Effect<A, E, N> => …

impl Modifier<traced> {
  apply: target =>
    match (target) {
      FuncDeclaration { symbol, syntax: Arrow { parameters, body, type, span: arrowSpan }, span } => ok([
        FuncDeclaration {
          symbol,
          syntax: Arrow {
            parameters,
            body: quote(withSpan(splice(Syntax.constant(symbol.name)), splice(body))),
            type,
            span: arrowSpan,
          },
          span,
        },
      ])
      _ => fail([Diagnostic { message: "traced applies to a func that returns an Effect", span: target.span }])
    }
}
```

`withSpan` is shown by signature only; `fail` is the library function that builds a failed `Result`.

```ts
import { traced } from "./Tracing.alch"

export traced func greet(id: UserId): Effect<string, UnknownUser, never> =>
  names.lookup(id)->map(name => `hello ${name}`)

// expands to
export func greet(id: UserId): Effect<string, UnknownUser, never> =>
  withSpan("greet", names.lookup(id)->map(name => `hello ${name}`))
```

`names` is a `NameStore` (§8.1). The same form works on the other kinds: `portable struct Order { … }` would return the struct plus a derived `impl Portable<Order>`.

- Any names before `func`, `struct`, `type`, `interface` or `trait` are modifiers. They resolve through imports, and the parser does not run them.
- A modifier may take arguments, as in `retry(3) func …`, parsed as an ordinary call.
- Several modifiers apply nearest first: in `export traced cached func f`, `cached` runs, then `traced` on its output.
- The output is type-checked like hand-written code, carries spans, and can be shown by the editor. `apply` is pure and runs at compile time, with the same limits as a keyword's `expand`.

**Open, and it needs Sam's call**: reflection derives new declarations and never modifies one (§11.1), and `traced` replaces a body under the original name. Either a modifier is additive only (it returns its target untouched plus new declarations, so the example would produce `greet` and `greetTraced`), or it may replace its target provided the declared type stays the same. The example above assumes the second.

---

## 14. Data modelling

**Proposed.**

```ts
const user <- decode(User, json)                   // the type is the schema

type UserPatch = Partial<Omit<User, "id" | "createdAt">>

encode(Json, user)                                 // : string
encode(DynamoDB, user)                             // : Record<string, AttributeValue>

law roundTrip(user: User): decode(User, encode(Json, user)) == ok(user)

compatible(UserV1, User)                           // may every old reader still read new data?
```

`Partial`, `Omit`, `compatible` and `UserV1` are placeholders.

---

## 15. Proofs

**Proposed** (the proof language and the kernel are not designed).

```ts
theorem sum_append(xs: number[], ys: number[]): sum(xs.concat(ys)) == sum(xs) + sum(ys)

func fastSum(xs: number[]): number => {
  let total = 0
  for (let i = 0; i < xs.length; i = i + 1)
    invariant total == sum(xs.slice(0, i))
  {
    total = total + xs[i]
  }
  total
}

theorem fastSum_is_sum(xs: number[]): fastSum(xs) == sum(xs)
```

- Imperative code is rewritten to assignment-free functions before checking; a loop needs an invariant.
- The pattern: state laws about a simple definition, prove the fast one equal to it once.
- A small kernel re-checks every proof. Solvers, tactics and keywords are untrusted.
- `unproved` is allowed and recorded.
- Laws about `Effect` are about equality of effects. For plain data `==` is structural; for an `Effect` it has to mean "behaves the same when run", which is not yet defined.

---

## 16. Infrastructure as effects

Everything in this section is library code. The compiler knows nothing about clouds. All of it is **Proposed** unless marked.

### 16.1 The graph, `Construct` and `Effect`

```ts
// alchemy/Effect.alch
export struct Effect<A, E, N> {
  run: (host: Host) => Async<Exit<A, E>>
}
```

`Host`, `Async` and `Exit` are not designed. `N` is never used by `run`; it exists to be read from the type.

```ts
// alchemy/Graph.alch
export struct Output<T> {
  node: string
  name: string
}

export struct Node {
  kind: string
  id: string
  props: Json
}

export struct Graph {
  nodes: Node[]
}

export struct Construct<A, E, D> {
  run: (graph: Graph) => Effect<[A, Graph], E, D>
}

impl Lift<Effect, Construct> {
  lift: effect => Construct { run: graph => effect->map(value => [value, graph]) }
}

func declare(node: Node): Construct<Node, never, never> =>
  Construct { run: graph => succeed([node, Graph { nodes: [...graph.nodes, node] }]) }
```

`Construct` is a state monad over the graph, layered on `Effect`. The graph is threaded as a value: `App().run(Graph { nodes: [] })` returns it. Nothing is mutated behind the scenes.

An `Output<T>` stands for "this attribute of that node, known after it is deployed". It may appear anywhere inside `props`. The engine replaces each one with the real value before it deploys the node that holds it, and that is also how it knows the order.

### 16.2 Resources

**Decided** (a resource is declared by calling it with `<-`, as in `<- IAM.Role("…", { … })`; `declare` is not used in user code).

```ts
// alchemy/Resource.alch
type Outputs<Attributes> = {
  [Name in keyof Attributes]: Output<Attributes[Name]>
}

type Inputs<Props> = {
  [Name in keyof Props]: Props[Name] | Output<Props[Name]>
}

func outputsOf<Attributes>(node: string, attributes: Type<Attributes>): Outputs<Attributes> =>
  match (attributes) {
    Struct<_, fields> => fields->mapEntries((name, field) => Output { node, name })
  }

export func Resource
  <Props, Attributes>(kind: string, props: Type<Props>, attributes: Type<Attributes>) =>
  (id: string, given: Inputs<Props>): Construct<{ id: string } & Outputs<Attributes>, never, never> => {
    <- declare(Node { kind, id, props: Json.from(given) })
    ({ id, ...outputsOf(id, attributes) })
  }
```

`mapEntries` and `Json.from` (plain data to JSON, keeping any `Output` inside it) are library functions. `declare` is called in this one place.

```ts
// AWS/S3.alch
struct BucketProps {
  versioned?: boolean
}

struct BucketAttributes {
  name: string
  arn: string
}

export type Bucket = { id: string } & Outputs<BucketAttributes>
export const Bucket = Resource("AWS.S3.Bucket", BucketProps, BucketAttributes)
```

`S3.Bucket("Images", {})` returns `Construct<S3.Bucket, never, never>`, and `images.arn` is an `Output<string>`. The last two lines give one name to both the instance type and the declaring function. How a single declaration introduces both is open (§18); `Access({ … })` already constructs a struct by calling its type, so a type callable through the `Call` trait is the likely answer. `IAM.Role`, `DynamoDB.Table`, `KV.Namespace` and `R2.Bucket` are defined the same way.

### 16.3 Needs

```ts
// alchemy/Need.alch
export struct Access {
  action: string
  resource: Output<string>
  paths: string[]
}

export struct Need<A: Access> {}

export func patternsOf<T>(type: Type<T>): string[] =>
  match (type) {
    Literal<value> => [show(value)]
    Union<members> => members->flatMap(patternsOf)
    Template<parts> => [parts->map(part => if (part is string) { part } else { "*" })->join("")]
    Refined<base, _> => patternsOf(base)
    _ => ["*"]
  }

export func accessOf<N>(need: Type<N>): Access[] =>
  match (need) {
    Need<Singleton<access>> => [access]
    Union<members> => members->flatMap(accessOf)
    _ => []
  }
```

An operation says what one call needs, in its return type:

```ts
// AWS/S3.alch
export struct S3Error {
  code: string
}

export type PutObject<B: Bucket, Key: string> = Need<Access {
  action: "s3:PutObject",
  resource: B.arn,
  paths: patternsOf(Key)->map(pattern => `/${pattern}`),
}>

export func putObject<B: Bucket, Key: string>(bucket: B, key: Key, body: Bytes): Effect<void, S3Error, PutObject<B, Key>> =>
  Effect { run: host => host.call("s3", "PutObject", { Bucket: Output.get(bucket.name), Key: key, Body: body }) }
```

`S3Error` would implement `Error`. `Output.get` reads an output's value in the host, where the engine has already substituted it. `GetObject` and `getObject` follow the same pattern.

```ts
struct Statement {
  action: string
  resource: (string | Output<string>)[]
}

export func render(needs: Access[]): Statement[] =>
  needs->flatMap(need => need.paths->map(path => Statement { action: need.action, resource: [need.resource, path] }))

theorem render_covers(needs: Access[]): ∀ need in needs. allows(render(needs), need)
theorem render_least(needs: Access[], policy: Statement[]):
  (∀ need in needs. allows(policy, need)) => allowedBy(render(needs)) ⊆ allowedBy(policy)
```

`allows` and `allowedBy` are the meaning of a policy and are not written. Both theorems are stated and unproved. `render` as written neither merges statements nor removes ones another covers.

### 16.4 `Lambda.Function`

```ts
// AWS/Lambda.alch
export struct Handle<In, Out, E> {
  id: string
  arn: Output<string>
}

struct RawProps {
  code: string
  sourceMap: string
  role: string
  environment: Record<string, Json>
}

struct RawAttributes {
  arn: string
}

const Raw = Resource("AWS.Lambda.Function", RawProps, RawAttributes)

export func Function<In, Out, E, N>(
  id: string,
  handler: (event: In) => Effect<Out, E, N>,
): Construct<Handle<In, Out, E>, never, never> => {
  const owner = Symbol { module: "bundle", name: id }
  const built = bundle(owner, handler)

  const role <- IAM.Role(`${id}Role`, {
    assumedBy: "lambda.amazonaws.com",
    statements: render(accessOf(N)),
  })

  const deployed <- Raw(id, {
    code: built.text,
    sourceMap: SourceMap.encode(built.mappings),
    role: role.arn,
    environment: { SCOPE: encode(owner, typeof handler, handler) },
  })

  Handle { id, arn: deployed.arn }
}
```

The function uses the closure itself twice (`bundle` and `encode`) and its inferred type once (`accessOf(N)`). `Raw` is not exported, so users see only `Lambda.Function`.

### 16.5 Bundling and serialization

A handler's scope can hold other functions, such as a service or a callback, so both steps walk the scope by type.

```ts
type Wire =
  | Data { value: Json }
  | Fields { fields: Record<string, Wire> }
  | Closure { name: string, scope: Record<string, Wire> }

func encode<T>(owner: Symbol, type: Type<T>, value: T): Wire =>
  match (type) {
    Function<_, _> => Closure {
      name: owner.name,
      scope: capturedIn(value.syntax)->mapEntries((name, captured) =>
        encode(Symbol.derive(owner, name), captured, value.scope[name]),
      ),
    }
    Struct<_, fields> => Fields {
      fields: fields->mapEntries((name, field) => encode(Symbol.derive(owner, name), field, value[name])),
    }
    _ => Data { value: Json.from(value) }
  }

struct Lifted {
  symbol: Symbol
  syntax: Syntax
}

func closuresIn<T>(owner: Symbol, type: Type<T>, value: T): Lifted[] =>
  match (type) {
    Function<_, _> => [
      Lifted { symbol: owner, syntax: value.syntax },
      ...capturedIn(value.syntax)->entries()->flatMap(([name, captured]) =>
        closuresIn(Symbol.derive(owner, name), captured, value.scope[name]),
      ),
    ]
    Struct<_, fields> => fields->entries()->flatMap(([name, field]) =>
      closuresIn(Symbol.derive(owner, name), field, value[name]),
    )
    _ => []
  }
```

`entries` is a library function. Tree-shaking follows `Global` nodes:

```ts
func reachable(pending: Declaration[], seen: Declaration[]): Declaration[] =>
  match (pending) {
    [] => seen
    [first, ...rest] => if (seen->includes(first)) {
      reachable(rest, seen)
    } else {
      reachable([...globalsIn(first.syntax), ...rest], [...seen, first])
    }
  }
```

The JavaScript printer, with mappings (§11.4):

```ts
func print(names: Map<Symbol, string>, syntax: Syntax): Printed =>
  match (syntax) {
    Constant { value, span } => marked(span, None, Json.text(value))
    Local { name, span } => marked(span, name, name)
    Captured { name, span } => marked(span, name, `scope.${name}`)
    Global { declaration, span } => marked(span, declaration.symbol.name, names->get(declaration.symbol))
    Field { object, name, span } => print(names, object)->combine(marked(span, name, `.${name}`))
    Call { callee, arguments, span } => marked(span, None, "")
      ->combine(print(names, callee))
      ->combine(plain("("))
      ->combine(arguments->map(argument => print(names, argument))->intersperse(plain(", "))->concat())
      ->combine(plain(")"))
    Arrow { parameters, body, span } => marked(span, None, `(${parameters->join(", ")}) => `)
      ->combine(print(names, body))
  }
```

`intersperse` and `concat` (fold with the `Monoid`) are library functions. The name `scope` should itself be a derived symbol so that it cannot collide with a user's local; it is written literally here.

```ts
func serve<In, Out, E, N>(handler: (event: In) => Effect<Out, E, N>) =>
  (event: In) =>
    handler(event).run(Host.current())

func revive(table: Record<string, (scope: Any) => Any>, wire: Wire): Any =>
  match (wire) {
    Data { value } => value
    Fields { fields } => fields->mapValues(field => revive(table, field))
    Closure { name, scope } => table[name](scope->mapValues(inner => revive(table, inner)))
  }

func bundle<F: Function>(owner: Symbol, entry: F): Printed => {
  const lifted = closuresIn(owner, typeof entry, entry)
  const runtime = quote(serve(revive(table, wire)))
  const used = reachable([...globalsIn(runtime), ...lifted->flatMap(item => globalsIn(item.syntax))], [])
  const names = assignNames(used)

  [
    ...used->map(declaration =>
      plain(`const ${names->get(declaration.symbol)} = `)
        ->combine(print(names, declaration.syntax))
        ->combine(plain(";\n")),
    ),
    ...lifted->map(item =>
      plain(`const ${item.symbol.name} = (scope) => `)
        ->combine(print(names, item.syntax))
        ->combine(plain(";\n")),
    ),
    plain(`const table = { ${lifted->map(item => item.symbol.name)->join(", ")} };\n`),
    plain("const wire = JSON.parse(process.env.SCOPE);\n"),
    plain("export const handler = "),
    print(names, runtime),
    plain(";\n"),
  ]->concat()
}
```

`assignNames` gives each reachable declaration a unique JavaScript identifier, adding a suffix when two symbols share a short name. `serve` and `revive` are ordinary functions that end up in the bundle because `runtime` refers to them. `table` and `wire` inside the `quote` refer to the two constants the bundle defines on the lines above.

### 16.6 The trace

```ts
export func App(): Construct<Lambda.Handle<Order, void, S3Error>, never, never> => {
  const images <- S3.Bucket("Images", {})
  <- Lambda.Function("save", Save(images, "eu"))
}
```

`Save`, `keyOf` and `Order` are from §10.1 and §9.3. The checker solves the type parameters at the call to `Function`:

```ts
In  := Order
Out := void
E   := S3Error
N   := S3.PutObject<typeof images, `eu/o-${string}.json`>
```

`render(accessOf(N))`:

```ts
[Statement {
  action: "s3:PutObject",
  resource: [Output { node: "Images", name: "arn" }, "/eu/o-*.json"],
}]
```

`encode(owner, typeof handler, handler)`:

```ts
Closure {
  name: "save",
  scope: {
    bucket: Fields { fields: {
      id: Data { value: "Images" },
      name: Data { value: Output { node: "Images", name: "name" } },
      arn: Data { value: Output { node: "Images", name: "arn" } },
    } },
    prefix: Data { value: "eu" },
  },
}
```

`bundle(owner, handler).text`:

```js
const putObject = (bucket, key, body) => ({ run: (host) => host.call("s3", "PutObject", { Bucket: get(bucket.name), Key: key, Body: body }) });
const get = (output) => output;
const keyOf = (prefix, id) => `${prefix}/${id}.json`;
const show = (value) => String(value);
const serve = (handler) => (event) => handler(event).run(current());
const revive = (table, wire) => /* the match above */;
const current = () => /* the Lambda host */;
const save = (scope) => (order) => putObject(scope.bucket, keyOf(scope.prefix, order.id), show(order.total));
const table = { save };
const wire = JSON.parse(process.env.SCOPE);
export const handler = serve(revive(table, wire));
```

`Save` itself is absent, because it already ran at deploy to produce the closure. The two comment bodies stand for code this document does not write out. `App().run(Graph { nodes: [] })` yields:

```ts
Graph { nodes: [
  Node { kind: "AWS.S3.Bucket", id: "Images", props: {} },
  Node {
    kind: "AWS.IAM.Role",
    id: "saveRole",
    props: {
      assumedBy: "lambda.amazonaws.com",
      statements: [{ action: "s3:PutObject", resource: [Output { node: "Images", name: "arn" }, "/eu/o-*.json"] }],
    },
  },
  Node {
    kind: "AWS.Lambda.Function",
    id: "save",
    props: {
      code: "<the text above>",
      sourceMap: "<the encoded mappings>",
      role: Output { node: "saveRole", name: "arn" },
      environment: { SCOPE: "<the wire value above>" },
    },
  },
] }
```

The `Output`s give the order: bucket, role, function. Once the bucket exists with a name such as `app-images-7f3a`, the statement's resource becomes `arn:aws:s3:::app-images-7f3a/eu/o-*.json`, and the same substitution happens inside `SCOPE`.

### 16.7 Two functions that interact

A function takes what it calls as an ordinary function argument. The program that assembles it decides whether that argument is another host's handle or the code itself.

```ts
// Resize.alch
type ImageKey = `images/${string}`
type ThumbKey = `thumbs/${string}`

struct Resized {
  thumb: ThumbKey
}

func thumbKeyOf(key: ImageKey): ThumbKey => …
func shrink(image: Bytes): Bytes => …

export func Resize
  <B: S3.Bucket>(bucket: B) =>
  (key: ImageKey) => {
    const image <- S3.getObject(bucket, key)
    const thumb = thumbKeyOf(key)
    <- S3.putObject(bucket, thumb, shrink(image))
    Resized { thumb }
  }
```

```ts
// Upload.alch
struct UploadRequest {
  name: string
  bytes: Bytes
}

export func Upload
  <B: S3.Bucket, E, N>(bucket: B, resize: (key: ImageKey) => Effect<Resized, E, N>) =>
  (upload: UploadRequest) => {
    const key = `images/${upload.name}`
    <- S3.putObject(bucket, key, upload.bytes)
    <- resize(key)
  }
```

`thumbKeyOf` and `shrink` are shown by signature only; think of `shrink` as a large image library. `Upload` knows nothing about Lambda.

```ts
// AWS/Lambda.alch
export type Invoke<H: Handle> = Need<Access {
  action: "lambda:InvokeFunction",
  resource: H.arn,
  paths: [""],
}>

export struct InvokeError {
  code: string
}

export func invoke<In, Out, E, H: Handle<In, Out, E>>(target: H, event: In): Effect<Out, E | InvokeError, Invoke<H>> =>
  Effect { run: host => host.call("lambda", "Invoke", { FunctionName: Output.get(target.arn), Payload: event }) }
```

As two Lambdas:

```ts
export func App(): Construct<Lambda.Handle<UploadRequest, Resized, S3Error | Lambda.InvokeError>, never, never> => {
  const images <- S3.Bucket("Images", {})
  const resize <- Lambda.Function("resize", Resize(images))
  <- Lambda.Function("upload", Upload(images, key => Lambda.invoke(resize, key)))
}

// upload needs:    S3.PutObject<typeof images, `images/${string}`> | Lambda.Invoke<typeof resize>
// upload bundle:   Upload's handler, the invoke lambda, Lambda.invoke, S3.putObject
// not in it:       Resize, shrink, thumbKeyOf, S3.getObject
```

The handle is data and reaches no code. As one Lambda, with `Upload` and `Resize` unchanged:

```ts
export func App(): Construct<Lambda.Handle<UploadRequest, Resized, S3Error>, never, never> => {
  const images <- S3.Bucket("Images", {})
  <- Lambda.Function("upload", Upload(images, Resize(images)))
}

// upload needs:    S3.PutObject<typeof images, `images/${string}`>
//                  | S3.GetObject<typeof images, ImageKey>
//                  | S3.PutObject<typeof images, ThumbKey>
// upload bundle:   Upload's handler, Resize's handler, shrink, thumbKeyOf, S3.getObject, S3.putObject
```

The binding comes from the captured function's type, the bundle is what the captured functions reach, and the error type moves with the wiring.

### 16.8 Cloudflare: Workers and Durable Objects

Signatures only; none of these is implemented here.

```ts
// Cloudflare/KV.alch
export type Get<K: Namespace, Key: string> = Need<Access { action: "kv:get", resource: K.id, paths: patternsOf(Key) }>
export func get<K: Namespace, Key: string>(names: K, key: Key): Effect<string | None, never, Get<K, Key>> => …

// Cloudflare/R2.alch
export func put<B: Bucket, Key: string>(bucket: B, key: Key, body: Bytes): Effect<void, R2Error, PutObject<B, Key>> => …
export func list<B: Bucket, Prefix: string>(bucket: B, prefix: Prefix): Effect<string[], R2Error, ListObjects<B, Prefix>> => …
```

`K.id` here stands for the namespace's identifier output. `R2.PutObject` and `R2.ListObjects` are needs defined like `S3.PutObject`.

```ts
// Cloudflare/Worker.alch
export struct RpcError {
  message: string
}

export type Remote<Api, Id: string> = {
  [Method in keyof Api]: Api[Method] extends (...args: infer Args) => Effect<infer A, infer E, infer N>
    ? (...args: Args) => Effect<A, E | RpcError, Worker.Call<Id>>
    : never
}

export interface Http<E, N> {
  fetch(req: Request): Effect<Response, E, N>
}

export func Worker<Id: string, Api>(id: Id, api: Api): Construct<Remote<Api, Id>, never, never> => …

export type Public<R> = {
  [Method in keyof R]: R[Method] extends (...args: infer Args) => Effect<infer A, infer E, Worker.Call<infer Id>>
    ? (...args: Args) => Effect<A, E, Worker.PublicCall<Id>>
    : never
}

export func expose<R>(remote: R): Construct<Public<R>, never, never> => …
```

`Worker` bundles `api` the way `Lambda.Function` bundles its handler, grants the script the union of the needs in `Api`'s methods, and returns a handle. `Remote` records the network boundary: each method gains `RpcError` and its need becomes "may call this Worker".

**Decided** (reach is a type combinator, `Public<Remote<…>>`, not a separate handle type). `Public` changes a handle's need to `Worker.PublicCall<Id>`, the one a browser can be granted (§16.10), and `Worker.expose` declares the public route and returns the same handle with that type. One Worker can therefore be called by another Worker through its `Remote` and by a page through its `Public<Remote<…>>`. Other combinators compose the same way, such as narrowing a handle to some of its methods before exposing it.

```ts
// App.alch
export func ApiHandler<Id: string, N>(greeter: Remote<Greeter<N>, Id>): Http<never, Worker.Call<Id>> => ({
  fetch: (req: Request) =>
    userOf(req)
      ->flatMap(id => greeter.greet(id))
      ->map(text => Response.text(text))
      ->catch(error => succeed(Response.status(400, error.message()))),
})

export func App(): Construct<void, never, never> => {
  const names <- KV.Namespace("Names", {})
  const greeter <- Worker("greeter", LocalGreeter(KvNameStore(names)))
  <- Worker("api", ApiHandler(greeter))
}
```

`Greeter`, `LocalGreeter` and `KvNameStore` are from §8.1; `userOf` is from §6.3 and its `Result` is lifted into the `Effect`. `ApiHandler` names only the `Greeter` interface, so it cannot reach `LocalGreeter`'s code.

```ts
// Cloudflare/DurableObject.alch
export struct State {
  name: string
  storage: Storage
}

export func DurableObject<Id: string, Api, E, N>(
  id: Id,
  make: (state: State) => Effect<Api, E, N>,
): Construct<(name: string) => Remote<Api, Id>, never, never> => …
```

```ts
// Album.alch
type SaveFile<B: R2.Bucket> = R2.PutObject<B, `${string}/${string}`>
type ListFiles<B: R2.Bucket> = R2.ListObjects<B, `${string}/`>

export interface Album<Save, List> {
  add(file: string, bytes: Bytes): Effect<void, R2Error, Save>
  list(): Effect<string[], R2Error, List>
  title(): Effect<string, never, never>
}

export func App(): Construct<void, never, never> => {
  const photos <- R2.Bucket("Photos", {})
  const album <- DurableObject("Album", R2Album(photos))
  <- Worker("api", AlbumHandler(album))
}
```

`R2Album` is in §9.5. `AlbumHandler` is any function from `(name: string) => Remote<Album<S, L>, Id>` to an `Http`. `Storage` is the object's key-value store.

### 16.9 Configuration and secrets

**Decided** (configuration is modelled on `effect/Config`; the key is captured as a literal type; a host detects what a handler reads the way it detects a binding and wires it into the target environment). **Proposed** (the signatures and the wiring below).

```ts
// alchemy/Config.alch
export struct Redacted<T, Key: string> {
  value: T
}

export struct ConfigError {
  key: string
  reason: string
}

export struct Read<Key: string, Secrecy: "plain" | "redacted"> {}

export func string<Key: string>(key: Key): Effect<string, ConfigError, Read<Key, "plain">> => …
export func redacted<Key: string>(key: Key): Effect<Redacted<string, Key>, ConfigError, Read<Key, "redacted">> => …
```

Bodies are elided; they read from whatever provider the host supplies. `Read` is an empty struct used as a need, like `S3.PutObject`. A `Redacted` value prints as `<redacted>`, has no JSON form and is not `Disclosable` (§16.10).

```ts
export func Charge
  <B: S3.Bucket>(receipts: B) =>
  (order: Order) => {
    const key <- Config.redacted("STRIPE_KEY")
    const receipt <- Stripe.charge(key, order.total)
    <- S3.putObject(receipts, `receipts/${order.id}.json`, encode(receipt))
  }

// need:
//   Config.Read<"STRIPE_KEY", "redacted">
//   | S3.PutObject<B, `receipts/${OrderId}.json`>
```

`Stripe.charge` is a placeholder that takes a `Redacted<string, Key>` and an amount. The secret's value is never captured, so it is in neither the bundle nor the serialized scope. A host function reads config needs out of `N` the way it reads access needs:

```ts
struct Setting {
  key: string
  secrecy: "plain" | "redacted"
}

func settingsOf<N>(need: Type<N>): Setting[] =>
  match (need) {
    Config.Read<Literal<key>, Literal<secrecy>> => [Setting { key, secrecy }]
    Union<members> => members->flatMap(settingsOf)
    _ => []
  }

struct Wired {
  environment: Record<string, Json>
  statements: Statement[]
}

func wire(id: string, setting: Setting): Construct<Wired, ConfigError, never> =>
  if (setting.secrecy == "plain") {
    const value <- Config.string(setting.key)
    Wired { environment: { [setting.key]: value }, statements: [] }
  } else {
    const value <- Config.redacted(setting.key)
    const secret <- SecretsManager.Secret(`${id}-${setting.key}`, { value })
    Wired {
      environment: { [`${setting.key}_ARN`]: secret.arn },
      statements: [Statement { action: "secretsmanager:GetSecretValue", resource: [secret.arn] }],
    }
  }

// in Lambda.Function
const wired <- settingsOf(N)->traverse(setting => wire(id, setting))
```

`SecretsManager.Secret` is a resource defined like the others. On Lambda a redacted key becomes a secret, a permission on that one secret, and an environment variable holding its ARN. A Worker's host function turns the same need into a secret binding. `Lambda.Function` as written in §16.4 does not include this step yet.

A secret read at deploy and captured is wired the same way. `encode` (§16.5) gains an arm that writes a reference instead of the value, and `revive` loads it at cold start:

```ts
Redacted<_, Literal<key>> => SecretRef { key }
```

What the literal key gives:

- Every key an app reads is known from types, so tooling can list what a deploy needs before running it.
- A key held in a plain `string` gives `Read<string, …>`, which `settingsOf` cannot match, so a host can reject it at compile time.
- Secrecy cannot be dropped: a `Redacted` cannot be captured into a page or written to a plaintext variable.

### 16.10 The browser as a host

**Proposed.** The frontend does not need a third monad. `Construct` and `Effect` separate when code runs. Frontend and backend differ in where it runs, which the need parameter already models: a host can grant only certain needs.

```ts
// Web/Site.alch
export struct Dom {}

export trait Disclosable<T> {}

export struct View<N> {
  tree: Json
}

type Grantable = Dom | Worker.PublicCall<string> | Config.Read<string, "plain">

export func Site<Props, E, N: Grantable>(
  id: string,
  page: ((props: Props) => Effect<View<N>, E, N>) & Disclosable,
): Construct<Site.Handle, never, never> => …
```

`Site`'s body is elided: it bundles `page` the way `Lambda.Function` bundles a handler, targeting the browser. `View`'s `tree` stands for whatever the `html` keyword builds.

- `Dom` is a need only a browser grants, so an operation that touches the document cannot run in a Lambda.
- `N: Grantable` says the page may need only the document, public calls and plain config.
- `& Disclosable` says everything the page captures may be sent to a browser. It is derived for a function when each captured value is `Disclosable`. Literals, plain data and `Public<R>` implement it. `Redacted`, resource handles and a `Remote` that was not exposed do not.

Three ways backend things could reach the client, and what stops each:

```ts
// 1. a page calls a backend operation
(props: { user: UserId }) => {
  const name <- KV.get(names, `user/${props.user}`)
  …
}
// error: the page needs KV.Get<typeof names, `user/${UserId}`>, which a Site cannot grant

// 2. a page captures a secret or a private handle
const key <- Config.redacted("STRIPE_KEY")
<- Site("web", (props: { user: UserId }) => charge(key, props.user))
// error: the page captures `key: Redacted<string, "STRIPE_KEY">`, which is not Disclosable

// 3. a page calls pure backend code that needs nothing
server func price(order: Order): number => …
```

`charge` is a placeholder. The first two are type errors. The third has no effect and no need, so types do not see it: `server` is a modifier (§13.6) that marks the declaration, and `Site`'s bundler fails if a marked declaration is reachable. That check runs where the bundle is built, at plan time, not in the type checker.

A call from a browser is untrusted. For an exposed Worker, the generated entry decodes every argument against its declared type before calling the method, so a refinement's predicate runs on what the browser sent.

### 16.11 A frontend and a backend, end to end

Library signatures used:

```ts
func KV.list<K: KV.Namespace, Prefix: string, T>(store: K, prefix: Prefix, schema: Type<T>): Effect<T[], never, KV.List<K, Prefix>>
func KV.put<K: KV.Namespace, Key: string, T: Portable>(store: K, key: Key, value: T): Effect<void, never, KV.Put<K, Key>>
func Id.random<Prefix: string>(prefix: Prefix): Effect<`${Prefix}${string}`, never, never>
func Page.reload(): Effect<void, never, Dom>
func Page.alert(text: string): Effect<void, never, Dom>
```

```ts
// Todos.alch
export type TodoId = `t-${string}`

export struct Todo {
  id: TodoId
  text: string
}

export struct EmptyText {}

impl Error for EmptyText {
  message: error => "a todo needs some text"
}

export interface Todos<List, Add> {
  list(): Effect<Todo[], never, List>
  add(text: string): Effect<Todo, EmptyText, Add>
}
```

```ts
// KvTodos.alch
type ListTodos<K: KV.Namespace> = KV.List<K, "todo/">
type PutTodo<K: KV.Namespace> = KV.Put<K, `todo/${TodoId}`>

export func KvTodos<K: KV.Namespace>(store: K): Todos<ListTodos<K>, PutTodo<K>> => ({
  list: () => KV.list(store, "todo/", Todo),
  add: text => {
    if (text == "") {
      throw EmptyText {}
    }
    const id <- Id.random("t-")
    const todo = Todo { id, text }
    <- KV.put(store, `todo/${id}`, todo)
    todo
  },
})
```

```ts
// TodoPage.alch
export func TodoPage
  <Id: string, L, A>(api: Public<Remote<Todos<L, A>, Id>>) =>
  () => {
    const todos <- api.list()->catch(error => succeed([]))

    const submit = (form: { text: string }) =>
      api.add(form.text)
        ->flatMap(todo => Page.reload())
        ->catch(error => Page.alert(error.message()))

    html {
      <main>
        <ul>
          {todos->map(todo => html { <li>{todo.text}</li> })}
        </ul>
        <form onSubmit={submit}>
          <input name="text" />
          <button>Add</button>
        </form>
      </main>
    }
  }
```

```ts
// App.alch
export func App(): Construct<void, never, never> => {
  const store <- KV.Namespace("Todos", {})
  const todos <- Worker("api", KvTodos(store))     // Remote<Todos<…>, "api">
  const api <- Worker.expose(todos)                // Public<Remote<Todos<…>, "api">>
  <- Site("web", TodoPage(api))
}
```

The page imports `Todos.alch` and nothing from the backend. The API reaches it as a function argument, so there are no routes, fetch calls, client code or codecs to write.

```ts
api.list   // () => Effect<Todo[], RpcError, Worker.PublicCall<"api">>
api.add    // (text: string) => Effect<Todo, EmptyText | RpcError, Worker.PublicCall<"api">>

// api bundle (Worker):   KvTodos's two closures, KV.list, KV.put, Id.random
// web bundle (browser):  the page function, the html runtime, the call client,
//                        codecs for Todo, EmptyText and RpcError
// web scope:             { api: { url: <the api Worker's URL> } }
// not in the web bundle: KvTodos, KV, App
```

Not designed: state and partial updates (the page reloads after adding a todo), who is calling (authentication would likely be a need the exposed Worker grants per request), server rendering, and cross-origin setup between the site and the Worker.

### 16.12 Providers

**Proposed.** The Reconciler doctrine, as laws. A provider is a trait instance referenced only from the deploy engine, so no handler can reach it and it never ships.

```ts
trait Provider<Props, Attributes> {
  func diff(news: Props, olds: Props, output: Attributes): Diff
  func reconcile(credentials: Credentials, news: Props, output: Attributes | None): Effect<Attributes, ProviderError, never>
  func delete(credentials: Credentials, output: Attributes): Effect<void, ProviderError, never>

  law reconcileIdempotent(credentials: Credentials, news: Props):
    reconcile(credentials, news, None)->flatMap(output => reconcile(credentials, news, output)) == reconcile(credentials, news, None)
  law deleteIdempotent(credentials: Credentials, output: Attributes):
    delete(credentials, output)->flatMap(() => delete(credentials, output)) == delete(credentials, output)
}
```

`Diff`, `Credentials` and `ProviderError` are library types.

### 16.13 The engine

```ts
func deploy<A, E>(store: StateStore, credentials: Credentials, app: Construct<A, E, never>): Effect<A, E | DeployError, never> => {
  const [result, desired] <- app.run(Graph { nodes: [] })
  const state <- store.read()
  const plan = Plan.diff(desired, state)

  <- Console.show(plan)

  <- plan.steps->traverse(step => {
    const props = Plan.resolve(step.node.props, state)
    const output <- step.provider.reconcile(credentials, props, step.output)
    store.write(step.node.id, output)
  })

  result
}
```

`StateStore`, `Plan`, `Console` and `DeployError` are library names. `Plan.resolve` replaces each `Output` in a node's props with the value its node produced.

### 16.14 When each thing happens

```
source ── compile ──▶  1. types checked: each handler's need is inferred and widened
                       2. laws and theorems checked
                       3. keywords expanded

       ── deploy ───▶  4. the Construct runs: resources declared, closures built, never called
                       5. each host function reads its handler's type, syntax and scope:
                          policy rendered, bundle printed, scope encoded
                       6. read state, diff, show the plan
                       7. create or update each resource; outputs become known and are filled in

       ── invoke ───▶  8. the host revives the closure and calls it, holding exactly the granted policy
```

The compiler does no network I/O. Steps 4 to 7 are an ordinary program.

### 16.15 What stays outside the guarantee

- The table from operations to IAM actions is trusted data, and AWS's published version is incomplete.
- SCPs, resource policies and permission boundaries also decide a request.
- A need is an upper bound: a branch that never runs still gets its permissions unless the condition is in a type (§9.6).
- A refinement IAM cannot express rounds up to its base type.
- A key built by an arbitrary function widens to that function's return type (§10.2).
- A Cloudflare binding grants a whole bucket. When a platform cannot express a need, the gap between needed and granted should be reported.

---

## 17. Targets

**Decided** (both targets). **Proposed** (the mapping).

| In the source | Native | JavaScript |
| --- | --- | --- |
| Record, struct | Fields in a canonical order, inline | A plain object |
| `"GET" \| "PUT"` (declared) | A one-byte tag | The strings |
| `string \| number` | A tag plus the value | The value |
| Refinement evidence, proofs, laws, regions | Erased | Erased |
| `mut` | In-place update | In-place update |
| `move`, borrows | Compile-time only | Compile-time only |
| `{ name: string, ...R }` | Specialised per concrete `R` | One function |
| A `<-` function over `Effect` | A state machine | A state machine or the host's async |
| A function value | Code plus captured variables; `syntax` kept only where read | A closure; `syntax` kept only where read |
| Freeing memory | At scope end, decided at compile time | The host's collector |
| A bundle | The compiler's code generator, called on a list of declarations | A library printer over `Syntax` (§16.5) |

---

## 18. Open questions

| Area | Question |
| --- | --- |
| Literals | Do immutable literals always keep their exact type? |
| Types | Is "read by what is expected" the rule, or do types get distinct syntax? How unions are matched: as a list of members, or once per member as TypeScript distributes |
| Refinements | Which fragment is decided automatically? Which predicates (prefix, suffix) reduce to a template pattern? |
| Widening | What every type-level function widens to; whether a generic body is checked once or once per call site (§9.6 needs the second) |
| Traits | Program-wide coherence as stated; who may add a category trait to another library's error; inference of a partially applied type under subtyping |
| `<-` | Whether `const x <- e` stays alongside the prefix form or is its only binding spelling; which statements are allowed in a sequencing body |
| Errors | Errors versus defects; cleanup and `finally`; whether release builds keep traces; `catch` and `retry` for `Construct` as well as `Effect`; the design of `Schedule` |
| Functions | Whether a record after `=>` needs parentheses; where a curried function's return type is written; how the pipe meets curried library functions |
| Ownership | Call-site markers; the name `View`; region inference; borrows held across `<-`; whether assignment stays as notation |
| Phases | Where a deploy-time effect's needs are checked (`D` in `Construct`); an effect in a `Construct` that depends on an `Output` can run only at deploy, not at plan; a value captured at deploy is frozen, which is easy to do by accident |
| Hosts | The explicit permission budget from draft 1's `Worker<N>` is gone: the grant is inferred at the host function. Should a host function take a stated `N` that the handler is checked against? Which script hosts a Durable Object. Two hosts that call each other, since a handle must exist before it is captured. A once-per-isolate stage for Workers |
| Resources | One name as both the instance type and the declaring function. An `Output<string>` is a placeholder at deploy and a string in the host, and the type does not distinguish them. Identity and naming of resources declared inside a function called twice |
| Closures | Whether every function value can be serialized, or only where the checker sees its captures; a captured value with no JSON form is a compile error where the type is visible and a deploy error where it is hidden behind a function type; the event is not validated against the handler's input type; version skew between a serialized closure and the bundle that revives it; a generic function captured as a value on the native target |
| Reflection | The full node set of `Syntax`; a span policy for derived code; whether `syntax` on a function value is limited to programs that ask for it |
| Modifiers | Whether a modifier may replace the declaration it is applied to (keeping its type) or may only add declarations |
| Frontend | State and reactivity, which in a pure language are effects carrying `Dom`; server rendering; authentication as a need; cross-origin setup; whether `server` can be checked by the type checker instead of the bundler; whether the browser should be its own monad |
| Configuration | The deployer's own config needs in `Construct`'s third parameter; secrets passing through resource props and the state store; rotation |
| Keywords | Time limits or a termination requirement for `expand`; third-party keyword code running in the editor; optional methods for highlighting, completion and formatting; escaping an unbalanced brace in block text |
| Proofs | The proof language; the kernel; equality of effects; how verdicts and `unproved` are reported |
| Platforms | When a platform cannot express a need: report, fail, or pick another mechanism |
| Performance | Compiling `<-` to state machines through a user-defined `Monad`; linking at deploy against the "performs like Rust" goal, since separately compiled pieces lose whole-program optimization; code size from specialisation |

The claims each of these rests on, with precedents and risks, are in [goals.md](./goals.md#claims-to-validate-each-needs-a-design-and-a-proof-or-a-counter-example).

---

## 19. Decision log

| Date | Decision |
| --- | --- |
| 2026-12-20 | Pipe is `->`, binds like the dot; the dot is members only; `\|` stays union |
| 2026-12-20 | `function`, not `fn` (superseded 2026-12-21 by `func`) |
| 2026-12-20 | One sequencing syntax, `<-`, over any user-defined type; no `async`/`await` |
| 2026-12-21 | Premise: performs like Rust, no collector, compiles to JavaScript |
| 2026-12-21 | Purely functional |
| 2026-12-21 | `mut` and `move`; no hidden reference counting |
| 2026-12-21 | A borrow can be stored; its lifetime is an ordinary value parameter |
| 2026-12-21 | Resources and hosts are classes; interface plus implementation is in the language (classes superseded later the same day by functions; interfaces stay) |
| 2026-12-21 | `static x <- X` yields a declaration into its container; the type is `Static` (superseded: there is no `static` and no `Static` stage) |
| 2026-12-21 | A trait that declares laws requires a proof from each instance, or a recorded `unproved` |
| 2026-12-21 | Overloading through standard-library traits; `&` alongside `\|`; explicit typing is welcome |
| 2026-12-21 | Syntax extensions are defined in user land |
| 2026-12-21 | A service's needs are explicit type parameters on its interface, written on every declaration |
| 2026-12-21 | Declarations state their type parameters; call sites may infer type arguments |
| 2026-12-21 | No Layers for now: a service is passed as an argument. The third parameter of `Effect` carries only dependency metadata, such as the needs a host must grant |
| 2026-12-21 | A host is passed to another host as an argument; its binding is inferred from the calls made on it |
| 2026-12-21 | A host declares what it contains in its constructor with `<-` (superseded with classes) |
| 2026-12-21 | No `do` keyword: a function is a sequencing function when its body uses `<-` |
| 2026-12-21 | A declaration's syntax tree is a value whose type is exact and literal; reflection derives new declarations and never modifies one |
| 2026-12-21 | Functions and closures replace classes and constructors. Interfaces and traits stay; a function returning closures implements an interface |
| 2026-12-21 | Two phases, `Construct` (deploy) and `Effect` (run time). An `Effect` may run in a `Construct`; what it returns must be serializable to be captured |
| 2026-12-21 | A Durable Object is a function that returns a per-instance function that returns the implementation |
| 2026-12-21 | `func` declares a function and `export` is a modifier. Curried functions put each stage on its own line, and each stage may have its own type parameters |
| 2026-12-21 | `if`/`else` and `match` are ordinary and are expressions; for a conditional resource the `<-` goes on the resource |
| 2026-12-21 | `<-` is the bind operator (`const x <- e`) and the eval operator (`<- e`); `= <-` and `_ <-` are not written |
| 2026-12-21 | Errors are first class: `throw` fails in the error channel of an `Effect` or a `Construct` |
| 2026-12-21 | No `try`/`catch` syntax. `catch`, `catchIf`, `retry` and `repeat` are library functions used with the pipe; `catch<A \| B>(…)` matches by type argument, including a trait used as a category |
| 2026-12-21 | The sequencing trait is `Monad`, with `pure` and `flatMap`, in a full hierarchy (`Functor`, `Applicative`, …) with laws on each trait |
| 2026-12-21 | A function inspects a type with `match`; `Type<N>` is the type of the value representing `N`. `Effect`'s parameters are value, error, need, in that order |
| 2026-12-21 | The compiler is general: `Construct`, `Effect`, closure serialization, bundling and policy inference are library code |
| 2026-12-21 | Source maps and symbol generation are supported |
| 2026-12-21 | A resource is declared by calling it with `<-`; the low-level `declare` is not used in user code |
| 2026-12-21 | Libraries extend syntax through keywords, whose expansion is visible and typed. JSX is a keyword, not built in, written as a block: `html { <…> }` |
| 2026-12-21 | Libraries can define their own modifiers for `func`, `struct`, `type` and other declarations |
| 2026-12-21 | Configuration and secrets are modelled on `effect/Config`, with the key as a literal type; a host detects what is read and wires it like a binding |
| 2026-12-21 | A handle's reach is a type combinator: `Public<Remote<…>>`, not a separate handle type |
| 2026-12-21 | Source files end in `.alch`, for now |
