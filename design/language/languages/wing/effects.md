# Wing: effects, errors and concurrency

Back to [overview](overview.md).

Wing has no effect system. Errors are untyped JavaScript exceptions whose payload is a string; there is no `Result`, no typed error channel and no checked exceptions. Preflight is synchronous; inflight is asynchronous, and the compiler inserts `await` before every inflight call, so users never see promises and cannot run two inflight calls concurrently within one function. What Wing does have is a **two-valued colour**, the phase, which marks every function as deploy-time or runtime and forbids calls across it ([phases.md](phases.md)), and an **inferred permission set**: for each inflight closure, the compiler computes which operations it calls on which preflight resources and turns that into IAM. That set behaves like a coarse effect annotation, but it lives outside the type system, is computed by a syntactic analysis, and covers only calls on lifted preflight objects. Lifecycle is delegated: the provisioning engine owns create/update/delete, and runtime resources have only `inflight new` and a few SDK hooks (`cloud.Service` stop closures, `sim.Resource.onStop`, `cloud.OnDeploy`).

Snippets are **(real)** (copied or abridged from the Wing repository at `bedcb17` or its docs, path given) or **(sketch)** (written here, not compiled).

---

## 1. Errors

`throw` takes a string; `try`/`catch`/`finally` works as in JavaScript; the caught value is the error's message.

**(real)** `tests/valid/try_catch.test.w` (abridged):

```wing
let var x = "";
try {
  throw "hello";
  x = "no way I got here";
} catch e {
  assert(e == "hello");
  x = "caught";
} finally {
  assert(x == "caught");
  x = "finally";
}
```

**(real)** `packages/@winglang/wingc/src/jsify.rs` (abridged) and `type_check.rs`:

```rust
StmtKind::Throw(exp) => code.line(new_code!(&statement.span, "throw new Error(", self.jsify_expression(exp, ctx), ");")),
// catch: `catch ($error_e) { const e = $error_e.message; … }`
// type checker: the exception variable is defined with type `self.types.string()`
```

| Source of failure | How it surfaces | Phase behaviour |
| --- | --- | --- |
| `throw "msg"` | `Error(msg)`; `catch e` gives `e: str` | "An uncaught exception in preflight causes a compilation error, while an uncaught exception in inflight causes a runtime error" |
| `assert(cond)` | Throws `assertion failed: …` | Preflight assert fails `wing compile` |
| `x!` on `nil` | Throws | |
| `arr[42]` out of bounds | Throws | |
| `S.fromJson(j)` mismatch | Throws with a field-by-field message; `tryFromJson` returns `nil` | |
| SDK client errors (S3, SQS…) | Whatever the client throws; the type is erased to the message | |
| Missing permission in the simulator | Throws `Resource "…" does not have permission to perform operation "put" on resource "…"` | Only on `sim` |
| Failing `$inflight_init` | Since #5948, thrown at the first method call so `try` can catch it | |

The 2023 spec described `panic(...)` as a fatal call "that dumps the trace + a core dump"; it is not implemented. Because `catch` binds only the message, an inflight handler cannot distinguish a `NoSuchKey` from an `AccessDenied` except by string matching. `Bucket.tryGet`, `tryDelete`, `tryFromJson` and similar `try*` methods returning `T?` are the SDK's substitute for typed failures.

---

## 2. Inflight is implicitly async

"`preflight` implies synchronous execution. `inflight` implies asynchronous execution. Contrary to JavaScript, any call to an async function is implicitly awaited in Wing" (language reference §1.13). Every inflight method compiles to an `async` JS method, and every call inside inflight code gets an `await`.

**(real)** `packages/@winglang/wingc/src/jsify.rs`:

```rust
let auto_await = match ctx.visit_ctx.current_phase() {
	Phase::Inflight => "await ",
	_ => "",
};
```

**(real)** emitted inflight code, `capture_resource_and_data.test.w_compile_tf-aws.md`:

```js
async handle() {
  $helpers.assert($helpers.eq($data.size, 3), "data.size == 3");
  (await $res.put("file.txt", "world"));
  $helpers.assert($helpers.eq((await $res.get("file.txt")), "world"), "res.get(\"file.txt\") == \"world\"");
  (await $queue.push("spirulina"));
}
```

The spec's `defer` (take a promise without awaiting) and `await`, and a `Promise<T>` type, are in the grammar and rejected by the parser as unimplemented (#116, #529). So inside one inflight call, operations are strictly sequential. Parallelism is expressed only through infrastructure: `fn.invokeAsync(payload)` ("returns immediately while the function is running"), `queue.push`, `topic.publish`.

**(real)** `docs/by-example/14-async-functions.md` (abridged):

```wing
let longTask = new cloud.Function(inflight () => {
  util.sleep(30s);
  log("done!");
});

new cloud.Function(inflight () => {
  longTask.invokeAsync("");   // invokes async
  log("task started");        // continue to execute
}) as "Invoke Me";
```

Asked on Hacker News whether inflight code is async, the creator answered "all inflight code is async by default" (Show HN thread, 2023-12).

---

