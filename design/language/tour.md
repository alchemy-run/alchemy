# Tour: what this language is and why

A high-level overview for someone new to the project. It gives the context and the main ideas; the detail, section by section and in code, is in [spec.md](./spec.md).

The language does not exist. **Every snippet here is a sketch, none has been compiled, and the syntax can still change.** Source files end in `.alch`, for now. Snippets are fenced as `ts` only so that they are highlighted.

---

## What it is

A general-purpose, purely functional language in which a program and the infrastructure it runs on are one piece of code. You write functions. Some of them declare resources, some of them run in a deployed host, and the types say which is which. From those types the libraries work out what to deploy, which code goes to which host, and the least permission each host needs.

It is meant to look and feel like TypeScript, check like a proof assistant, and run like Rust.

## Where it comes from

Three earlier projects tried the same idea. Each one fixed the limit of the one before. The full table is in [goals.md](./goals.md#where-this-comes-from).

| Project | How permissions are derived | Limit |
| --- | --- | --- |
| Punchcard | The author declares each function's dependencies | Declared by hand |
| Functionless | A compiler plugin reads call sites from the function's syntax tree | Breaks under variables, parameters and abstraction |
| Alchemy (TypeScript and Effect) | A binding grants what its author wrote, when it is provided | Survives abstraction, but grants more than the code needs |

Two things could not be fixed inside TypeScript:

- **Exact permissions.** TypeScript's types forget too much. A key built from a template, or a bucket passed through a function, loses the detail a least-privilege policy needs.
- **Proofs.** Alchemy Domain verifies user models by evaluating their TypeScript symbolically. Making that verifier reason through Effect took about 700 hand ports of library functions and refusals for most of JavaScript's value model ([README](./README.md#where-the-requirements-came-from)).

A language designed for both removes the workarounds.

## The premise

> When AI can write arbitrarily complex programs, the argument for trading performance for syntax becomes weaker and weaker.

So the language keeps a friendly surface but does not pay for it at run time. It models memory, has no garbage collector and no manual memory management, and compiles to native code and to JavaScript. JavaScript is a target so that the same language runs in the browser and drives the DOM.

## The main ideas

### One program for code and infrastructure

A function that declares resources returns a `Construct`. A function that runs in a deployed host returns an `Effect`. Both are library types. `<-` runs one step of either and binds its result.

```ts
// SaveReceipt.alch
type OrderId = `o-${string}`

struct Order {
  id: OrderId
  total: number
}

export func SaveReceipt<Prefix: string>(prefix: Prefix) => {
  const receipts <- S3.Bucket("Receipts", {})
  <- Lambda.Function("save", (order: Order) => {
    <- S3.putObject(receipts, `${prefix}/${order.id}.json`, encode(order))
  })
}
```

`S3.Bucket`, `S3.putObject`, `Lambda.Function` and `encode` are library functions ([spec §16](./spec.md#16-infrastructure-as-effects)).

The outer body runs at deploy and declares a bucket and a function. The inner arrow runs in Lambda, once per order. It reaches the bucket by capturing the variable `receipts`, as any closure would.

### Permissions come from the types

Literals and templates keep their exact type, and a variable has its own type, `typeof receipts`. So the type of the inner arrow above records exactly what it does:

```ts
(order: Order) => Effect<void, S3Error, S3.PutObject<typeof receipts, `${Prefix}/${OrderId}.json`>>
```

`Lambda.Function` reads that third parameter and writes the IAM policy: `s3:PutObject` on that one bucket, under that one key pattern. Nobody declares it. Wrapping the bucket in a function or an interface does not lose or widen it, because the need travels in the type ([spec §9.3](./spec.md#93-one-program-with-what-is-inferred), [§16.3](./spec.md#163-needs)).

### Two phases, separated by types

| Type | Runs |
| --- | --- |
| `Construct<A, E, D>` | At plan and deploy. Declares resources and places code in hosts. |
| `Effect<A, E, N>` | In the deployed host, per event. Can also run at deploy. |

The three parameters are the value, the errors and what is needed. A value crosses from deploy to run time only by being captured in a closure, and a captured value has to be serializable. Declaring a resource inside a handler, or capturing an in-memory value in one, is a type error ([spec §9](./spec.md#9-two-phases-construct-and-effect)).

### The compiler knows nothing about clouds

`Construct`, `Effect`, bundling, closure serialization and policy inference are all library code. The compiler provides a small set of general features, and the cloud is built from them ([spec §10](./spec.md#10-closures), [§11](./spec.md#11-reflection)):

- **Types are values.** A function can take a type and inspect it with `match`.
- **A function value is its syntax plus its scope.** A library can read the typed syntax tree of a closure and the values it captured. That is how `Lambda.Function` finds the code to ship and the values to send with it.
- **Traits with laws.** `<-` and `throw` are notation for the `Monad` trait, so any library type can use them. Each instance proves its laws or records them as unproved.

### Services are interfaces, implemented by functions

There are no classes and no dependency-injection layer. A service is an interface whose type parameters say what each method needs. An implementation is a function that returns a record of closures. It is passed as an ordinary argument ([spec §8](./spec.md#8-interfaces-and-functions)).

### Errors are first class

`throw` fails in the error channel of the surrounding `Effect` or `Construct`, so every error is in the type. There is no `try`/`catch` syntax. Catching, retrying and timeouts are library functions used with the pipe `->` ([spec §6](./spec.md#6-errors)).

### Syntax can be extended by libraries

A library can define a keyword, such as `sql`, `md` or `html`, and a modifier on declarations. What a keyword expands to is typed and visible in the editor. JSX is a keyword from a library, not part of the language ([spec §13](./spec.md#13-keywords-syntax-defined-by-libraries)).

### The browser is one more host

A page is a function placed in a `Site`, the same way a handler is placed in a Worker. It calls the backend through a typed handle passed as an argument, so there are no routes or client code to write. Each side ships only its own code.

```ts
// App.alch
export func App(): Construct<void, never, never> => {
  const store <- KV.Namespace("Todos", {})
  const todos <- Worker("api", KvTodos(store))
  const api <- Worker.expose(todos)
  <- Site("web", TodoPage(api))
}
```

`KV.Namespace`, `Worker`, `Worker.expose` and `Site` are library functions. `KvTodos` and `TodoPage` are the application's backend and page, defined in full in [spec §16.11](./spec.md#1611-a-frontend-and-a-backend-end-to-end).

### Proofs, and no garbage collector

Laws live on traits and theorems are written next to the code they describe. The goal is proof at the level of Lean and Bend 2, strong enough to build a verified framework such as Alchemy Domain ([spec §15](./spec.md#15-proofs)). Memory is handled by ownership: parameters are borrowed by default, and `mut` and `move` are written where a value is updated in place or handed over ([spec §7](./spec.md#7-ownership)).

## Where the design stands

The research is complete: 42 languages were studied from 8 perspectives ([README](./README.md)). The design is in its second draft. Each section of the spec is marked **decided** or **proposed**.

Settled in outline: the surface syntax, the two phases, errors, the trait hierarchy, services as functions, and the rule that the cloud is library code.

Not designed yet, and the largest risks:

- **The proof language and its kernel.** The goal is stated; the mechanism is not.
- **Performance.** `<-` compiles through a user-defined `Monad`, and code is linked at deploy. Both have to be reconciled with "performs like Rust".
- **Frontend state and reactivity**, authentication and server rendering.

The full list is in [spec §18](./spec.md#18-open-questions).

## Where to read next

- [spec.md](./spec.md): the design, section by section, in code.
- [goals.md](./goals.md): the goals in full and the claims the design has to validate.
- [concepts.md](./concepts.md) and [memory-concepts.md](./memory-concepts.md): the type-theory and memory terms used throughout.
- [perspectives/](./perspectives/overview.md): the research, one document per perspective.
