# Wing

> A statically typed, object-oriented language "for the cloud" in which one program holds both the infrastructure and the code that runs on it. It is built around one idea: every value and function belongs to a **phase**, preflight (runs once at compile time and synthesizes Terraform, CloudFormation or a local simulator) or inflight (runs after deployment), and the compiler connects the two, including the IAM permissions between them.

Made by Elad Ben-Israel (creator of the AWS CDK) at Monada, later Wing Cloud · first public release 2022-11; current `winglang` 0.85.51 on npm (2026-08-31), repository `main` at `bedcb17` (2026-10-07) · compiler in Rust shipped as WebAssembly inside a Node CLI; both phases emit JavaScript for Node 20 · **dormant**: the company shut down in April 2025; since August 2026 the original author lands occasional bug-fix sprints, with no maintenance commitment. Docs still say "pre-release".

Snippets are **(real)** (copied or abridged from the Wing repository, docs or compiler snapshots at `bedcb17`; path given) or **(sketch)** (written for this page, not compiled). Nothing was built or run.

## The pitch in one program

**(real)** `docs/docs/00-what-is-wing.md`, with comments added:

```wing
bring cloud;                                   // the portable cloud SDK

// Preflight: the top level runs at compile time and builds a tree of resources.
let queue = new cloud.Queue(timeout: 2m);      // an SQS queue on AWS; `2m` is a duration literal
let bucket = new cloud.Bucket();               // an S3 bucket
let counter = new cloud.Counter(initial: 100); // a DynamoDB-backed atomic counter

// `setConsumer` is a preflight method: it creates a Lambda and an event-source mapping.
// The `inflight` closure is the only code that runs in the cloud.
queue.setConsumer(inflight (body: str) => {
  let next = counter.inc();                    // inflight method on a preflight object
  let key = "myfile-{next}.txt";               // string interpolation
  bucket.put(key, body);                       // auto-awaited; no promises in user code
});
```

`wing compile -t tf-aws` turns this into Terraform JSON for a bucket, a queue, a table, a Lambda and its mapping, plus an IAM policy that grants the Lambda `dynamodb:UpdateItem` on that table and `s3:PutObject*` on that bucket and nothing else, because the closure calls only `inc` and `put`. The same file runs locally with `wing it` on a simulator that rejects any call the derived policy would not allow. No other language in this study derives least-privilege IAM from ordinary method calls with no annotation.

## What makes it different

### The phase is part of every type, and crossing it wrongly is a compile error

Preflight is the default; `inflight` on a closure, method, field, class or interface moves it to runtime. A function type carries its phase (`inflight (str): void`).

**(sketch)** assembled from several `tests/invalid/*.test.w` files; the error messages are **(real)**, from `tools/hangar/__snapshots__/invalid.ts.snap`:

```wing
bring cloud;
let b = new cloud.Bucket();

b.put("k", "v");
// error: Cannot call into inflight phase while preflight

inflight () => {
  new cloud.Bucket();
  // error: Cannot create preflight class "Bucket" in inflight phase
};

let run = (cb: inflight (num): num) => {};
run((n: num): num => { return n * 2; });
// error: Expected type to be "inflight (num): num", but got "preflight (n: num): num" instead
```