## 3. Phases as a coarse colour

**Function colouring** is the observation that some functions can only be called from functions of the same kind (async from async). Wing has two colours, and the colour is the phase, not async-ness (that follows from the phase).

| Colour system | Values | Where in the type | Polymorphic | Checks |
| --- | --- | --- | --- | --- |
| Wing phase | preflight, inflight (independent: compiler-internal only) | Every function, method, field, class | No (`unphased` rejected, #435) | Calls, `new`, reassignment, member visibility across phases |
| Alchemy `RuntimeContext` | Effects requiring `RuntimeContext` vs not | The `R` channel of the inner Effect a binding returns | Yes: code not requiring it runs in both phases | Only that runtime-only effects are not run where `RuntimeContext` is absent |
| Effect rows (Unison, Ship, [design.md §7.1](../../design.md#71-rows)) | Arbitrary sets of operations | Function types | Row polymorphism | Every operation performed |

**(sketch)** the same capability in the three styles:

```wing
// Wing: phase only; what the closure may do is inferred later from call sites
let f = inflight (k: str): str => { return photos.get(k); };
```

```ts
// Alchemy: the capability is acquired in Construction; the runtime call is coloured by RuntimeContext
const getObject = yield* S3.GetObject(photos)
const f = (k: string) => getObject({ Key: k })   // Effect<GetObjectOutput, GetObjectError, RuntimeContext>
```

```
// row style (design.md §11.2): the operation and resource are in the type
fn f(k: Text) -> Bytes needs { S3.GetObject(Photos, k) }
```

Wing's colour is enough to stop infrastructure being created at runtime and runtime calls being made at deploy time, which Alchemy's types do not stop. It says nothing about what a runtime function does: an inflight closure may make any HTTP call, read any file, spawn processes through `extern` JS or `util.exec`, and none of that is visible in its type or its policy.

---

## 4. Concurrency

Wing has no threads, actors, channels or STM in the language. Inflight code "can also be executed multiple times and on different machines in parallel" (concepts doc); each execution is a separate Node process with its own copy of every captured value, so there is no shared memory to race on ([memory.md](memory.md#11-concurrency)). Coordination goes through resources.

| Need | Wing answer |
| --- | --- |
| Atomic counter | `cloud.Counter.inc()` (DynamoDB `UpdateItem` on AWS) |
| Work queue | `cloud.Queue.push` / `setConsumer` |
| Fan-out | `cloud.Topic.publish` / `onMessage` |
| Fire and forget | `cloud.Function.invokeAsync` |
| Polling for an async effect | `util.waitUntil(predicate, timeout:, interval:)` (defaults 1 minute, 100 ms) |
| Serialized access in a simulated resource | `sim.Resource`: "its `inc` and `peek` methods are always called serially, even if requests are made concurrently" |

The roadmap's "Asynchronous Execution Safety Model", "Distributed concurrency primitives" and "Distributed data structures" (language reference §6.5) were not started.

---

## 5. Resource lifecycle

Wing splits lifecycle by phase: **provisioning** (create, update, replace, delete of cloud resources) is not in the language at all; it belongs to Terraform or CloudFormation, run by the user or by `wing test -t tf-aws`. **Runtime** lifecycle is limited to construction of clients and a few SDK resources with explicit start/stop.

| Hook | Phase | Runs | Source |
| --- | --- | --- | --- |
| `new(…)` | preflight | Once per compile, builds the construct | language reference §3.2 |
| `inflight new()` | inflight | Once per client instance (≈ per host process and lift path, #3244), lazily before the first method call | §3.3; `core/inflight.ts` `forV2` |
| `cloud.Service(inflight () => { …; return () => { … }; })` | inflight | Start on deploy/sim start; the returned closure runs on stop | `docs/api/04-standard-library/cloud/service.md` |
| `sim.Resource` backend `new(ctx)` / `onStop()` | inflight, `sim` only | Simulator start/stop | `sdk/src/target-sim/resource.md` |
| `cloud.OnDeploy(inflight () => { … }, executeBefore:, executeAfter:)` | inflight | Each deployment (a Lambda invoked by Terraform/CFN on AWS) | `cloud/on-deploy.md` |
| `std.Resource._preSynthesize()` | preflight (SDK) | After the tree is complete; where lifting and bundling happen | `std/resource.ts` |

**(real)** `docs/api/04-standard-library/cloud/service.md`:

```wing
new cloud.Service(inflight() => {
  let server = startHttpServer();
  log("Service started...");
  return () => {
    log("Service stopped...");
    server.close();
  };
});
```

There is no scope, `defer`, `using` or finalizer construct for runtime resources inside a handler; cleanup is `try`/`finally`. On Lambda, nothing runs when the instance is frozen or killed. Stateful resources and refactoring ("When refactoring code and resources are moved around, their Terraform identifier could change") are an open problem (FAQ "How does Wing handle state?", #901).

---

## 6. Permissions as an inferred effect

For each inflight closure Wing computes a map from preflight object to operation names, `{ bucket: ["put"], counter: ["inc"] }`, and each object's `onLift` turns it into permissions and environment variables on the host ([phases.md](phases.md#63-lift-qualification)). Read as an effect system, that map is the closure's **effect set**, restricted to one kind of effect (calls on lifted objects).

**(real)** generated, `capture_resource_and_data.test.w_compile_tf-aws.md`:

```js
get _liftMap() {
  return ({
    "handle": [
      [data, ["size"]],
      [queue, ["push"]],
      [res, [].concat(["put"], ["get"])],
    ],
    "$inflight_init": [ [data, []], [queue, []], [res, []] ],
  });
}
```

| Property | Wing's inferred set | Effect rows ([design.md §11.2](../../design.md#112-iam-from-effect-rows)) | Alchemy capability bindings |
| --- | --- | --- | --- |
| Where it lives | Generated `_liftMap`, not in types | Function types | The Layer graph; the set of `Binding.Service`s yielded in Construction |
| How it is computed | Syntactic: receiver must be a preflight reference at the call site | Type inference with row unification | By execution of Construction (`host.bind` calls), recorded on the Stack; `CapabilityGraph` records which frame acquired which binding |
| Granularity | Object × method name | Operation × refined resource argument (e.g. key prefix) | Object × binding (one binding may grant several IAM actions) |
| Through parameters, variables, collections | Lost → compile error or `lift` block (#7037, #5636) | Preserved (rows travel with the type) | Preserved (clients are values) |
| Through interfaces | Lost silently → runtime permission error (#6673) | Preserved if the interface mentions the row | Preserved |
| Unused capability | Never granted | Never inferred | Granted if bound, even if never called |
| Covers arbitrary I/O | No (only lifted objects) | Yes, if every builtin is an operation | No (only bindings) |
| Checked at runtime | Simulator only | n/a | `CapabilityGraph` policy per tool call; IAM |
| Mapping to cloud policy | `onLift` per resource per platform, hand-written | Derived from operation types | Each binding Layer's literal action list |

[Unison's](../unison/effects.md#the-deployments-ability-row-is-the-capability-set) `Cloud.deploy` fixes a closure's allowed abilities by its type, and [Ship](../ship/effects.md) uses closed effect rows as architecture rules; both are type-level. Wing's version is the only one in this study that infers resource-level permissions without the programmer writing any capability, and it shows the limit of doing so syntactically.

---

## Options this suggests

| Option | Gain | Cost |
| --- | --- | --- |
| Phase as a colour that forbids infrastructure creation at runtime (Wing) | Static guarantee Alchemy lacks | Needs a phase-independent colour for shared helpers |
| Auto-await everything (Wing) | No promise plumbing | No intra-function concurrency; a language-level `par`/fork is then required later |
| Exceptions as strings (Wing) | Simple JS interop | No typed recovery; errors become string matching |
| Infer permissions from call sites (Wing) | Zero annotations | Fragile under abstraction; needs explicit escape hatches |
| Make permissions an effect row | Survives abstraction; computable policy; diffable | Signatures carry capabilities; row polymorphism required |
| Lifecycle hooks as closures returned from start (`cloud.Service`) | Natural context passing to cleanup | Not a general scope mechanism |

---

## Sources

Repository `https://github.com/winglang/wing` at `bedcb175ec26`, read 2026-12-20:

- Docs: `docs/api/05-language-reference.md` §1.9, §1.13, §2.8, §6.5; `docs/docs/02-concepts/01-preflight-and-inflight.md`; `docs/by-example/14-async-functions.md`, `20-sleep.md`, `32-testing.md`; `docs/api/04-standard-library/cloud/service.md`, `on-deploy.md`, `function.md`; `packages/@winglang/sdk/src/target-sim/resource.md`; `docs/docs/999-faq/071-state-handling.md`
- Spec: `docs/contributing/999-rfcs/2023-06-12-language-spec.md` (`panic`, `defer`/`await`)
- Compiler: `packages/@winglang/wingc/src/jsify.rs` (auto-await, throw, try/catch), `type_check.rs` (`type_check_try_catch`), `parser.rs` (`UNIMPLEMENTED_GRAMMARS`)
- SDK: `packages/@winglang/sdk/src/core/inflight.ts`, `util/util.ts` (`waitUntil`, `sleep`, `env`), `cloud/service.ts`, `std/resource.ts`
- Tests and snapshots: `tests/valid/try_catch.test.w`; `tools/hangar/__snapshots__/test_corpus/valid/capture_resource_and_data.test.w_compile_tf-aws.md`
- Issues: #116, #529, #435, #3244, #5948, #6673, #7037, #5636, #901
- [Show HN: Winglang](https://news.ycombinator.com/item?id=38545538) (async answer, read via a summary)
- In this repo: [typescript-effect/effects.md](../typescript-effect/effects.md), [unison/effects.md](../unison/effects.md), [ship/effects.md](../ship/effects.md), [design.md](../../design.md), `packages/alchemy/src/CapabilityGraph.ts` (module doc)

Not verified: behaviour of SDK client errors on each platform (not traced); that `inflight new` runs exactly once per process in all hosts (inferred from `forV2` and #3244).
