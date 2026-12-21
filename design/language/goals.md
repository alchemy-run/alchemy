# Goals

What the language is for, in Sam's words (2026-12-20), structured so the design can be checked against it. **This page states goals and the claims that need validating. It does not decide mechanisms.** Code is a sketch in a TypeScript-like surface that has not been designed yet.

Research this draws on: [perspectives/](./perspectives/), especially [effects](./perspectives/effects.md), [verification](./perspectives/verification.md), [metaprogramming](./perspectives/metaprogramming.md), [runtime](./perspectives/runtime.md) and [memory](./perspectives/memory.md); and [Cedar: policies as types](./languages/cedar/policies-as-types.md).

---

## Where this comes from

Three earlier attempts at the same idea, each fixing the previous one's limit. (Sam to correct this table where it misremembers.)

| Project | How infrastructure and code meet | How permissions are derived | Limit |
| --- | --- | --- | --- |
| Punchcard | One TypeScript program builds resources and runtime code | The author declares each function's dependencies | Declared by hand |
| Functionless | A compiler plugin turns function bodies into an AST | Read from call sites in that AST | Syntactic: breaks under variables, parameters, abstraction (the same limit [Wing](./languages/wing/phases.md) hit) |
| Alchemy (TypeScript + effect) | Effects, Layers, resources and bindings | A binding grants what its author wrote, when it is provided | Survives abstraction, but coarse: **at least** privilege, never under, often over |

## Premise

Stated by Sam, 2026-12-21. Every trade-off below is judged against it.

> When AI can write arbitrarily complex programs, the argument for trading performance for syntax becomes weaker and weaker.

The language should look and feel friendly, like TypeScript. It must also **perform like Rust**: it models memory, avoids a garbage collector, and does so without manual memory management. And it must **compile to JavaScript**, so it can run natively in the browser and work with the DOM directly, which WebAssembly cannot do.

Consequences for how choices are made: a cost at run time has to be visible in the source and chosen, never inserted silently; annotation burden counts for less than it would in a language written only by hand; and compiler diagnostics are an interface for agents as much as for people.

## The goals

