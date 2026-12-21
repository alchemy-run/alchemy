# Tour: the language so far

> **Superseded by [spec.md](./spec.md)** where the two differ. The spec is the current draft.

A walk through the syntax and ideas discussed up to 2026-12-21, then the same Worker, Durable Object and bucket example built in it. The language does not exist: **every snippet is a sketch, none has been compiled, and the syntax can still change.** Goals and the reasoning behind each choice are in [goals.md](./goals.md); terms are in [concepts.md](./concepts.md) and [memory-concepts.md](./memory-concepts.md).

Each section is marked:

- **Decided**: Sam chose it.
- **Assumed**: proposed in the thread and used here so the tour hangs together, not yet confirmed.

---

## Part 1: the base language

### 1.1 Values and bindings (Assumed)

`const` never changes. `let` can be reassigned inside a function; that is notation for rebinding and does not make the function impure ([§1.7](#17-ownership-mut-move-and-views-decided-with-assumed-spellings)).

```ts
const method = "GET"                    // : "GET"       literals keep their exact type
const port = 8080                       // : 8080
let count = 0                           // : number      `let` widens, because it will change
const path = `/users/${id}/avatar`      // : `/users/${UserId}/avatar`
```

### 1.2 Functions, generics and the pipe (Decided: `function`, `->`)

```ts
function double(n: number): number { return n * 2 }
const triple = (n: number) => n * 3

function first<T>(xs: T[]): T | undefined              // <T>: inferred, compile time only, erased
function decode(T: Type, input: unknown): Result<T, ParseError>   // (T): a type passed as a real value
```

`x->f(a)` means `f(x, a)`, for any function in scope, and binds as tightly as the dot. The dot is only for real members. `|` is only the union operator.

```ts
const total = orders->filter(o => o.paid)->map(o => o.amount)->sum()
```

### 1.3 Types are values (Assumed)

A type is an expression. A function that returns a type is called like any other, and the compiler runs it while checking. It must be total (proved to finish) and must not run effects.

```ts
type Method = "GET" | "PUT"                              // union of literals
type Point = { x: number, y: number }                    // structural record
type Range<T: Ord> = { start: T, end: T } where self.start <= self.end

function Partial(T: Struct): Struct {
  return Struct.from(T.fields.map(f => ({ ...f, optional: true })))
}
type UserPatch = Partial(User)                           // runs in the compiler

type Partial2<T> = { [K in keyof T]?: T[K] }             // TypeScript's notation, as shorthand for the above
```

A parameter's name can appear in later types. This is what "dependently typed" means.

```ts
function replicate<A>(n: Nat, a: A): Vec<A, n>
function concat<A>(xs: Vec<A, n>, ys: Vec<A, m>): Vec<A, n + m>
```

### 1.4 Refinements and structs (Assumed)

A refinement is a type plus a condition. It is checked once where data enters, and known everywhere after.

```ts
type Segment = string where !self.includes("/")
type Port = number where 1 <= self && self < 65536

struct User {                           // nominal: has a name, can carry invariants and trait instances
  id: UserId
  email: string where isEmail(self)
  age?: number where 0 <= self && self < 150
}

const user = decode(User, json)         // the type is the schema; no separate Schema value
```

A record's exact fields are known when code is compiled, so it is laid out like a struct natively and is a plain object in JavaScript. A parameter typed `{ name: string }` accepts wider records by being generic over the rest.

### 1.5 Traits, with laws (Assumed)

Higher-kinded types need nothing special: a type constructor is a function from types to types.

```ts
trait Functor<F: Type => Type> {
  map<A, B>(self: F<A>, f: (a: A) => B): F<B>
  law identity<A>(x: F<A>): x->map(a => a) == x
}

impl Functor<Option> {
  map(self, f) {
    return self == None ? None : Some(f(self.value))
  }
  law identity = …                      // a proof, or `unproved`, which is recorded
}
```

One instance per trait and type, program-wide. Swappable implementations are interfaces with classes, not instances ([§2.5](#25-interface-and-implementation-swap-the-implementation-keep-the-policy-exact-assumed)).

### 1.6 `do` functions (Decided)

There is no `async`/`await` and no built-in effect type. The language is purely functional: anything a program does is a value, such as an `Effect`, and a `do function` is sequencing syntax over any type that defines sequencing. `<-` binds the result of a step.

```ts
do function processJob(): Effect<Receipt, JobError, Queue | Photos> {
  const job <- Queue.take()
  const url <- Photos.put(job.key, move job.body)->retry({ times: 3 })
  return { id: job.id, url }
}

do function middleName(u: User): Option<string> {       // same syntax, a different type
  const profile <- u.profile
  const name <- profile.middleName
  return name.trim()
}
```

`Effect<A, E, R>` is a library type: `A` is the result, `E` the errors, `R` what it requires. Under the performance premise a `do function` must compile to a state machine, not be interpreted (Assumed, and it constrains how the `Do` trait is defined).

### 1.7 Ownership: `mut`, `move` and views (Decided, with Assumed spellings)

No garbage collector and no hidden reference counting. A value has one owner and is freed when the owner's scope ends.

```ts
function total(cart: Cart): number                 // default: a read-only borrow for the call
function add(mut cart: Cart, item: Item): void     // updates the caller's value in place
function send(move msg: Message): void             // ownership transfers; the caller can't use it again

let cart = emptyCart()
add(mut cart, apple)
send(move draft)
```

`mut` is still pure: `add` means `(Cart, Item) => Cart` with the result written back. Nothing else can see `cart` while it is lent, so "changed in place" and "replaced by a new value" cannot be told apart. Mutation that other code *can* see (a shared cell, storage, the DOM) is an `Effect`.

Keeping a pointer to data you do not own uses `View`. Its lifetime is an ordinary parameter, a region, and is usually inferred (Decided: regions as values. Assumed: the name `View`).

```ts
struct Lexer<r: Region> { src: View<string, r>, pos: number }
function next<r: Region>(mut self: Lexer<r>): View<string, r> | undefined
```

Sharing and must-use values are opt-in and visible:

```ts
const config: Shared<Config> = share(loaded)       // reference counted, because you asked
struct File: !Copy, !Discard { … }                 // can't be duplicated or silently dropped
function close(move file: File): Effect<void, IoError>
```

### 1.8 Theorems (Assumed; the proof language itself is not designed)

```ts
theorem sum_append(xs: number[], ys: number[]): sum(xs.concat(ys)) == sum(xs) + sum(ys)

function fastSum(xs: number[]): number {
  let total = 0
  for (let i = 0; i < xs.length; i = i + 1)
    invariant total == sum(xs.slice(0, i))
  { total = total + xs[i] }
  return total
}
theorem fastSum_is_sum(xs: number[]): fastSum(xs) == sum(xs)
```

A small kernel re-checks every proof. Automation and macros are untrusted.

### 1.9 Compile-time programming (Assumed)

Three tiers, each including the one before.

```ts
// 1. literal values in types
const m: "GET" = "GET"

// 2. total functions over literals, run while checking
const route = path`/albums/${Segment}/${Segment}`
type Params = ParamsOf(route)                      // [Segment, Segment]

// 3. the program's syntax as typed data
function where<T>(self: Query<T>, pred: Code<(t: T) => boolean>): Query<T>
orders->where(o => o.total > 1000)                 // the lambda arrives as a syntax tree, because the parameter asks for Code
```

Library-defined forms use one fixed shape that any function can be called with, so parsing never depends on imports:

```ts
test "albums are isolated" { … }
migration User(from: UserV1) { up(old) { … } }
```

---

## Part 2: Alchemy in the language

The example from the thread: an `Api` Worker routes requests to an `Album` Durable Object, and each album stores files in one R2 bucket.

### 2.1 A resource (Assumed)

A resource declaration is a value. Its attributes exist only once it is deployed, and the type says so.

```ts
export const Photos = R2.Bucket("Photos")
// Photos      : R2.Bucket
// Photos.name : Output<string>          exists once deployed, not before
```

### 2.2 An operation says what one call needs (Assumed)

This replaces a hand-written binding. Each operation computes, from the resource value and the *types* of its other arguments, exactly what one call requires.

```ts
module R2 {
  type Put<B: Bucket, Key: Type> = Need<{ action: "r2:put", bucket: B, key: patternOf(Key) }>
  type List<B: Bucket, Prefix: Type> = Need<{ action: "r2:list", bucket: B, prefix: patternOf(Prefix) }>

  function put<Key: string>(self: Bucket, key: Key, move body: Bytes): Effect<void, PutError, Put<self, Key>>
  function list<Prefix: string>(self: Bucket, prefix: Prefix): Effect<string[], ListError, List<self, Prefix>>
}

patternOf("config.json")                 // "config.json"
patternOf(`albums/${Segment}/${Segment}`)  // "albums/*/*"
patternOf(string)                        // "*"
```

`Need<…>` marks a requirement only a host can grant. A service such as `Queue` is a requirement a Layer provides.

### 2.3 The Durable Object and the Worker (Assumed: class syntax, asked for by Sam 2026-12-21)

A class is a named struct with methods. It can be nominal identity for a resource, and it can implement interfaces. There is no mutable inheritance: `extends` here names the kind of host the class is.

```ts
export class Album extends DurableObject {
  constructor(readonly name: Segment) {}

  do add(file: Segment, move body: Bytes): Effect<void, PutError> {
    _ <- Photos.put(`albums/${this.name}/${file}`, move body)->retry({ times: 3 })
  }

  do list(): Effect<string[], ListError> {
    const keys <- Photos.list(`albums/${this.name}/`)
    return keys
  }
}

export class Api extends Worker {
  static album <- Album                          // deploy: this script contains an Album namespace

  do fetch(req: Request) {
    const [album, file] <- Route.params(req, path`/albums/${Segment}/${Segment}`)
    if (req.method == "PUT") {
      _ <- Api.album.get(album).add(file, move req.body)
      return Response.empty(204)
    }
    const keys <- Api.album.get(album).list()
    return Response.json(keys)
  }
}

export default Stack("photos", [Api])
```

A class has three levels, one per phase, and each is a different `do` type, so the checker keeps them apart (Sam's preference for `static x <- X`, 2026-12-21; the type names are Assumed).

| Level | Written as | Type | Runs |
| --- | --- | --- | --- |
| What the host contains | `static album <- Album` | `Static` | In the compiler, as the declared foundation of the program |
| What an instance is built from | `constructor(…)` | `Construct` | Once per isolate or object wake-up |
| What it does | `do` methods | `Effect` | Per event |

`Static` (named by Sam, 2026-12-21) is the type of code that runs statically: the declared, verified foundation of the program, where infrastructure is defined and least privilege is inferred. It is total and reads nothing from outside except the stack's stated inputs, so the same source always declares the same structure. A value that only exists after deployment, such as a bucket's name, is an `Output` (Assumed, after Alchemy's `Output`).

`Album` on the right of `static album <- Album` is a `Static` value: yielding it into `Api` creates an instance of it inside that host. There is no lift from `Static` to `Effect`, so `const a <- Album` inside `fetch` is a type error: a resource cannot be created at run time.

A method that changes the object's in-memory state takes `mut this`. A Durable Object handles one event at a time, so exclusive access is what the platform already guarantees.

### 2.4 What the compiler works out

**Requirements, per method.** Run-time arguments are replaced by their types.

```ts
// Album.add  : (Segment, Bytes) => Effect<void, PutError, R2.Put<Photos, `albums/${Segment}/${Segment}`>>
// Album.list : () => Effect<string[], ListError, R2.List<Photos, `albums/${Segment}/`>>
// Api.fetch  : (Request) => Effect<Response, RouteError | PutError | ListError, DurableObject.Call<Album>>
```

**Reachability, from the entry point.** `Worker` and `DurableObject` take their handlers as code, so the deploy stage walks what each closure captures: `Api.fetch` reaches `Album`, whose methods reach `Photos`. The stack contains what its entry points reach. Nothing is listed by hand.

**Bindings, per host.** Each host has a rule for the kinds of need it can grant.

```ts
trait Grants<Host, N> {
  render(needs: Set<N>): Host.Contract
  law covers(needs: Set<N>): allows(render(needs), needs)                              // never under
  law least(needs: Set<N>, c: Host.Contract): allows(c, needs) => render(needs) <= c   // never over, for these needs
}

impl Grants<Worker, R2.Access> { … }
```

```ts
// rendered for the Api script (a Durable Object class lives in a Worker's script):
//   durable_object  Album   (+ class migration)
//   r2_bucket       Photos
//
// needed  : put under albums/*/*, list under albums/*/
// granted : read + write on all of Photos        <- the least a native R2 binding can express; the gap is reported
```

**The same source on AWS** would use `S3` operations and `impl Grants<Lambda.Function, IAM.Access>`, where the policy language can express the need exactly:

```ts
// Allow s3:PutObject  on arn:aws:s3:::<Photos>/albums/*/*
// Allow s3:ListBucket on arn:aws:s3:::<Photos>  when s3:prefix like albums/*/
```

**Enforcement inside the program.** `Api.fetch`'s requirement has no R2 entry, so it cannot touch `Photos` even though its script holds the binding. There is no ambient `env`.

### 2.5 Interface and implementation: swap the implementation, keep the policy exact (Assumed)

Two different mechanisms answer "which implementation?".

| | `trait` + `impl` | `interface` + `class` |
| --- | --- | --- |
| Chosen by | the type | whoever assembles the program |
| How many | one per type, program-wide | many; swapped per deployment or test |
| Shows up in | bounds on type parameters | the requirement parameter `R` |
| Examples | `Eq`, `Functor`, `Do`, `Grants` | `Storage`, `Clock`, `Payments` |

An `interface` is a contract other code depends on. A `class` that implements it is a Layer: its constructor parameters are what the Layer requires, resolved once when it is built.

```ts
export interface Storage {
  save(album: Segment, file: Segment, move body: Bytes): Effect<void, StorageError>
  list(album: Segment): Effect<string[], StorageError>
}

export class R2Storage implements Storage {
  do save(album, file, move body) {
    _ <- Photos.put(`albums/${album}/${file}`, move body)
  }

  do list(album) {
    const keys <- Photos.list(`albums/${album}/`)
    return keys
  }
}
// as a Layer: provides Storage, needs R2.Put<Photos, `albums/${Segment}/${Segment}`> | R2.List<Photos, `albums/${Segment}/`>

export class MemoryStorage implements Storage {
  constructor(private files: Shared<Cell<Map<string, Bytes>>>) {}
  …
}
// as a Layer: provides Storage, needs nothing from a host
```

A consumer names the interface, never an implementation:

```ts
export class Album extends DurableObject {
  constructor(readonly name: Segment, readonly storage: Storage) {}

  do add(file: Segment, move body: Bytes) {
    _ <- this.storage.save(this.name, file, move body)
  }

  do list() {
    const keys <- this.storage.list(this.name)
    return keys
  }
}

export default Stack("photos", [Api], { provide: [R2Storage] })
```

`Album` requires only `Storage`. Providing `R2Storage` removes that and adds the needs of its implementation, so the Worker's rendered bindings are the same as in §2.4. Providing `MemoryStorage` adds none, which is the test setup:

```ts
test "an album lists what was added" {
  const album = Album("holiday")
  _ <- album.add("a.png", move bytes)
  const keys <- album.list()
  expect(keys).toEqual(["albums/holiday/a.png"])
} with MemoryStorage
```

### 2.6 A property the platform cannot check

```ts
theorem isolated(a: Segment, b: Segment): a != b => disjoint(keysOf(Album(a)), keysOf(Album(b)))
```

With `name: string` this is false: `Album("x")` lists under `albums/x/`, which contains everything `Album("x/y")` writes. With `name: Segment` it follows from the requirements alone.

---

## What is not settled

| Area | Open point |
| --- | --- |
| Requirements | Whether they name the resource value (used here) or a type-level name |
| Stages | Whether stages are in the type (used here: `Static`, `Output`, `Construct`, `Effect`) or inferred; the names `Output` and `Construct` |
| Literals | Whether immutable literals always keep their exact type (used here) |
| Traits | Program-wide coherence; whether laws are required |
| Refinements | A fixed decidable fragment checked automatically, or everything to a solver |
| Data | `struct` as a named form separate from structural `type` |
| Classes | How a class receives its services (constructor, used here, or asked for in the body); whether `extends` is general or only names a host kind |
| Ownership | Call-site `mut`/`move` markers; the name `View`; region inference; borrows held across `<-` |
| `do` | How a type opts in (the `Do` trait's exact shape); which statements are allowed; compiling to state machines |
| Assignment | `let` and `xs[i] = v` as notation (used here), or no assignment and `move` only |
| Syntax extension | Block-call forms plus macros over quoted code (used here), or full grammar extension too |
| Proofs | The proof language and the kernel are not designed |
| Platforms | What to do when a platform cannot express a need: report the gap (used here), fail, or pick another mechanism |

Each of these has its precedents and costs laid out in [goals.md](./goals.md) and the [perspectives](./perspectives/overview.md).
