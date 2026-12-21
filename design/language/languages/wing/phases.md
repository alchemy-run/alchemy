# Wing: preflight and inflight

Back to [overview](overview.md).

Wing splits every program into two **phases** (Wing's word for execution stages). **Preflight** code runs once, in Node, during `wing compile`; it builds a tree of CDK constructs and synthesizes Terraform, CloudFormation or a simulator manifest. **Inflight** code is compiled to separate JavaScript files, bundled with esbuild per compute host, and runs after deployment. The phase is part of every function, method, field, class and interface type, so crossing it the wrong way is a type error. The bridge between the phases is **lifting**: a preflight value referenced from inflight code is serialized into the inflight bundle (data) or replaced by a runtime client (resources). While lifting, the compiler records which inflight methods each closure calls on each lifted object (**lift qualification**), and at synthesis each resource's `onLift(host, ops)` hook turns those method names into IAM statements and environment variables on the host. This page shows the rules, the compiler and SDK code that implement them, the JavaScript they emit, and how the design compares with Alchemy's Construction phase and Bindings and with staged programming in Zig, Scala 3, Lean and Unison.

Snippets are **(real)** (copied or abridged from the Wing repository at `bedcb17`, path given) or **(sketch)** (written here, not compiled).

---

## 1. The two phases in one example

The top level of an entrypoint file is preflight. The `inflight` closure is runtime code; everything else runs at compile time.

**(real)** `tests/valid/hello.test.w`:

```wing
bring cloud;

let bucket = new cloud.Bucket();
let queue = new cloud.Queue();

queue.setConsumer(inflight (message: str) => {
  bucket.put("wing.txt", "Hello, {message}");
});
```

| Line | Phase | What happens |
| --- | --- | --- |
| `new cloud.Bucket()` | preflight | A construct node `root/Default/Bucket` is added; on `tf-aws` it synthesizes `aws_s3_bucket` |
| `new cloud.Queue()` | preflight | Construct node; `aws_sqs_queue` |
| `queue.setConsumer(…)` | preflight | Creates a `cloud.Function` (a Lambda) and an event-source mapping |
| `inflight (message: str) => {…}` | preflight *expression*, inflight *body* | The closure becomes a compiler-generated class `$Closure1`; its body is emitted to `inflight.$Closure1-1.cjs` |
| `bucket.put(…)` | inflight | Lifts `bucket` qualified with `put`; the Lambda gets `s3:PutObject*` on the bucket and `BUCKET_NAME_…` in its environment |

The preflight `log` and `assert` run at compile time: `assert(2 + 2 == 5);` at top level fails `wing compile` with `error: assertion failed: 2 + 2 == 5` (**(real)**, `docs/docs/02-concepts/01-preflight-and-inflight.md`).

---

## 2. Phase modifiers

`inflight` is the only phase keyword users can write today. Preflight is the default and has no keyword; `unphased` is in the grammar but rejected ([section 4](#4-phase-independent-code)).

**(real)** `docs/api/05-language-reference.md` §1.3, §3.3 (abridged):

```wing
let handler = inflight () => { log("hello, world"); };   // inflight closure

inflight class Foo { }                                   // inflight class

class Foo {                       // preflight class (declared at top level)
  field1: num;                    // preflight field
  var field4: num;                // preflight, reassignable
  inflight field6: num;           // inflight field

  new(field1: num) { this.field1 = field1; this.field4 = 0; }   // preflight constructor
  inflight new() { this.field6 = 123; }                         // inflight constructor

  foo1(arg: num): num { return arg; }            // preflight method
  inflight foo2(arg: num): num { return arg; }   // inflight method
}

interface IMyInterface1 {
  method1(x: num): str;           // preflight
  inflight method3(): void;       // inflight
}
inflight interface IMyInterface2 { method2(): str; }   // all members inflight
```

| Declaration | Phase rule |
| --- | --- |
| Closure | Preflight unless prefixed `inflight`, or defined inside an inflight scope |
| Class | Inherits the phase of the scope that declares it; `inflight class` at top level makes it inflight |
| Class member | Each field/method/constructor has its own phase; a preflight class may mix; an inflight class may have only inflight members |
| Field names | "Declaration of fields of the same name with different phases is not allowed"; same for methods |
| Interface | Preflight interfaces may declare both kinds; inflight interfaces only inflight; only preflight classes implement preflight interfaces |
| Struct, enum | Phase-independent: usable in both phases |
| JSII class | Preflight if it derives from `constructs.Construct`, otherwise phase-independent |
| Function type | Carries the phase: `inflight (num, str): void` vs `(num): num` |

A function's phase is part of its type, and the type printer shows it (`preflight (n: num): num`), so passing a preflight closure where an inflight one is expected is an ordinary type mismatch ([section 3](#3-what-the-compiler-rejects)).

---

## 3. What the compiler rejects

All messages below are **(real)**, from `tools/hangar/__snapshots__/invalid.ts.snap` or `wingc/src/type_check.rs`.

| Rule | Program | Error |
| --- | --- | --- |
| No inflight call in preflight | `util.sleep(1s);` at top level | `Cannot call into inflight phase while preflight` |
| No preflight call in inflight | `inflight test() { this.r.myPreflight(); }` | `Cannot call into preflight phase while inflight` |
| No infrastructure at runtime | `inflight () => { new cloud.Bucket(); }` | `Cannot create preflight class "Bucket" in inflight phase` |
| No inflight objects at compile time | `inflight class Foo {}` … `new Foo();` (top level) | `Cannot create inflight class "Foo" in preflight phase` |
| Captured variables are read-only | `let var xvar = ""; inflight () => { xvar = "hi"; }` | `Variable cannot be reassigned from inflight` |
| Captured collections are immutable | `let ar = MutArray<num>[]; inflight () => { ar.push(2); }` | `Member "push" does not exist in "Array"` (since #7290 also: `Preflight "MutArray<num>" object was implicitly converted to "Array" when lifting to inflight - mutable methods cannot be called on a lifted preflight value`) |
| Phase in function types | `my_func1((n: num): num => { return n * 2; });` where `callback: inflight (num): num` | `Expected type to be "inflight (num): num", but got "preflight (n: num): num" instead` |
| Host expects inflight | `new cloud.Function((name: Json?): Json? => {…})` | `Expected type to be "inflight (event: Json?): Json?", but got "preflight (name: Json?): Json?" instead` |
| Unknown lifted receiver | `inflight test() { let b = this.bucket; b.put("hello", "world"); }` | `Expression of type "Bucket" references an unknown preflight object, can't qualify its capabilities` with hint `Use a \`lift\` block to explicitly qualify the preflight object and disable this error` |
| Collection of resources | `this.collectionOfResources.at(0).put("hello", "world");` | same "unknown preflight object" error |
| `lift` names an unknown op | `lift {b: [foo]} {…}` | `Object of type … does not have an inflight member named "foo"` (from `type_check.rs` 7225) |
| `lift` on a non-preflight value | `lift {x: [put]} {…}` where `x` is inflight | `Expected a preflight object, but found inflight expression instead` |
| Name capture order | a symbol shadowed later in the inflight scope | `Cannot access "y" because it is shadowed by another symbol with the same name` |

The compiler checks phases in the type checker (`Phase::can_call_to`): independent callees may be called from anywhere, otherwise the caller's phase must equal the callee's.

**(real)** `packages/@winglang/wingc/src/ast.rs`:

```rust
pub enum Phase { Inflight, Preflight, Independent }

impl Phase {
	pub fn can_call_to(&self, to: &Phase) -> bool {
		match to {
			Phase::Independent => true,
			Phase::Inflight | Phase::Preflight => to == self,
		}
	}
}
```

---

## 4. Phase-independent code

`Independent` exists inside the compiler but users cannot write it. Structs, enums, primitives, non-construct JSII classes and the globals `log`, `assert`, `throw` are independent; user functions are always one phase or the other. The keyword `unphased` was added to the grammar (#6879) and every use is rejected.

**(real)** `tests/invalid/unphased.test.w` and its snapshot:

```wing
let unphasedFn = unphased () => { log("Hello, world!"); };
// error: Unphased functions are not yet supported - see https://github.com/winglang/wing/issues/435
class Foo {
  unphased myField: str;   // error: Class fields cannot be unphased
  unphased new() {}        // error: Class constructors cannot be unphased
}
```

Issue #435 ("Phase independent (unphased) functions, methods, fields") has been open since 2022-11. The practical cost is duplicated helpers: a user writing `extern` date utilities as `static inflight` cannot call them from preflight test setup and asks for "lifting support for custom computation utilities" (#6741). An independent method called on a lifted object inherits its receiver's phase (`func_phase = callee_phase` in `type_check.rs`), which is how `str` and `Array` methods work in both phases.

---

## 5. Preflight classes with inflight members

A preflight class is a construct with a second, runtime face. The docs' replayable queue keeps three resources in preflight fields and uses them from inflight methods.

**(real)** `docs/docs/02-concepts/01-preflight-and-inflight.md`:

```wing
class ReplayableQueue {
  queue: cloud.Queue;
  bucket: cloud.Bucket;
  counter: cloud.Counter;

  new() {
    this.queue = new cloud.Queue();
    this.bucket = new cloud.Bucket();
    this.counter = new cloud.Counter();
  }

  setConsumer(fn: inflight (str): str){ this.queue.setConsumer(fn); }

  inflight push(m: str) {
    this.queue.push(m);
    this.bucket.put("messages/{this.counter.inc()}", m);
  }

  inflight replay(){
    for i in this.bucket.list() { this.queue.push(this.bucket.get(i)); }
  }
}
```

Inside an inflight method, `this.queue` is not the preflight construct but its inflight client; "inside the capture block only the inflight members are available" (language reference §3.3). `inflight new()` initializes inflight fields once per client instance, that is, once per host process. Since #5948 (2026-09) the SDK defers `$inflight_init` until the first method call, through a `Proxy`, so that an exception it throws is catchable by the caller.

Inflight classes (`inflight class Person { … }`) are plain runtime classes: they can be created only in inflight code, may implement only inflight interfaces, and may themselves reference preflight objects, which are lifted into the class's outer closure (`tests/valid/inflight_class_capture_preflight_object.test.w`).

---

## 6. Lifting

**Lifting** is the compiler's name for using a preflight value from inflight code. The explicit-lift RFC defines it as two mechanisms.

**(real)** `docs/contributing/999-rfcs/2024-03-14-explicit-lift-qualification.md`:

> A lift in winglang is 2 things:
> 1. A mechanism for capturing a preflight object in inflight code and generating an inflight client for that specific object. In case of primitives this is mere serialization. In case of preflight classes the client is the object's inflight API.
> 2. A mechanism for setting up the host of the inflight closure (the `cloud.Function` for example) so it can safely use the client to access the preflight objet. For example setting up least privilege permissions for the host to access the resource.

The pipeline across compiler and SDK:

| Step | Where | When | Output |
| --- | --- | --- | --- |
| Closure → class | `wingc/src/closure_transform.rs` | Desugaring, before type check | Each preflight-scope `inflight (…) => {…}` becomes `class $ClosureN { inflight handle(…) {…} }` + `new $ClosureN()` |
| Find lifts | `wingc/src/lifting.rs` (`LiftVisitor`) | After type check | Per class: `captures` (token → preflight JS expression) and `lifts_qualifications` (method → preflight expression → ops) |
| Emit | `wingc/src/jsify.rs` | JSification | Preflight class with `_toInflightType()`, `_liftedState()`, `_liftMap`; inflight file `inflight.<Class>-N.cjs` taking captures as arguments |
| Serialize | `sdk/src/core/lifting.ts` `liftObject` | Preflight run, at synthesis | JavaScript source for each captured value |
| Collect | `sdk/src/core/lifting.ts` `collectLifts` | `cloud.Function._preSynthesize` | Transitive `Map<object, Set<op>>` from the closure's `handle` |
| Grant | each resource's `onLift(host, ops)` | Same | IAM statements, env vars, dependencies on the host |
| Tokens | `ITokenResolver.onLiftValue` | Same | Deploy-time values become env vars |
| Bundle | `sdk/src/shared/bundling.ts` | Function `_preSynthesize` | One esbuild bundle per host |

### 6.1 Closures become classes

Every inflight closure defined in a preflight scope is rewritten into a single-method preflight class, so closures and user classes share one lifting path.

**(real)** `wingc/src/closure_transform.rs` doc comment:

```wing
let b = new cloud.Bucket();
let f = inflight (message: str) => {
  b.put("file.txt", message);
};
// is transformed into:
let b = new cloud.Bucket();
class $Closure1 {
  new() {}
  inflight handle(message: str) {
    b.put("file.txt", message);
  }
}
let f = new $Closure1();
```

The generated class extends `std.AutoIdResource`, so each closure is itself a hidden construct in the tree (`$helpers.nodeof(this).hidden = true`). Its JavaScript object is callable: the inflight constructor returns `(...args) => this.handle(...args)` with the instance as prototype ([section 6.8](#68-the-generated-javascript-for-one-program)). A class with an inflight `handle` method can be passed wherever an inflight closure is expected (`tests/valid/lift_via_closure.test.w`).

### 6.2 What can be captured

The SDK's `liftObject` decides, at synthesis, how each captured value becomes JavaScript source. Anything else throws.

**(real)** `packages/@winglang/sdk/src/core/lifting.ts` (abridged):

```ts
export function liftObject(obj: any, name?: string): string {
  if (obj == null) return JSON.stringify(obj);
  const tokenResolver = getTokenResolver(obj);
  if (tokenResolver) return tokenResolver.lift(obj);               // deploy-time value
  if (typeof obj?._toInflightType === "function") return obj._toInflightType(); // a class
  switch (typeof obj) {
    case "string": case "boolean": case "number": return JSON.stringify(obj);
    case "object":
      if (Array.isArray(obj)) return `[${obj.map((o) => liftObject(o)).join(",")}]`;
      if (obj instanceof Set) return `new Set(${liftObject(Array.from(obj))})`;
      if (obj instanceof Map) return `new Map(${liftObject(Array.from(obj))})`;
      if (typeof obj._toInflight === "function") return obj._toInflight(); // a resource
      if (obj.constructor.name === "Object") { /* struct, Json, Map: emit an object literal */ }
  }
  throw new Error(formatLiftError(obj, name));
}
```

| Captured value | Becomes | Shared or copied |
| --- | --- | --- |
| `str`, `num`, `bool`, `nil` | JSON literal in the generated entrypoint | Copied |
| `Array`, `Set`, `Map`, struct, `Json` (incl. `Mut*` versions) | Literal, recursively; seen as the immutable type inflight | Copied, a snapshot at synthesis |
| `duration`, `datetime` | Their SDK class's `_toInflight` | Copied |
| Preflight object (resource, user preflight class) | `InflightClient.forV2(Class, _liftedState())`: an `await`ed IIFE that constructs the client and defers `$inflight_init` | A new client per host; the cloud resource is shared |
| A class or static method used inflight | `_toInflightType()`: `require("…/inflight.Foo-1.cjs")({captures})` | Code |
| Token (CDKTF `${…}`, simulator `${wsim#…}`) | `JSON.parse(process.env["WING_TOKEN_…"])` | Resolved at deploy into an env var |
| Preflight closure, a construct with no inflight face (e.g. `std.Node`) | Error: `Cannot lift object of type 'Node' into an inflight scope.` (wording since #7291) | — |

Because lifting runs at synthesis, a mutable collection captured early and mutated later is lifted with its final contents. The SDK documents this as the reason closures have no value identity.

**(real)** `packages/@winglang/sdk/src/std/resource.ts`, `IInflight._id` doc comment:

```wing
let arr = MutArray<str>["hello"];

new cloud.Function(inflight () => {
  for x in arr {
    log(x);
  }
});

arr.push("world");
```

> Comparing inflight closures for value equality (i.e. whether they will bundle into the same JavaScript code) isn't possible since the exact code is only resolved after all preflight code has finished running and preflight values that are referenced by the inflight closure have settled on their values.

The language reference states the user-facing rule: "variables from preflight cannot be reassigned to, and mutable collections like `MutArray` and `MutMap` cannot be modified (they're turned into their immutable counterparts, `Array` and `Map`, respectively when accessed inflight)." The conversion is a type-level view: the emitted JavaScript does not freeze anything ([memory.md](memory.md#5-aliasing-sharing-and-mutation)).

### 6.3 Lift qualification

**Lift qualification** is the per-method record of which operations are called on which lifted object. The `LiftVisitor` walks inflight code; for each expression whose phase is preflight it emits the preflight JavaScript for that expression and the property being accessed on it.

**(real)** `packages/@winglang/wingc/src/lifting.rs` (abridged):

```rust
if expr_phase == Phase::Preflight {
	// Get the property being accessed on the preflight expression, this is used to qualify the lift
	let property = match v.ctx.current_property() {
		Some((PropertyObject::Instance(prop_expr_id), property)) if node.id == prop_expr_id => Some(property),
		_ => if expr_type.is_closure() { Some(Symbol::global(CLOSURE_CLASS_HANDLE_METHOD)) } else { None },
	};
	let code = v.jsify_expr(&node);
	let mut lifts = v.lifts_stack.pop().unwrap();
	lifts.lift(current_method, property.map(|p| v.jsify_symbol_to_op_array(&p)), &code);
	lifts.capture(&Liftable::Expr(node.id), &code, is_field);
	v.lifts_stack.push(lifts);
}
```

The qualification is the **syntactic method name** at the use site: `bucket.put(…)` qualifies `bucket` with `"put"`, `data.size` qualifies `data` with `"size"`, and calling a lifted closure qualifies it with `"handle"`. There is no data-flow analysis: an inflight expression whose *type* is a preflight class but whose *value* is not a syntactic preflight reference cannot be qualified, and that is an error.

**(real)** `lifting.rs`:

```rust
// Inflight expressions that evaluate to a preflight type are currently unsupported because
// we can't determine exactly which preflight object is being accessed and therefore can't
// qualify the original lift expression.
if expr_phase == Phase::Inflight && expr_type.is_preflight_object_type()
	&& v.ctx.current_property().is_some() && v.in_disable_lift_qual_err == 0
{
	Diagnostic::new(format!("Expression of type \"{expr_type}\" references an unknown preflight object, can't qualify its capabilities"), node)
		.hint("Use a `lift` block to explicitly qualify the preflight object and disable this error")
		.report();
}
```

The visitor also adds every lifted object to the class's `$inflight_init` entry with no ops (so the client is constructed), and since #7292 walks member chains (`foo.b.c`) to lift each parent so that nested `inflight new` runs.

### 6.4 Transitive lifts

A lifted object's own inflight methods may use other objects. The compiler emits a `_liftMap` per class (method → `[object, ops]` pairs), and the SDK follows it breadth-first.

**(real)** generated preflight code, `tools/hangar/__snapshots__/test_corpus/valid/lift_via_closure.test.w_compile_tf-aws.md` (abridged):

```js
get _liftMap() {
  return ({
    "handle": [ [this, ["putFile"]] ],
    "putFile": [ [this.bucket, ["put"]] ],
    "listFiles": [ [bucket2, ["put"]], [this.bucket, ["list"]] ],
    "$inflight_init": [ [bucket2, []], [this.bucket, []] ],
  });
}
```

`handle` calls `this.putFile()`, so lifting `handle` lifts `this` with `putFile`, which lifts `this.bucket` with `put`. `listFiles` is not reached from `handle`, so a host that only calls the closure never gets `list` on the bucket or `put` on `bucket2`.

**(real)** `packages/@winglang/sdk/src/core/lifting.ts`, `collectLifts` doc comment:

```text
For example, suppose an inflight host needs to call op1 on object A and op2 on object B.
In addition, object B needs op3 on object A.

explored: {} | queue: [(A, [op1]), (B, [op2])]
explored: {A: [op1]} | queue: [(B, [op2])]
explored: {A: [op1], B: [op2]} | queue: [(A, [op3])]
explored: {A: [op1, op3], B: [op2]} | queue: []
```

Collections captured whole (an `Array` of buckets) are walked for tokens and closures, but "we can't calculate what ops to put for the collection items … since the compiler doesn't produce that information yet" (same file). A requested op that is missing from a resource's `_liftMap` fails synthesis: `Resource root/… does not support inflight operation op. It might not be implemented yet.`

### 6.5 `onLift`: from operations to IAM and environment

`Lifting.lift(handler, host, ["handle"])` runs in `cloud.Function._preSynthesize`, after all preflight code. For every `(object, ops)` it found, it calls `object.onLift(host, ops)` (instances) or `Class.onLiftType(host, ops)` (static methods).

**(real)** `packages/@winglang/sdk/src/shared-aws/bucket.ts` (`BucketRef.onLift`, abridged):

```ts
public onLift(host: IInflightHost, ops: string[]): void {
  if (AwsInflightHost.isAwsInflightHost(host)) {
    host.addPolicyStatements(...calculateBucketPermissions(this.bucketArn, ops));
  }
  // The bucket name needs to be passed through an environment variable since
  // it may not be resolved until deployment time.
  host.addEnvironment(this.envName(), this.bucketName);
  super.onLift(host, ops);
}
public _liftedState(): Record<string, string> {
  return { $bucketName: `process.env["${this.envName()}"]` };
}
```

**(real)** `packages/@winglang/sdk/src/shared-aws/permissions.ts` (abridged):

```ts
export function calculateQueuePermissions(arn: string, ops: string[]): PolicyStatement[] {
  const policies: PolicyStatement[] = [];
  // this is always needed in order to resolve URL from ARN/name
  policies.push({ actions: ["sqs:GetQueueUrl"], resources: [arn] });
  if (ops.includes(cloud.QueueInflightMethods.PUSH)) {
    policies.push({ actions: ["sqs:SendMessage"], resources: [arn] });
  }
  if (ops.includes(cloud.QueueInflightMethods.POP)) {
    policies.push({ actions: ["sqs:ReceiveMessage", "sqs:DeleteMessage"], resources: [arn] });
  }
  /* … */
}
```

The mapping from method names to IAM actions is a hand-written table per resource per cloud. Nothing checks it against the SDK calls inside the client (`bucket.inflight.ts`). On `sim` the same hook records permissions in the simulator's policy registry ([section 8](#8-the-simulator)); on `tf-azure` and `tf-gcp` least privilege is tracked in open issues (#5598, closed #4702).

User classes add requirements the same way. **(real)** docs, `Model` example:

```wing
pub class Model {
  modelId: str;
  new(modelId: str) { this.modelId = modelId; }

  pub inflight invoke(body: Json): Json { return "success"; }

  pub onLift(host: std.IInflightHost, ops: Array<str>) {
    if ops.contains("invoke") {
      if let lambda = aws.Function.from(host) {
        lambda.addPolicyStatements({
          actions: ["bedrock:InvokeModel"],
          effect: aws.Effect.ALLOW,
          resources: ["arn:aws:bedrock:*::foundation-model/{this.modelId}"],
        });
      } else {
        throw "Unsupported inflight host type";
      }
    }
  }
}
```

"Under the hood, the compiler will call `onLift` on the `Model` class once for each inflight host that uses it. `onLift` should not be called directly."

### 6.6 Deploy-time unknowns: tokens and environment variables

A **token** is a placeholder string for a value known only at deploy time (an ARN, a URL). Wing reuses CDK/CDKTF tokens. When a captured value is a token, it is lifted as an environment-variable read, and `onLiftValue` adds the variable to the host.

**(real)** `packages/@winglang/sdk/src/shared-tf/tokens.ts` (abridged):

```ts
public lift(value: any): string {
  return `JSON.parse(process.env[${JSON.stringify(tokenEnvName(JSON.stringify(value)))}])`;
}
public onLiftValue(host: IInflightHost, value: any) {
  if (!(host instanceof Function)) throw new Error(`Tokens can only be bound by a Function for now`);
  const envName = tokenEnvName(JSON.stringify(value));
  host.addEnvironment(envName, Fn.jsonencode(value));
}
```

**(real)** the resulting Lambda environment for a captured `api.url`, `api.test.w_compile_tf-aws.md`:

```json
"WING_TOKEN_HTTPS_TFTOKEN_TOKEN_34_EXECUTE_API_TFTOKEN_TOKEN_26_AMAZONAWS_COM_TFTOKEN_TOKEN_35": "${jsonencode(\"https://${aws_api_gateway_rest_api.A_Api_api_06466CBC.id}.execute-api.${data.aws_region.Region.name}.amazonaws.com/${aws_api_gateway_stage.A_Api_api_stage_75CEFF9A.stage_name}\")}"
```

The variable name is derived from the token's text, which has produced bugs: a token lifted directly from a CDKTF provider attribute got a different name on the two sides (#3289, open), and long tokens can exceed name limits (#3256, open). On the simulator, tokens are `${wsim#path#attrs.name}` strings replaced when the simulator starts.

### 6.7 Explicit lift blocks

When the receiver is not syntactically a preflight reference, the user names the objects and operations. Inside the block the "unknown preflight object" error and automatic qualification are disabled.

**(real)** `tests/valid/explicit_lift_qualification.test.w` (abridged):

```wing
let bucket1 = new cloud.Bucket() as "b1";
let bucket2 = new cloud.Bucket() as "b2";

class Foo {
  pub inflight mehtod() {
    lift { bucket1: [delete, put, list], bucket2: [put] } {
      let b1 = bucket1;              // an inflight variable holding a preflight object
      b1.put("k2", "value2");        // no error inside the block
      b1.delete("k2");
      let b2 = bucket2;
      b2.put("k2", "value2");
    }
  }
}
```

The RFC's rationale: the block is "granular", "makes it clear … that something special is happening", and is "compositional" when code is extracted. The ops are now checked against the object's inflight members ([section 3](#3-what-the-compiler-rejects)), but the body is not: "If an inflight method is directly or indirectly called within a `lift` block without sufficient resource qualifications, it may result in errors at runtime" (concepts doc). The RFC's next step, reusable `std.LiftQualification` objects with argument patterns (a `"k*"` key prefix on `put`), was not built. An issue from 2024-10 (#7199) says the docs' syntax is deprecated; the compiler and tests at `bedcb17` still accept exactly that syntax, so that claim is unverified.

### 6.8 The generated JavaScript for one program

For `hello.test.w` ([section 1](#1-the-two-phases-in-one-example)) the compiler emits three things. All **(real)**, `tools/hangar/__snapshots__/test_corpus/valid/hello.test.w_compile_tf-aws.md`.

The inflight file: a factory over the captures, returning a callable client class.

```js
// inflight.$Closure1-1.cjs
module.exports = function({ $bucket }) {
  class $Closure1 {
    constructor($args) {
      const {  } = $args;
      const $obj = (...args) => this.handle(...args);
      Object.setPrototypeOf($obj, this);
      return $obj;
    }
    async handle(message) {
      (await $bucket.put("wing.txt", String.raw({ raw: ["Hello, ", ""] }, message)));
    }
  }
  return $Closure1;
}
```

The preflight side of the closure: how to build that client, and what it uses.

```js
// preflight.cjs (inside class $Root)
class $Closure1 extends $stdlib.std.AutoIdResource {
  _id = $stdlib.core.closureId();
  constructor($scope, $id, ) { super($scope, $id); $helpers.nodeof(this).hidden = true; }
  static _toInflightType() {
    return `
      require("${$helpers.normalPath(__dirname)}/inflight.$Closure1-1.cjs")({
        $bucket: ${$stdlib.core.liftObject(bucket)},
      })
    `;
  }
  get _liftMap() {
    return ({
      "handle": [ [bucket, ["put"]] ],
      "$inflight_init": [ [bucket, []] ],
    });
  }
}
const bucket = globalThis.$ClassFactory.new("@winglang/sdk.cloud.Bucket", cloud.Bucket, this, "Bucket");
const queue = globalThis.$ClassFactory.new("@winglang/sdk.cloud.Queue", cloud.Queue, this, "Queue");
(queue.setConsumer(new $Closure1(this, "$Closure1")));
```

The synthesized policy and environment for the consumer Lambda (abridged from `main.tf.json`): queue-consumer actions from `setConsumer`, and only `s3:PutObject*`/`s3:Abort*` on the bucket.

```json
"policy": "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Action\":[\"sqs:ReceiveMessage\",\"sqs:ChangeMessageVisibility\",\"sqs:GetQueueUrl\",\"sqs:DeleteMessage\",\"sqs:GetQueueAttributes\"],\"Resource\":[\"${aws_sqs_queue.Queue.arn}\"],\"Effect\":\"Allow\"},{\"Action\":[\"s3:PutObject*\",\"s3:Abort*\"],\"Resource\":[\"${aws_s3_bucket.Bucket.arn}\",\"${aws_s3_bucket.Bucket.arn}/*\"],\"Effect\":\"Allow\"}]}",
"environment": { "variables": {
  "BUCKET_NAME_1357ca3a": "${aws_s3_bucket.Bucket.bucket}",
  "NODE_OPTIONS": "--enable-source-maps",
  "WING_FUNCTION_NAME": "Queue-SetConsumer0-c83c303c",
  "WING_TARGET": "tf-aws"
} }
```

Two details matter for comparison. The inflight call site is `await $bucket.put(…)`: Wing auto-awaits every inflight call ([effects.md](effects.md#2-inflight-is-implicitly-async)). And the bucket's client is constructed from `process.env["BUCKET_NAME_1357ca3a"]`, which is the only way the deploy-time name reaches the runtime.

---

## 7. Bundling, tree shaking and cold start

Each host writes an entrypoint whose body is the handler's `_toInflight()` string, then bundles it with esbuild at synthesis. The handler client is built lazily on the first event and cached in module scope.

**(real)** `packages/@winglang/sdk/src/shared-aws/function-util.ts` (abridged):

```ts
lines.push(`var ${client} = undefined;`);
lines.push("exports.handler = async function(event, context) {");
lines.push(`      ${client} = ${client} ?? (${inflightClient});`);
lines.push(`    return await ${client}.handle(event === null ? undefined : event);`);
```

**(real)** `packages/@winglang/sdk/src/shared/bundling.ts` (abridged):

```ts
esbuilder.buildSync({
  bundle: true, entryPoints: [normalEntrypoint], outfile,
  keepNames: true, minify: false, sourcemap: "linked",
  platform: "node", target: "node20", format: "esm",
  alias: { "@winglang/sdk": SDK_PATH }, external,
});
```

| Fact | Consequence |
| --- | --- |
| One bundle per `cloud.Function` / host, built in `_preSynthesize` | A closure's code depends on every captured value, so bundling waits for the whole preflight run |
| The inflight `.cjs` files contain only inflight code | Preflight code and preflight-only modules never enter the bundle; there is no runtime flag to fold, unlike Alchemy's `__ALCHEMY_RUNTIME__` |
| `minify: false`, `keepNames: true` | Bundles stay readable; tree shaking is esbuild's default for ESM, not something Wing controls |
| `external` on AWS lists `@aws-sdk/*` credential providers | The Node runtime's AWS SDK is used for those |
| Captured data is a literal in the entrypoint | Large captured collections grow every bundle that uses them |
| `$inflight_init` deferred until first method call | Cold start pays client construction lazily; init errors surface at call sites |

No cold-start measurements are published in the repository or docs.

---

## 8. The simulator

The `sim` platform maps both phases onto the local machine. Preflight is unchanged (synthesis to `simulator.json` in a `.wsim` directory). Inflight hosts (`cloud.Function`, `cloud.Service`, `sim.Resource`) run as bundled code in forked Node child processes (`shared/sandbox.ts` uses `child_process.fork`), and every resource is an in-process service reachable over a local HTTP RPC server. Lifting on `sim` adds an environment variable holding the resource's simulator handle and records each op as a permission.

**(real)** `packages/@winglang/sdk/src/target-sim/util.ts`:

```ts
export function bindSimulatorResource(resource: Resource, host: IInflightHost, ops: string[]) {
  const env = makeEnvVarName(resource);
  const handle = simulatorHandleToken(resource);
  host.addEnvironment(env, handle);
  host.node.addDependency(resource);
  for (const op of ops) {
    host.addPermission(resource, op);
  }
}
```

The RPC server checks every call against those grants, so a missing qualification fails locally. **(real)** `packages/@winglang/sdk/src/simulator/simulator.ts`:

```ts
return {
  granted: false,
  reason: `Resource "${callerPath}" does not have permission to perform operation "${method}" on resource "${calleePath}".`,
};
```

This is how #6673 was found: a call through an inflight interface compiled, then failed in `wing test` with `Resource "root/env0/test:test preflight/Handler" does not have permission to perform operation "put" on resource "root/env0/Bucket".`

---

## 9. Tests are inflight

A `test "name" { … }` block is an inflight closure handed to a `std.Test` construct; `wing test` runs each one in a fresh environment (`root/env0`, `root/env1`, …) on the chosen platform.

**(real)** `docs/docs/02-concepts/04-tests.md` (abridged):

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

```sh
% wing test example.w -t tf-aws
✔ Compiling example.w to tf-aws...
✔ terraform init
✔ terraform apply
✔ Setting up test runner...
✔ Running tests...
pass ─ example.tfaws » root/Default/env0/test:bucket onCreate
✔ terraform destroy
```

Since a test is a closure, it is lifted like any other: it gets exactly the permissions its body's qualifications produce, which makes tests a check on lift qualification as well as on behaviour.

---

## 10. The same model as a TypeScript library

Wing also ships `@wingcloud/framework` for TypeScript. Without a compiler pass, captures and operations are declared, and **phase and permissions become types**.

**(real)** `docs/typescript/02-inflights.md`:

```ts
main((root) => {
  const bucket = new cloud.Bucket(root, "MyBucket");
  new cloud.Function(
    root,
    "MyFn",
    lift({ bucket })
      .grant({ bucket: ["get"] })
      .inflight(async ({ bucket }) => {
        await bucket.put("hello.txt", "Wing!");
        //           ^^^ Type error, no `put` permissions!
        return "Wing!";
      })
  );
});
```

The SDK implements it by serializing the function's source text. **(real)** `packages/@winglang/sdk/src/core/inflight.ts`:

```ts
_toInflight: () => {
  // Extremely advanced function serialization
  const serializedFunction = fn.toString();
  return `(await (async () => {
  const $func = ${serializedFunction}
  const $ctx = { ${Object.entries(this.lifts).map(([name, liftable]) => `${name}: ${liftObject(liftable, name)}`).join(",\n")} };
  /* … */ })())`;
},
```

"This function must not reference any variables outside of its scope" is a comment, not a check; "by default, these permissions are permissive and allow all actions on the resource" unless `grant` is chained. The `grant` type is `Pick<Client, Ops> & PickNonFunctions<Client>`, so the granted operations are exactly the methods visible to the closure. Of Wing's two front ends, this one is the closer analogue to Alchemy.

---

## 11. Side by side with Alchemy

Alchemy (this repository) runs one TypeScript program twice. At deploy time, the **Construction phase** of a Function's Effect declares resources and binds capabilities; the bundler folds `globalThis.__ALCHEMY_RUNTIME__` to `true` in the deployed artifact, where the same Construction code runs again at cold start to build runtime clients. A capability is a `Binding.Service`: its outer Effect calls ``host.bind`…`({ policyStatements })`` when not at runtime, and returns an inner function whose effect requires `RuntimeContext`, so runtime-only calls are typed as such.

**(real)** `examples/aws-lambda/src/JobStorage.ts` (abridged):

```ts
export const JobStorageS3 = Layer.effect(
  JobStorage,
  Effect.gen(function* () {
    const bucket = yield* S3.Bucket("JobsBucket");     // declare a resource
    const getObject = yield* S3.GetObject(bucket);     // bind a capability → IAM on the host
    const putObject = yield* S3.PutObject(bucket);
    const putJob = (job: Job) => putObject({ Key: job.id, Body: JSON.stringify(job) }) /* … */;
    return JobStorage.of({ putJob, getJob });
  }),
).pipe(Layer.provideMerge(Layer.mergeAll(S3.GetObjectHttp, S3.PutObjectHttp /* … */)));
```

**(real)** `packages/aws/src/S3/GetObject.ts` and `BindingHttp.ts` (abridged):

```ts
export interface GetObject extends Binding.Service<
  GetObject, "AWS.S3.GetObject",
  (bucket: Bucket) => Effect.Effect<
    (request: GetObjectRequest) => Effect.Effect<S3.GetObjectOutput, S3.GetObjectError, RuntimeContext>
  >
> {}

export const GetObjectHttp = Layer.effect(GetObject, makeBucketHttpBinding({
  tag: "AWS.S3.GetObject", operation: S3.getObject,
  actions: ["s3:GetObject", "s3:GetObjectVersion"], listBucket: true,
}));

// inside makeBucketHttpBinding
const BucketName = yield* bucket.bucketName;           // an Output; at runtime, read from the env
if (!globalThis.__ALCHEMY_RUNTIME__) {
  yield* bind`${options.tag}(${bucket})`({
    policyStatements: [{ Effect: "Allow", Action: [...actions], Resource: [Output.interpolate`${bucket.bucketArn}/*`] }],
  });
}
return Effect.fn(`${options.tag}(${bucket.LogicalId})`)(function* (request) {
  return yield* op({ ...request, Bucket: yield* BucketName } as I);
});
```

### 11.1 Mechanism by mechanism

| Concern | Wing | Alchemy |
| --- | --- | --- |
| Phase marker | `inflight` keyword on closures/members/classes; lexical | Two levels of Effect: outer (Construction) and inner (requires `RuntimeContext`); plus the `__ALCHEMY_RUNTIME__` define |
| Who enforces "no runtime call at deploy time" | Type checker (`Cannot call into inflight phase while preflight`) | Type checker, only for effects that declare `RuntimeContext` in `R`; plain functions are uncoloured |
| Who enforces "no infrastructure at runtime" | Type checker (`Cannot create preflight class … in inflight phase`) | Nothing in the types; `Resource(...)` is an Effect usable anywhere a `StackContext` is present. At runtime the declaration code runs again as part of Construction (what it does there was not traced for this page) |
| How runtime code is produced | Separate compiled JS per class (`inflight.X-N.cjs`) | The same source, bundled whole; dead branches removed by the `__ALCHEMY_RUNTIME__` constant |
| Does Construction run at runtime | No. Preflight runs once in `wing compile` | Yes. Construction re-runs in each cold start to build clients |
| Capture of data | Serialized into the bundle as a JS literal at synthesis | Values are re-computed by re-running Construction; deploy-time values travel as env vars via Outputs |
| Capture of a resource | Client built from env vars the resource's `onLift` added | Client built by the binding's inner Effect from `bucket.bucketName` (an Output read from env at runtime) |
| Deploy-time unknowns | CDK/CDKTF tokens → `WING_TOKEN_*` env vars; on `sim`, `${wsim#…}` | `Output<T>` values; binding data is collected on the Stack and resolved by the host provider's `reconcile` |
| Which operations a host may call | **Inferred** from call sites (`bucket.put` → `put`) | **Declared** by which `Binding.Service` the code yields (`S3.PutObject(bucket)`) |
| Ops → IAM | `onLift(host, ops)` per resource per platform, hand-written tables | Each binding Layer lists IAM actions as string literals, scoped by Outputs |
| Transitive use through libraries | `_liftMap` per class, walked by `collectLifts` | Layer construction: a service's Layer binds what it needs when the host builds it; `CapabilityGraph.ts` records which frame acquired which binding |
| Runtime enforcement of the grant | Simulator only; IAM in the cloud | IAM in the cloud; `CapabilityGraph` policy checks per-tool calls at runtime |
| Escape hatch | `lift {obj: [ops]} { … }` | Bind the capability in Construction and pass the client anywhere; no analysis to escape |
| Abstraction through parameters | Breaks: passing a bucket to an inflight function is an error (#7037) | Works: the client is an ordinary value; the permission was granted when it was bound |
| Phase polymorphism | None (`unphased` rejected) | Implicit: anything not requiring `RuntimeContext` runs in both |
| Local emulation | `sim` platform, same program, permissions enforced | Local providers (`alchemy dev`), per resource |

### 11.2 What Wing checks statically that Alchemy cannot

| Property | Wing | Why Alchemy cannot today |
| --- | --- | --- |
| Infrastructure is never created at runtime | Phase error | Declaring a resource is an Effect with no phase in its type |
| Preflight-only methods (`addObject`, `setConsumer`) are not callable at runtime | Phase error | Resource objects and their deploy-time helpers are visible in runtime code |
| Captured state is read-only | `Variable cannot be reassigned from inflight`; `MutArray` seen as `Array` | A JS closure in Construction can capture and mutate anything; the mutation happens per process |
| The permission set matches the operations the code calls (within the analysis) | Ops come from call sites, so an unused capability is never granted | A binding yielded but never called still grants its actions; a call through a client bound elsewhere is invisible to the type |
| Every captured value is liftable | Liftable types are known to the type checker for literals and classes (data failures remain runtime errors at synthesis, e.g. `std.Node`) | Captured JS values have no serializability check |

### 11.3 What Wing could not express

| Pattern | Wing | Alchemy |
| --- | --- | --- |
| A function taking a resource and calling it at runtime | Error, unless wrapped in `lift` (#7037) | Pass the bound client |
| Choosing between resources at runtime | Error, unless `lift {a: [put], b: [put]}` | Bind both; choose between clients |
| A collection of resources used at runtime | Error (`references an unknown preflight object`; the test's comment calls it "Capturing collection of resources is not supported yet") | Bind each; a collection of clients |
| An optional resource (`if let b = this.b`) | Error (#5636; workaround `this.b!.list()`) | Ordinary `Option` of a client |
| An inflight interface implemented by a preflight class | Compiles, then fails at runtime with a permission error (#6673) | Interfaces over clients carry no permission obligations; the grant happened at bind |
| A helper usable in both phases | Not expressible (#435) | Any Effect that does not require `RuntimeContext` |
| Narrower grants than method names (`put` on `k*` only) | Proposed in the RFC, not built | Expressible by passing options to the binding (e.g. `bindOptions`), not inferred |
| Typed errors of a runtime call | Exceptions are strings | `S3.GetObjectError` in the error channel |
| Calls from inflight `extern` JS to resources | "Coming Soon" (#76) | The binding's client is an Effect callable from anything |

### 11.4 Where each model puts the hard part

Wing moves permission derivation into the compiler and pays with an analysis that only sees syntactic receivers; every abstraction step (a variable, a parameter, a collection, an interface) loses information, and the language answers with errors or a scoped opt-out. Alchemy moves it into the binding call: permissions attach when the client is created, so abstraction over clients is free, but the operation list is declared by the binding author rather than derived from what the code calls, and nothing in the type checks that a deployed function never declares a resource. The option recorded in [design.md §11.2](../../design.md#112-iam-from-effect-rows) (operations in effect rows) combines the two: the requirement travels with the type of the client, so it survives parameters and interfaces, and the policy is computed from the closure's row rather than from call-site syntax.

---

## 12. Side by side with staged programming

**Staging** (multi-stage programming) means one program whose parts run at different times, with code from one stage producing or carrying values into the next. Wing's preflight/inflight is a two-stage language whose second stage is shipped to other machines.

| | Wing | Zig `comptime` | Scala 3 quotes/splices | Lean `meta` phase | Unison shipping |
| --- | --- | --- | --- | --- | --- |
| Stages | Preflight (compile/synth) → inflight (deployed) | Compile time → run time | Level 0 → level 1 (`'{…}`, `${…}`) | `meta` (elaboration) → run time | None in types; any closure can be shipped |
| Marker | `inflight` on code; default is the earlier stage | `comptime` on values/params/blocks; default is run time | Quote/splice syntax | `meta def`, `meta import` | `Remote.fork`, `Cloud.deploy` |
| Cross-stage reference rule | Preflight values usable inflight only if liftable; inflight values never usable preflight | Comptime values usable at run time if representable | Locals only at their own level; lift by value with `ToExpr` (level consistency) | `meta` code calls only `meta` code; import a module twice for both | Values carry their dependencies by hash |
| How a value crosses | Serialized to a JS literal, or a client built from env vars | Constant folded into the binary | Pickled tree with numbered holes (`Expr(v)`) | Compiled code imported per phase | `Value.serialize` + `Code` by hash |
| Phase-polymorphic code | No | Yes (most code runs in either) | Globals usable at any level | No (import twice) | n/a |
| Effects of the earlier stage | Arbitrary Node I/O during synthesis (`fs`, `util.exec` in preflight) | No I/O at comptime except reading files with `@embedFile`/`@import` | Macro code may do anything the compiler permits | Arbitrary `IO` in `MetaM` | n/a |
| What the earlier stage learns about the later | Which methods are called on which lifted objects | Nothing (no reflection of runtime code) | The quoted tree, fully | Everything (syntax is data) | The closure's dependency hashes; tracked builtins via `validateSandboxed` |

Links: [zig/metaprogramming.md](../zig/metaprogramming.md#3-compile-time-code-execution), [scala3/metaprogramming.md](../scala3/metaprogramming.md#53-hygiene-and-the-level-phase-consistency-principle), [lean4/metaprogramming.md](../lean4/metaprogramming.md#the-meta-phase), [unison/runtime.md](../unison/runtime.md#cloud-deploy-artifact), [unison/effects.md](../unison/effects.md#the-deployments-ability-row-is-the-capability-set).

Three observations follow from the table. Wing's lift rule is Scala's level consistency specialized to one level, with "lift by value" (`ToExpr`) replaced by `liftObject` and its runtime failure for unliftable objects. Unlike Scala, Wing's second stage is not a typed tree the first stage can inspect; the only thing preflight learns is the `_liftMap`, a list of method names. And Unison derives capability sets from a closure's ability row and its reachable builtins, where Wing derives them from method names at call sites; both are whole-closure analyses, but Unison's survives indirection because it follows hashes rather than syntax.

---

## 13. Pain points reported by users and maintainers

| Issue | Status (2026-12-20) | What it shows |
| --- | --- | --- |
| #76 "Mechanism for explicitly qualifying lifting" | Closed by #6400 (2024-05) | The need was known from 2022; it took two designs (#5935 rejected as "Confusing syntax that looks like an inflight function call") |
| #435 Phase independent (unphased) functions | Open since 2022-11 | No code shared between phases |
| #1448 "existing closure mechanism is causing permissive permissions" | Closed 2023-05 | Before the closure → class transform, closures got *all* permissions on captured resources; qualification only worked through `this.*` |
| #3244 Multiple lifts of the same object result in multiple inflight clients | Open | `inflight new` runs once per lift path, not once per object |
| #3289 CDKTF tokens cannot be lifted directly | Open | Env var name mismatch between preflight and inflight |
| #5636 Cannot reference preflight object through `if let` | Open | Regression from 0.50; any rebinding loses the qualification |
| #5646 Lifting error message is ignored by optional accesses (`?.`) | Open | Analysis holes in the error itself |
| #6269 Confusing error when struct with preflight function field is lifted | Open | Liftability of structs is partly a runtime question |
| #6322 `Node` objects can't be lifted but are considered phase independent | Closed by a clearer runtime error (#7291, 2026-09) | Liftability is checked at synthesis, not by the type checker |
| #6513 Recursive inflight closures lift themselves forever | Closed (2026-09) | `this` inside a closure class was lifted, creating a self-cycle |
| #6673 Lifting permissions not tracked when using pure inflight interfaces | Open | Unsound: compiles, fails at runtime |
| #6741 Lifting support for custom computation utilities | Open | Helpers must be written per phase |
| #7037 Cannot use inflight functions that take preflight class objects as parameters | Open | The core limit of syntactic qualification |
| #7199 Explicit lifting in docs is not accurate | Open | Doc/compiler drift |
| HN "Show HN: Winglang" (2023-12) | — | A commenter found it unintuitive that "function calls using the same syntax either emit terraform code or JS"; a Wing engineer answered that phases are enforced by type checking and "Scopes are lexical" |

---

## 14. Options this suggests

| Option | Gain | Cost |
| --- | --- | --- |
| Make phase part of every function type, as Wing does | Deploy-only and runtime-only APIs become type errors in the wrong phase | Needs phase polymorphism early, or every helper is written twice |
| Derive operations from call sites (Wing) | No declarations; unused capabilities never granted | Lost through any indirection; needs an escape hatch |
| Carry operations in types (effect rows over resource-indexed capabilities) | Survives parameters, interfaces and collections; the policy is computed from the closure's row | Signatures mention capabilities; needs row polymorphism |
| A resource-owned hook from operation to policy (`onLift`) | Extensible by libraries; per-host-type policies | A hand-written string table unless derived from the SDK's operation metadata |
| Lift captured data by value at the end of the deploy stage | Tokens and late values included | Closure identity is unknown until the end; a content hash of the lifted closure is the natural fix |
| Enforce derived policies in the local emulator | Missing grants fail in local tests | Emulator and cloud policy semantics can diverge |
| Forbid capturing mutable state, as Wing does | No silently diverging copies | Types must distinguish mutable from immutable values |

---

## Sources

Repository `https://github.com/winglang/wing` at `bedcb175ec26` (2026-10-07), shallow clone, read 2026-12-20:

- Docs: `docs/docs/02-concepts/01-preflight-and-inflight.md` (full), `04-tests.md`, `05-simulator.md`, `docs/api/05-language-reference.md` §1.3, §3.2–3.4, §5, `docs/typescript/02-inflights.md`, `docs/by-example/14-async-functions.md`, `16-closures.md`
- RFCs: `docs/contributing/999-rfcs/2022-05-28-winglang-reqs.md` ("Inflight Functions", "Capturing resources", "Capturing immutable data", "Indirect resource captures", "Capturing mutable objects is not allowed", "Runtime Client APIs"), `2024-03-14-explicit-lift-qualification.md` (full), `2023-06-12-language-spec.md`
- Compiler: `packages/@winglang/wingc/src/ast.rs` (`Phase`, `IntrinsicKind`), `closure_transform.rs`, `lifting.rs` (full), `type_check/lifts.rs` (full), `type_check.rs` (phase checks at lines ~2992, ~3129, ~5262, ~7192–7225, ~7457), `jsify.rs` (auto-await, try/catch), `lib.rs` (pipeline)
- SDK: `packages/@winglang/sdk/src/core/lifting.ts` (full), `core/inflight.ts` (full), `core/tokens.ts`, `std/resource.ts` (full), `cloud/function.ts`, `shared-aws/bucket.ts`, `shared-aws/permissions.ts`, `shared-aws/function-util.ts`, `shared-aws/function.ts`, `shared-tf/tokens.ts`, `shared/bundling.ts`, `target-tf-aws/function.ts`, `target-sim/util.ts`, `target-sim/tokens.ts`, `simulator/simulator.ts` (`checkPermission`)
- Tests and snapshots: `tests/valid/hello.test.w`, `capture_resource_and_data.test.w`, `capture_tokens.test.w`, `capture_containers.test.w`, `lift_via_closure.test.w`, `explicit_lift_qualification.test.w`, `inflight_class_capture_preflight_object.test.w`; `tests/invalid/unphased.test.w`, `preflight_from_inflight.test.w`, `phase_mismatch.test.w`, `cloud_function_expects_inflight.test.w`, `un_mut_lifted_objects.test.w`, `resource_captures.test.w`, `inflight_class_in_preflight.test.w`, `explicit_lift_qualification.test.w`; `tools/hangar/__snapshots__/invalid.ts.snap`; `tools/hangar/__snapshots__/test_corpus/valid/{hello,capture_resource_and_data,capture_tokens,capture_containers,lift_via_closure,api}.test.w_compile_tf-aws.md`
- GitHub issues (bodies read via the API): #76, #435, #1448, #3244, #3256, #3289, #5636, #5646, #6269, #6322, #6513, #6673, #6741, #7037, #7199; titles only: #4702, #5598, #5935, #6400, #6879, #7285, #7290, #7291, #7292, #5948
- [Show HN: Winglang](https://news.ycombinator.com/item?id=38545538) (comments on phases and permissions, read via a summary)
- [The Great Divide: Preflight vs Inflight Resource Creation](https://winglang.io/blog/2023/02/17/preflight-vs-inflight) (read via a summary)

This repository: `packages/aws/src/S3/GetObject.ts`, `GetObjectHttp.ts`, `BindingHttp.ts`; `packages/alchemy/src/Phase.ts`, `CapabilityGraph.ts` (module doc), `RuntimeContext.ts` (exports); `examples/aws-lambda/src/JobStorage.ts`; `AGENTS.md` (Concepts, Binding.Service, runtime-only methods); [typescript-effect/effects.md](../typescript-effect/effects.md#16-how-alchemy-uses-it).

Not verified: generated output was read from snapshot files, not produced by running the compiler; the claim in #7199 that `lift {…} {…}` is deprecated (contradicted by the code); no cold-start or bundle-size numbers exist in the sources read.