The checker guarantees that infrastructure is never created at runtime and runtime calls never run at deploy time. More: [phases.md §3](phases.md#3-what-the-compiler-rejects).

### One object, two APIs

A preflight class is a construct (a node in the CDK construct tree) with a second, runtime face. Preflight code sees only its preflight members; inflight code sees only its inflight members.

**(real)** `docs/docs/02-concepts/01-preflight-and-inflight.md` (abridged):

```wing
class ReplayableQueue {
  queue: cloud.Queue;
  bucket: cloud.Bucket;
  counter: cloud.Counter;

  new() {                                           // preflight constructor: provisions three resources
    this.queue = new cloud.Queue();
    this.bucket = new cloud.Bucket();
    this.counter = new cloud.Counter();
  }

  setConsumer(fn: inflight (str): str) { this.queue.setConsumer(fn); }   // preflight

  inflight push(m: str) {                           // runtime
    this.queue.push(m);
    this.bucket.put("messages/{this.counter.inc()}", m);
  }
}
```

The compiler emits the inflight half as a separate JavaScript "client" class, so preflight code never enters the Lambda bundle.

### Captured values are lifted: data is copied, resources become clients

**Lifting** is Wing's word for using a preflight value inside inflight code. Data is serialized into the bundle as a literal after all preflight code has run; a resource becomes a client built from environment variables.

**(sketch)** combining the doc comment in `packages/@winglang/sdk/src/std/resource.ts` with the **(real)** error from `tests/invalid/un_mut_lifted_objects.test.w`:

```wing
let arr = MutArray<str>["hello"];

new cloud.Function(inflight () => {
  for x in arr { log(x); }   // logs "hello" and "world": the copy is taken at synthesis
  arr.push("!");             // error: Member "push" does not exist in "Array"
});

arr.push("world");           // still preflight
```

A captured `MutArray` is typed `Array` inflight, so the compiler rejects writes that would silently diverge between hosts. More: [phases.md §6.2](phases.md#62-what-can-be-captured).

### Permissions come from the methods you call

While lifting, the compiler records which inflight methods each closure calls on each lifted object (**lift qualification**). At synthesis each resource's `onLift(host, ops)` turns that list into IAM statements and environment variables on the host.

**(real)** generated preflight code and Terraform for `tests/valid/hello.test.w`, abridged:

```js
get _liftMap() {
  return ({ "handle": [ [bucket, ["put"]] ], "$inflight_init": [ [bucket, []] ] });
}
```

```json
{"Action": ["s3:PutObject*", "s3:Abort*"],
 "Resource": ["${aws_s3_bucket.Bucket.arn}", "${aws_s3_bucket.Bucket.arn}/*"]}
```

The analysis is transitive through user classes (`handle` → `putFile` → `bucket.put`), and libraries add new resources by writing their own `onLift`. More: [phases.md §6.3–6.5](phases.md#63-lift-qualification).

### When the analysis cannot see the receiver, a `lift` block says so

Qualification is syntactic: the receiver must be a visible preflight reference. A preflight object in an inflight variable is an error unless a `lift` block names the objects and operations.

**(sketch)** combining `tests/valid/explicit_lift_qualification.test.w` with the **(real)** error from `tests/invalid/resource_captures.test.w`:

```wing
let bucket1 = new cloud.Bucket() as "b1";

class Foo {
  pub inflight method() {
    let b = bucket1;
    b.put("k", "v");
    // error: Expression of type "Bucket" references an unknown preflight object,
    //        can't qualify its capabilities

    lift { bucket1: [put, delete] } {   // grant exactly these ops, then trust the block
      let b1 = bucket1;
      b1.put("k2", "v2");
      b1.delete("k2");
    }
  }
}
```

The op names are checked against the object's inflight members; the body is not, so a missing grant fails at run time. Added in 2024-05 (#6400).

### Tests are inflight code, run on the simulator or a real cloud

A `test` block is an inflight closure; each test gets a fresh copy of the application and exactly the permissions its body's calls produce.

**(real)** `docs/docs/02-concepts/04-tests.md`:

```wing
bring cloud;
let b = new cloud.Bucket();

test "bucket list should include created file" {
  b.put("file", "lorem ipsum");
  assert(b.list().length == 1);
}

test "bucket starts empty" {
  assert(b.list().length == 0);
}
```

`wing test` runs this in milliseconds on `sim`; `wing test -t tf-aws` runs `terraform apply`, the tests, and `destroy` (the docs show 1m31s for one test). More: [tooling.md §3](tooling.md#3-the-test-runner).

### Resources are portable; platforms pick and police the implementation

`cloud.Bucket` is abstract. A **platform** (`sim`, `tf-aws`, `tf-gcp`, `tf-azure`, `awscdk`, or a local `*.wplatform.js`) chooses the implementation and may rewrite or validate the synthesized output.

**(real)** `docs/docs/03-platforms/01-understanding-platforms.md`:

```js
exports.Platform = class MyPlatform {
  validate(config) {
    for (const bucketEntry of Object.keys(config.resource.aws_s3_bucket)) {
      const bucket = config.resource.aws_s3_bucket[bucketEntry];
      if (!bucket.versioning.enabled) {
        throw new Error(`Bucket ${bucketEntry} does not have versioning enabled`);
      }
    }
  }
}
```

Organisation policy lives beside the program, not in it; the hook sees untyped JSON. AWS is "fully supported", GCP and Azure partially. More: [metaprogramming.md §5](metaprogramming.md#5-platforms-programs-over-the-synthesized-output).

### Immutable by default, with mutation costing an extra word

`let` cannot be reassigned, collections and `Json` are immutable, and mutable versions have their own types.

**(real)** `docs/api/05-language-reference.md` §1.1.2, §1.6, §3.5 (lines combined):

```wing
let n = 10;
n = 11;                           // error: Variable is not reassignable
let var sum = 0;                  // `let var` opts in
for item in [1, 2, 3] { sum = sum + item; }

let ym = MutArray<num>[1, 2, 3];  // mutable array
let m  = {"a" => 1, "b" => 2};    // immutable Map<num>; parameters opt in with `var` too
```

Checked statically only: the emitted JavaScript freezes nothing. More: [type-system.md §5](type-system.md#5-immutability-by-default).

### JSON is a built-in type, and structs validate it

`Json` is a primitive with literal syntax; every struct gets a compiler-derived JSON Schema behind `fromJson`.

**(real)** language reference §1.1.4.7:

```wing
struct Contact { first: str; last: str; phone: str?; }

let p = Json { first: "Wing", phone: 1234 };
Contact.fromJson(p);
// RUNTIME ERROR: unable to parse Contact:
// - field "last" is required and missing
// - field "phone" is expected to be a string, got number.
let c = Contact.tryFromJson(p);   // Contact?, nil on mismatch
```

`Json` is also the escape hatch for what the type system cannot say (no unions, no user generics). More: [metaprogramming.md §2](metaprogramming.md#2-derived-structural-types-struct--json-schema).

### Inflight is asynchronous, and every call is awaited for you

The compiler inserts `await` before every inflight call. Users never see a promise, and two calls in one function never overlap; parallelism goes through infrastructure (`invokeAsync`, queues, topics).

**(real)** emitted code, `capture_resource_and_data.test.w_compile_tf-aws.md`:

```js
async handle() {
  (await $res.put("file.txt", "world"));
  $helpers.assert($helpers.eq((await $res.get("file.txt")), "world"), "res.get(\"file.txt\") == \"world\"");
  (await $queue.push("spirulina"));
}
```

`await`, `defer` and `Promise<T>` are in the grammar and rejected as unimplemented (#116, #529). More: [effects.md §2](effects.md#2-inflight-is-implicitly-async).

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| Infrastructure and runtime code in one typed file | Phase is part of every function and member type | No phase-polymorphic helpers: `unphased` is rejected (#435), so shared utilities are written twice |
| Least-privilege IAM with no policy written by hand | Lift qualification turns called method names into `onLift` grants | The analysis only sees syntactic receivers; parameters, collections and `if let` break it |
| Local runs that catch missing permissions | The simulator enforces the same grants on every call | A second implementation of every resource, with fidelity gaps |
| No cross-stage aliasing bugs | Captures are copies, typed immutable | Large captured data is inlined into every bundle |
| One program for AWS, GCP, Azure or a simulator | Abstract `cloud.*` resources plus platforms | GCP and Azure coverage is partial; platform hooks see untyped JSON |
| Tests that run locally and against the real cloud | `test` blocks are inflight closures | A cloud test is a full `terraform apply` and `destroy` |
| The whole CDK/CDKTF ecosystem | `bring` imports any JSII library | The type system is JSII-shaped: no user generics, no unions, string exceptions |

## Where it falls short

- The project is dormant: no company, no releases between 2025-02 and 2026-08, 880 open issues. [assessment](assessment.md#status-as-of-2026-12-20)
- Passing a resource to an inflight function, or holding resources in a collection, is a compile error (#7037). [phases.md §11.3](phases.md#113-what-wing-could-not-express)
- Calls through an `inflight interface` are not qualified: the program compiles and fails at run time with a permission error (#6673). [phases.md §13](phases.md#13-pain-points-reported-by-users-and-maintainers)
- No user generics (#104), no unions or algebraic data types (#977), no pattern matching. [type-system.md §11](type-system.md#11-what-the-type-system-lacks)
- Exceptions are strings: `catch e` binds `e: str`, so error recovery is string matching. [effects.md §1](effects.md#1-errors)
- Immutability and `extern` signatures are trusted, not enforced, at run time. [type-system.md §12](type-system.md#12-soundness-summary)
- Wing never deploys: state, diffing and apply belong to Terraform or CloudFormation, and refactors can rename state keys. [runtime.md §4](runtime.md#4-deployment-and-state-are-delegated)
- The Wing Console is source-available (no commercial use), not MIT. [tooling.md §4](tooling.md#4-the-wing-console)

## Try reading this

**(real)** `docs/examples/basic-auth-api.md`, abridged: logging and the `authHeaderPresent` helper removed, `authHeader` shortened (the original returns `authHeader!`). An API route protected by a user-defined class whose inflight method the route calls.

```wing
bring cloud;
bring util;

struct Credentials {
  username: str;
  password: str;
}

class BasicAuth {
  user: str;
  password: str;

  new(user: str?, password: str?) {
    this.user = user ?? "admin";
    this.password = password ?? "admin";
    nodeof(this).icon = "lock-closed";          // Console metadata on the construct node
  }

  pub inflight verify(req: cloud.ApiRequest): bool {
    try {
      let credentials = this.authCredentials(this.authHeader(req.headers));
      return credentials.username == this.user && credentials.password == this.password;
    } catch e {
      log("exception caught {e}");               // e: str
      return false;
    }
  }

  inflight authCredentials(header: str): Credentials {
    let auth = util.base64Decode(header.split(" ").at(1));
    let parts = auth.split(":");
    return Credentials { username: parts.at(0), password: parts.at(1) };
  }

  inflight authHeader(headers: Map<str>?): str {
    let var authHeader = headers?.tryGet("Authorization");
    if (authHeader == nil) {
      authHeader = headers?.tryGet("authorization");
    }
    if let h = authHeader { return h; }
    throw("no auth header");
  }
}

let auth = new BasicAuth() as "Basic auth verification";   // `as` sets the construct id
let api = new cloud.Api() as "Users API";

api.get("/user", inflight (req) => {             // req: cloud.ApiRequest, inferred
  if !auth.verify(req) {
    return { status: 401, headers: { "Content-Type" => "text/plain" }, body: "Unauthorized" };
  }
  return {
    status: 200,
    headers: { "Content-Type" => "text/plain" },
    body: Json.stringify({ "firstname": "David", "lastname": "Boyne" }),
  };
});
```

The route lifts `auth` qualified with `verify`; `BasicAuth` touches no resource, so the Lambda behind `/user` gets no extra IAM. The inflight fields `user` and `password` are preflight strings copied into the bundle.

## Where to go next

| Page | Answers |
| --- | --- |
| [syntax](syntax.md) | Every construct of the surface syntax, checked against the tree-sitter grammar and the language reference |
| [assessment](assessment.md) | Status and history, ideas worth studying, weaknesses, open questions, sources |
| [phases](phases.md) | Preflight and inflight in depth: phase rules, every phase error, lifting, lift qualification, `onLift`, generated JavaScript, bundling, the simulator, comparison with Alchemy and with staged languages |
| [type-system](type-system.md) | Primitives, containers, `Json`, structs, classes, interfaces, enums, optionals, immutability, phase in types, generics, gaps and soundness holes |
| [metaprogramming](metaprogramming.md) | Preflight as compile-time execution, struct ↔ JSON Schema, `@type` reflection, platforms, JSII and `extern`, intrinsics |
| [effects](effects.md) | String exceptions, implicit async, phases as a colour, concurrency through resources, lifecycle hooks, permissions as an inferred effect |
| [runtime](runtime.md) | The compiler pipeline, WASM, how preflight is executed, synthesis, the SDK per target, delegated deployment, the simulator and Console |
| [memory](memory.md) | Node/V8 GC, where each value lives, capture by copy, immutability without freezing, closures, concurrency |
| [tooling](tooling.md) | The `wing` CLI, language server, test runner and cloud snapshots, the Console, winglibs and packaging |