| # | Goal |
| --- | --- |
| G1 | **One declarative language for the program and its environment.** General-purpose code, and the infrastructure it runs on, modelled as code, effects, resources and bindings. |
| G2 | **Least privilege, inferred.** IAM policies (bindings) are derived from types, not declared, and are the least that the code needs, while keeping G3. Decided 2026-12-21: configuration and secrets follow the same path. They are modelled on `effect/Config` with the key as a literal type, and a host wires what a handler reads like any other binding ([spec §16.9](./spec.md#169-configuration-and-secrets)). |
| G3 | **Abstraction is free.** Logic, infrastructure and permissions compose as functions, interfaces and effects. Wrapping a resource in a function or an interface must not lose or widen its permissions. Decided 2026-12-21: there are no Layers for now; a service is an interface, implemented by a function that returns closures, and passed as an ordinary argument. |
| G4 | **Closures are the entry points.** A closure can be serialized and shipped. From it the language can walk the lexical scope at run time (AST and types) to find the code, the resources and the bindings it reaches. Policy inference starts there. Decided 2026-12-21: this is library code, not a compiler feature. See [spec §10](./spec.md#10-closures) and [§16.5](./spec.md#165-bundling-and-serialization). |
| G5 | **Proof at Lean / Bend 2 level.** Theorems and formal verification strong enough to build Alchemy Domain, or any other verified framework, in the language. |
| G6 | **Looks and feels like TypeScript.** The syntax, AST, type system and extension system are free to be new. Decided 2026-12-21: a named function is declared with `func` (this replaces `function`, decided the day before), `export` is a modifier, anonymous functions are arrows, and a curried function puts each stage on its own line. There are no classes. Source files end in `.alch`, for now. |
| G7 | **Literals are exact, all the way down.** String literals and string templates are rich data whose literal content is known to the type system, including the string parts of a template (which TypeScript's `TemplateStringsArray` forgets). Documents embedded in code, as Alchemy AI does with prose templates, are typed by what they contain and mention. |
| G8 | **Compile-time programming over values, types and syntax.** Metaprogramming and type-level programming work on the literal values of the program, and on the program's own syntax tree as values and types, taken as far as dependent types and theorem proving allow. |
| G9 | **One sequencing syntax, defined in user land.** There is no `async`/`await` and no built-in effect type. A function whose body uses `<-` is written in sequencing syntax (decided 2026-12-21: no `do` keyword, it is inferred from `<-`), where `const x <- e` binds the result of a step, and that syntax works over any type that supplies the sequencing operations. `Effect<A, E, R>` is such a type, defined in a library; so are optional values, parsers, queries and anything else a user defines. Decided 2026-12-20. Open: how `<-` finds a type's operations, and which statements (loops, `try`, early `return`) are allowed inside. See [concepts §10](./concepts.md#10-free-monads-and-colors-defined-by-users). Decided 2026-12-21: `<-` is both the bind operator (`const x <- e`) and the eval operator (`<- e` as an expression); the trait behind it is `Monad`, with `pure` and `flatMap`, in a full hierarchy with laws; errors are first class, `throw` fails in the error channel, and catching, retrying and repeating are library functions used with the pipe, with no `try`/`catch` syntax. See [spec §5](./spec.md#5-sequencing-with--) and [§6](./spec.md#6-errors). |
| G10 | **Pipe is native.** Piping a value through a chain of functions is part of the language's syntax, not a library function, so it needs no dual data-first/data-last APIs and loses no inference or editor completion. Decided 2026-12-20: the operator is `->`. `x->f(a)` means `f(x, a)` for any function in scope, and it binds as tightly as the dot. The dot is for real members only, and `|` stays the union operator. `->` is therefore not available in types. |
| G11 | **A layered type system.** Higher-kinded types and a trait (type class) system, on a dependently typed core with refinement types, strong enough that policy inference is an ordinary function over types. Asked 2026-12-20; the layers and their open choices are being worked through. See [perspectives/type-systems.md](./perspectives/type-systems.md#type-classes-vs-canonicity). Added 2026-12-21: explicit typing is welcome (Sam: "I am ok with explicit typing, in fact I like it"), as long as the system is maximally expressive: higher-kinded, dependently typed, with refinement types, and with intersection types (`&`) alongside unions (`|`). Whatever is inferred or refined must not get in the way of optimal native code. Decided 2026-12-21: a trait that declares laws requires a proof of each from every instance, with `unproved` as a recorded escape. Notation traits such as `Add` declare none; lawful traits such as `Monoid` extend them. |
| G12 | **Two targets: fast native code and JavaScript.** The language compiles to native code through LLVM and to JavaScript, so the same program can run on a server and in the browser. In the browser it drives the DOM through a frontend framework with type-safe JSX whose element types are literal. Restated 2026-12-20. Open: whether records are structural as in TypeScript, and how that is laid out natively. Decided 2026-12-21: JSX is not built in. It is a library keyword written as a block, `html { <…> }` (G14). The frontend is one more host: a page calls its backend through a `Public<Remote<…>>` handle, and the types stop backend operations and secrets reaching the client ([spec §16.10](./spec.md#1610-the-browser-as-a-host), proposed). |
| G13 | **Data modelling is the type system.** A strong struct system in which a type is a schema: field constraints and cross-field invariants are refinements, shapes can depend on values, schema transformations (`Partial`, `Pick`, wire forms, patches, migrations) are ordinary functions on types, and codecs, validators and schema documents are derived from the type with laws relating them. Asked 2026-12-20 ("not totally sure, but I'd like to formalize that in the language"); the shape is being worked through. |
| G14 | **Syntax extensions live in user land.** A library introduces a keyword, such as `sql`, `md` or `html`, by giving an imported name a trait instance that turns its text into core syntax at compile time. The result is type-checked like hand-written code, and what a keyword expands to is visible, with its types, to the editor and to reflection. Decided 2026-12-21: keywords are the mechanism, used as a tagged template or as a block `name { … }`; JSX is one of them. Open: limits on keyword code running in the compiler and editor, and editor support inside a keyword's own text. See [spec §13](./spec.md#13-keywords-syntax-defined-by-libraries). Decided 2026-12-21: libraries can also define their own modifiers for `func`, `struct`, `type` and other declarations, by the same kind of trait ([spec §13.6](./spec.md#136-modifiers-on-declarations)). |
| G15 | **Purely functional.** Every function is a pure function; anything a program does is a value of a type such as `Effect`, written with `<-` (G9). Code used in types must also be total. Decided 2026-12-21 (this settles [open question 22](./design.md#open-question-22-purely-functional)). Open: whether local reassignment (`let`) is allowed as notation, and the memory model that goes with purity. |
| G16 | **Memory is modelled, with no garbage collector and no hidden reference counting.** A parameter is a read-only borrow by default; `mut` marks one the function updates in place, and `move` marks one whose ownership transfers (both decided 2026-12-21). Frees are decided at compile time. Sharing by reference count exists only where the source asks for it. On the JavaScript target the same rules hold and the host's collector does the freeing. Decided 2026-12-21: a borrow can be stored, and its lifetime is an ordinary value parameter (a region), as in `struct Lexer<r: Region> { src: view<r> string }`, not a separate kind of annotation. Open: whether the markers are required at call sites, how must-use (linear) values are declared, and how regions are inferred. See [perspectives/memory.md](./perspectives/memory.md) and [memory-concepts.md](./memory-concepts.md). |
| G17 | **Two phases, defined in a library.** `Construct` is code that runs at plan and deploy: it declares resources, places hosts and builds closures. `Effect` is code that runs in the deployed host. An `Effect` may run inside a `Construct`; a resource cannot be declared from an `Effect`. A value crosses from one to the other only by being captured in a closure, and must be serializable. Decided 2026-12-21, replacing the `Static`, `Output` and `Construct` stages and `static x <- X` of earlier the same day. See [spec §9](./spec.md#9-two-phases-construct-and-effect). |
| G18 | **Arbitrary overloading, through traits.** Operators, indexing, calls, literals, templates, iteration and sequencing are each defined by a standard-library trait that user types implement, so library types can use the language's own notation. Asked 2026-12-21. Open: how functions are overloaded by argument type, and how resolution stays fast and predictable. |
| G19 | **The compiler is general; the cloud is a library.** `Construct`, `Effect`, closure serialization, tree-shaking, bundling and policy inference are written in the language, over a small set of primitives: types as values that `match` can take apart, function values that expose their syntax and their captured variables, and source spans and symbols on every node. Decided 2026-12-21. See [spec §11.5](./spec.md#115-what-the-compiler-has-to-provide). |

Carried over from earlier in the thread and still wanted unless Sam says otherwise: union, mapped and derived structural types; total runtime reflection of types and code; typed JSX/DOM; typed dataframes; native code without a GC preferred, plus a JavaScript target.

## G2 stated precisely

"Least privilege" is two containments, and they are not equally hard ([Cedar: policies as types](./languages/cedar/policies-as-types.md), [perspectives/effects.md §2.17](./perspectives/effects.md#217-resource-lists-capture-sets-and-frames-as-permission-sets-added-with-batch-a)).

```ts
// (sketch) E is the effect row of a closure: the set of (action, resource, constraint) it may perform.
theorem covers(f: Closure<E>):  everyRequestOf(f) ⊆ allowedBy(policyOf(E))     // never under: what Alchemy has today
theorem least(f: Closure<E>):   ∀ p. covers(p, E) → allowedBy(policyOf(E)) ⊆ allowedBy(p)   // never over, relative to E
```

- **Never under** follows from type soundness: if the row over-approximates what the code does, a policy that covers the row covers the code.
- **Never over** is only ever "least for this row, in the policy language's patterns". What a program *actually* does at run time is undecidable, so the row is the unit of truth. The goal therefore becomes: **make the row as precise as the programmer's types**, and prove the generator adds nothing to it.

What makes Alchemy's row imprecise today, and what a row would need to carry instead:

```ts
// today (TypeScript + effect): R names a service class. The binding grants what its author typed.
const upload: Effect<void, PutError, S3.PutObject>

// goal (sketch): the row names the operation, the resource *value*, and a constraint on arguments.
const upload = (user: UserId, body: Bytes) =>
  photos.put(`users/${user}/avatar.png`, body)
// inferred: (UserId, Bytes) => void ! { S3.PutObject(photos, key: `users/${UserId}/avatar.png`) }

export const api = Lambda.Function(upload)
// deploy stage: policyOf(row) = Allow s3:PutObject on arn:aws:s3:::${photos.name}/users/*/avatar.png
```

That row mentions a value (`photos`) and a pattern over a value (`user`). A type that mentions values is a dependent type; here a restricted, decidable slice of one.

## G7 and G8 stated precisely

Where this comes from: an Alchemy AI process is written as a template whose holes mention tools, models and other processes, and its requirements are computed from those holes ([`packages/ai/src/Process.ts`](../../packages/ai/src/Process.ts)).

```ts
// today (TypeScript): the holes are typed, the text is not.
type Prose<Name> = <const Refs extends ReadonlyArray<unknown>>(
  strings: TemplateStringsArray,          // just string[]: the literal text is gone
  ...refs: Refs
) => InlineProcess<Name, Requires<Refs[number]>, Acts<Refs[number]>>

// goal (sketch): a template is a literal value; its type carries both the text and the holes.
const Research = Process("Research")`
  Answer one question using ${Grep} on ${Fast}.
`
// : Process<"Research", Template<["\n  Answer one question using ", " on ", ".\n"], [Grep, Fast]>>
```

In a dependently typed language there is no separate type-level language: a "type-level function" is an ordinary function the checker runs. That gives three tiers, each a superset of the one before.

```ts
// Tier 1: literal values in types. No macros.
const method = "GET"                         // : "GET"

// Tier 2: ordinary total functions over literals, run while checking.
const route = path`/users/${"id"}/posts/${"post"}`
type Params = ParamsOf(route)                // { id: string, post: string }; ParamsOf is a normal function

// Tier 3: the program's syntax as typed data.
const q = quote((o: Order) => o.total > 1000 && o.region == "EU")   // : Code<(o: Order) => boolean>
const sql = toSql(q)                         // a total function over the tree
theorem toSql_sound: ∀ q row. evalSql(toSql(q), row) = eval(q, row)
```

What bounds how far this can go, from the research:

| Limit | Evidence | What it implies |
| --- | --- | --- |
| Checking must terminate | Lean and Agda require total functions in types; [Zig](./languages/zig/metaprogramming.md) and [Blood](./languages/blood/metaprogramming.md) use step budgets | Check-time functions are total, or run under a stated budget |
| Reflecting on code can distinguish equal functions | [F\*](./languages/fstar/metaprogramming.md) makes quotes static for this reason; [C#](./languages/csharp/metaprogramming.md) and [Swift](./languages/swift/metaprogramming.md) make "closure as data" a distinct type | `Code<T>` is a different type from `T`; a plain closure does not expose its tree |
| Generated code must not widen the trusted base | [Lean 4](./languages/lean4/metaprogramming.md): macros and tactics are untrusted, the kernel re-checks their output; [Racket's Turnstile](./languages/racket/metaprogramming.md) has no such check | Metaprograms can be arbitrarily powerful if their output is re-checked |
| Types built from values need an inverse of reflection | [F\*](./languages/fstar/metaprogramming.md) states the round-trip law; [Agda](./languages/agda/metaprogramming.md) codes are provable; [Terra](./languages/terra/metaprogramming.md) is unchecked | Reify needs a law, not just an API |
| Compile-time I/O breaks caching and reproducibility | [Ship](./languages/ship/metaprogramming.md) records reads in a hash; Rust's `sqlx` needs an offline cache ([Rust](./languages/rust/metaprogramming.md)) | Reads at check time are recorded inputs |
| Type-level parsing gets slow and its errors unreadable | [PureScript](./languages/purescript/metaprogramming.md) (one instance lookup per character), [Haskell](./languages/haskell/metaprogramming.md) Servant errors | Functions over literals with user-written diagnostics, not constraint solving |

## Claims to validate (each needs a design and a proof or a counter-example)

| # | Claim | Nearest precedent | Known risk |
| --- | --- | --- | --- |
| C1 | Effect rows can be indexed by resource values and argument refinements | [Idris 2](./languages/idris2/type-system.md) (types computed by functions), [SPARK `Global`](./languages/spark/effects.md) (per-resource read/write lists), [Move `acquires`](./languages/move/effects.md) | Row equality and inference must stay decidable and readable |
| C2 | Rows flow through variables, parameters, interfaces and Layers without loss (G3) | [Koka](./languages/koka/effects.md) rows, [Effekt](./languages/effekt/effects.md) capture sets, [Flix](./languages/flix/effects.md) set formulas | Wing and Functionless lost this by being syntactic; rows fix it only if resources are tracked in types |
| C3 | A resource whose identity is known only at deploy time can appear in a type | [Cedar](./languages/cedar/type-system.md) templates filled at link time, [Vine](./languages/vine/type-system.md) inverse values, [Nix](./languages/nix/store.md) deriving paths | Needs stages in the type system |
| C4 | A closure's type records the capabilities and resources it captured, so shipping it is checked | [Effekt](./languages/effekt/effects.md) boxes, [Move](./languages/move/type-system.md) function values, [Unison](./languages/unison/runtime.md) | Type-class dictionaries and other hidden captures ([Haskell](./languages/haskell/metaprogramming.md)) |
| C5 | Shipped code is identified by a hash per definition, so unrelated edits do not invalidate it | [Unison](./languages/unison/tooling.md), [Ship](./languages/ship/tooling.md); counter-examples [BEAM](./languages/elixir/runtime.md), [Links](./languages/links/tiers.md) | Durable data across type changes |
| C6 | `policyOf` is an ordinary total function, proved to cover and to be least for its row | [Cedar](./languages/cedar/verification.md) (Lean model, differential testing) | The operation → IAM action table is trusted data with holes (`iam:PassRole`, cross-service calls) |
| C7 | Policy containment ("the new deploy grants nothing the old one did not") is decidable for generated policies | [Cedar](./languages/cedar/verification.md) analysis, AWS Zelkova in [aws-iam](./languages/cedar/aws-iam.md) | Only if the generator stays in a restricted pattern fragment |
| C8 | Runtime reflection over types and code can coexist with proofs | [Lean 4](./languages/lean4/metaprogramming.md), [F\*](./languages/fstar/metaprogramming.md) (quotes are static), [C#](./languages/csharp/metaprogramming.md) expression trees | Reflection on a closure's code breaks "equal functions behave equally" unless restricted |
| C9 | A small trusted kernel can check proofs while SMT and automation stay untrusted (G5) | [Lean 4](./languages/lean4/verification.md), [Rattle](./languages/rattle/verification.md), [Quint](./languages/tla/verification.md) trust flags | SMT instability ([Dafny](./languages/dafny/verification.md), [F\*](./languages/fstar/verification.md)) |
| C11 | A template literal is a value whose type carries its literal text and its holes, and functions over it run at check time (G7) | [Idris 2](./languages/idris2/metaprogramming.md) `printf`, [PureScript](./languages/purescript/metaprogramming.md) symbol parsing, [Effekt](./languages/effekt/effects.md) interpolation as an effect | Inference: when does a literal keep its exact type and when does it widen ([CUE](./languages/cue/type-system.md) never widens) |
| C12 | The program's syntax is typed data (`Code<T>`) that can be matched on at compile time and at run time, with a law relating a tree to the value it denotes (G8, G4) | [OxCaml](./languages/oxcaml/metaprogramming.md) typed quotes, [Scala 3](./languages/scala3/metaprogramming.md) quotes, [C#](./languages/csharp/metaprogramming.md) expression trees, [Lean 4](./languages/lean4/metaprogramming.md) | Hygiene, stage errors, and keeping proofs about plain closures valid |
| C13 | Metaprograms are untrusted and their output is re-checked by the kernel, so compile-time power does not cost soundness | [Lean 4](./languages/lean4/verification.md), [Rattle](./languages/rattle/verification.md) | Check time and error quality for large generated terms |
| C14 | A stored borrow's lifetime can be an ordinary value parameter (a region), checked without a separate lifetime language, and inferred in the common cases (G16) | [Rust](./languages/rust/memory.md) lifetimes; [ATS](./languages/ats/memory.md) and [Rattle](./languages/rattle/memory.md) for ownership in a dependent setting; [Scala 3](./languages/scala3/memory.md) capture sets | No studied language does it this way. Region inference, and borrows held across a `<-` step, are where Rust's own design struggled |
| C10 | A TypeScript surface (unions, literals, structural records, narrowing) can sit on a dependent core (G6) | [Elixir](./languages/elixir/type-system.md) set-theoretic types, [CUE](./languages/cue/type-system.md), [Typed Racket](./languages/racket/type-system.md); mapped types via [Idris 2](./languages/idris2/type-system.md) or rows ([PureScript](./languages/purescript/metaprogramming.md), [Ur/Web](./languages/urweb/metaprogramming.md)) | No studied language has inferred unions over a dependent core |

## What stays outside any guarantee

Stated now so the goal is not oversold.

- The operation → action table comes from AWS's published service reference, which is incomplete.
- Other policy layers decide a request too: SCPs, resource policies, permission boundaries.
- A row is an upper bound on behaviour. Code that takes a branch it never runs still gets that branch's permissions unless the branch is a separate closure or the condition is in the type.

## Open decisions the goals depend on

Listed in [design.md §16](./design.md#16-open-questions). The ones these goals force first: how rows are represented (C1, C2), where stages live (C3), what a closure is (C4, C5), and the trust model (C9).
