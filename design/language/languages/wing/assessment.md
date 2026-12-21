# Wing: assessment

The research assessment: status, what to take and leave, open questions, sources. For the code-first tour see [overview](overview.md); for the syntax see [syntax](syntax.md).

| | |
| --- | --- |
| What | A statically typed, garbage-collected, object-oriented language "for the cloud". One program holds infrastructure code (**preflight**, run once at compile time to synthesize Terraform or CloudFormation) and runtime code (**inflight**, compiled to JavaScript and run on Lambda, containers or a local simulator) |
| Version read | `winglang` 0.85.51 on npm (2026-08-31); repository `winglang/wing` `main` at commit `bedcb17` (2026-10-07), read 2026-12-20 |
| Who makes it | Started in 2022 by Elad Ben-Israel (creator of the AWS CDK) at Monada, renamed Wing Cloud in 2023. Wing Cloud shut down in April 2025; since August 2026 the original author lands "community fix sprints" on `main` |
| Source / license | Compiler, SDK and simulator MIT; the Wing Console is source-available (no commercial use) |
| Implementation | Compiler `wingc` in Rust (tree-sitter grammar), shipped as WebAssembly inside a Node CLI; SDK `@winglang/sdk` in TypeScript, published through JSII; preflight output runs in Node and synthesizes with the CDK `constructs` library |

Wing is in this study for one idea: **an object has two interfaces, one per phase, and the compiler connects them.** A `cloud.Bucket` created in preflight has preflight methods (`addObject`, `onCreate`) and inflight methods (`put`, `get`). When inflight code calls `bucket.put`, the compiler records that the closure uses `put` on that bucket ("lift qualification"), and at synthesis the bucket's `onLift` hook turns `put` into `s3:PutObject*` on the Lambda that hosts the closure, plus an environment variable carrying the bucket name. Alchemy solves the same problem with a Construction phase, `Binding.Service`, `host.bind` and `RuntimeContext`-coloured effects; [phases.md](phases.md) compares the two in detail. Everything else about Wing (a C-like OO language on top of JavaScript, JSON-first data, no user generics, no unions) is ordinary, and it is weaker than TypeScript in most respects.

Snippets marked **(real)** are copied or abridged from the Wing repository, docs or compiler snapshots (paths in Sources). **(sketch)** marks code written for this page and not compiled. Nothing was built or run.

---

## Status (as of 2026-12-20)

| Date | Event | Source |
| --- | --- | --- |
| 2022-05 | Requirements RFC ("winglang") by the AWS CDK's creator | `docs/contributing/999-rfcs/2022-05-28-winglang-reqs.md` |
| 2022-11 | "Cloud, why so difficult?" manifesto post; public repo | winglang.io blog |
| 2023-06 | Language spec RFC approved (#3695) | `2023-06-12-language-spec.md` |
| 2023-07 | Wing Cloud announced; $20M seed reported by press | blog "Announcing Wing Cloud"; Calcalist |
| 2024-03 | Explicit lift qualification RFC; `lift {…} {…}` lands (#6400) | `2024-03-14-explicit-lift-qualification.md` |
| 2024-08 | "The road to Wing 1.0" roadmap, aiming to stabilize "by the end of 2025" | `docs/contributing/04-roadmap.md` |
| 2025-02-03 | Last GitHub release, `v0.85.49` | GitHub releases API |
| 2025-04-09 | "Saying Goodbye": Wing Cloud shuts down. The post says DX was "not always seen as business-critical" and gives no plan for the language | winglang.io blog |
| 2025-04 → 2026-08 | No commits except one (2025-10-28: console no longer requires sign-in) | commit log |
| 2026-08-31 → 2026-10-07 | Community Fix Sprints 1 and 2: ~30 bug-fix commits by the original author (lifting self-cycles #6513, deferred `$inflight_init` #5948, nested `$inflight_init` #3979, clearer lift errors #6322/#6566), npm `0.85.50`/`0.85.51` | blog; commit log; npm registry |

The repository is **not archived** (880 open issues, 5.4k stars on 2026-12-20). The blog index describes itself as "archived", the fix-sprint posts make no maintenance commitment, and no successor or fork with activity was found. Read this as: a dormant language, kept compiling by occasional bug-fix sprints, with no company behind it. Docs still say "This is a pre-release".

---

## One representative program

**(real)**, `docs/docs/00-what-is-wing.md`:

```wing
bring cloud;

let queue = new cloud.Queue(timeout: 2m);
let bucket = new cloud.Bucket();
let counter = new cloud.Counter(initial: 100);

queue.setConsumer(inflight (body: str) => {
  let next = counter.inc();
  let key = "myfile-{next}.txt";
  bucket.put(key, body);
});
```

The top level is preflight: three `new` expressions add three nodes to a construct tree, and `setConsumer` (a preflight method) adds a fourth, a Lambda function. The `inflight` closure is the only runtime code. For `tf-aws` the compiler emits Terraform JSON with an S3 bucket, an SQS queue, a DynamoDB table, a Lambda, an event-source mapping, and an IAM policy that grants, besides the SQS receive permissions the consumer needs, `dynamodb:UpdateItem` on the table and `s3:PutObject*` on the bucket and nothing more, because the closure calls only `inc` and `put` (compare the real policy for a smaller program in [phases.md](phases.md#68-the-generated-javascript-for-one-program)). The same program runs in the local simulator with `wing it`, and `wing test` runs `test "…" { }` blocks (which are inflight) against either.

---

## Core ideas

### 1. Two phases, lexically scoped

Preflight is the default; `inflight` on a closure, method, field, class or interface switches phase. Calls across phases are type errors. → [phases.md](phases.md#2-phase-modifiers)

```wing
inflight () => {
  new cloud.Bucket(); // error: Cannot create preflight class "Bucket" in inflight phase
};
```

### 2. One object, two APIs

A preflight class carries preflight members and `inflight` members; preflight code sees only the first set, inflight code only the second. The inflight half becomes a separate JavaScript "client" class. → [phases.md](phases.md#5-preflight-classes-with-inflight-members)

```wing
class ReplayableQueue {
  queue: cloud.Queue;
  new() { this.queue = new cloud.Queue(); }
  setConsumer(fn: inflight (str): str) { this.queue.setConsumer(fn); }   // preflight
  inflight push(m: str) { this.queue.push(m); }                          // inflight
}
```

### 3. Lifting: captured preflight values become runtime clients

A preflight value referenced from inflight code is "lifted": data is serialized into the inflight bundle as a JavaScript literal; resources become clients built from environment variables. → [phases.md](phases.md#6-lifting)

### 4. Lift qualification: least privilege from method names

The compiler records which inflight methods each closure calls on each lifted object (`[bucket, ["put"]]`); each resource's `onLift(host, ops)` turns that list into IAM statements. → [phases.md](phases.md#63-lift-qualification)

```js
get _liftMap() { return ({ "handle": [ [bucket, ["put"]] ] }); }   // generated (real)
```

### 5. Immutable by default, enforced at the phase boundary

`let` is not reassignable, `Array`/`Map`/`Set`/`Json` are immutable, and a captured `MutArray` is seen as `Array` inflight. → [type-system.md](type-system.md#5-immutability-by-default)

### 6. Portable resources, per-platform implementations

`cloud.Bucket` is abstract; a *platform* (`sim`, `tf-aws`, `tf-gcp`, `tf-azure`, `awscdk`, or a user `*.wplatform.js`) picks the implementation and can rewrite the synthesized output. → [runtime.md](runtime.md#3-platforms-and-the-sdk), [metaprogramming.md](metaprogramming.md#5-platforms-programs-over-the-synthesized-output)

### 7. A local simulator that enforces the same permissions

The `sim` platform runs every resource in-process (or in Docker), and its RPC server rejects calls a resource's lift qualifications did not grant. → [runtime.md](runtime.md#5-the-simulator-and-console)

---

## Ideas worth studying

| Idea | Why it matters for an infrastructure language | Cost Wing paid |
| --- | --- | --- |
| Phase as part of every function and method type (`inflight (str): str`) | Calling runtime code at deploy time, or creating infrastructure at runtime, is a type error, not a crash | Every library type needs two faces; no phase polymorphism (`unphased` reserved but rejected) |
| Lift qualification as a whole-program analysis | IAM derived from the code that runs, per closure, per resource, per operation | Works only on syntactically visible receivers; anything flowing through a variable, parameter, collection or interface is an error or silently unqualified |
| `onLift(host, ops)` as the extension point | The *resource* decides what an operation costs in permissions and environment, per host type; libraries can add new resources | Permissions are hand-written string tables per resource per cloud, not checked against the SDK calls inside the client |
| Lazy lifting at synthesis | A captured value is serialized after all preflight code has run, so tokens and late mutations are included | A closure's code is not known until synthesis ends; identity of inflights is a counter |
| The simulator enforces the same grants | Least-privilege mistakes show up in local tests | Only the simulator enforces; cloud enforcement is IAM's |
| `lift {obj: [ops]} { … }` | An explicit, scoped escape hatch with checked operation names | Unchecked inside the block: missing grants fail at runtime |
| Tests are inflight blocks, runnable on sim and on a real cloud | Same test, two targets, isolated environments | A cloud test run is a full `terraform apply`/`destroy` (docs show 1m31s for one test) |

## Weaknesses

| Weakness | Evidence |
| --- | --- |
| Lifting breaks on ordinary abstraction | Passing a bucket as an inflight parameter, `if let` on an optional resource, collections of resources, `let b = this.bucket` are compile errors (#7037, #5636, `resource_captures.test.w`) |
| Unsound permission tracking | Through an `inflight interface` the compiler records nothing and the call fails at runtime with a permission error (#6673) |
| No phase polymorphism | `unphased` parses but is "not yet supported" (#435, open since 2022); utilities must be written twice (#6741) |
| Weak type system | Builtin generics only (#104 open), no unions/ADTs (#977 open), exceptions are strings, `Json` is the escape type |
| JavaScript underneath | Immutability is not enforced at run time (no `Object.freeze` in emitted code); `extern` types are "assumed" |
| No effect tracking inside inflight | Inflight code can do any I/O; only calls on *lifted preflight objects* are accounted |
| Company gone | No releases between 2025-02 and 2026-08; 880 open issues |

## Questions

1. **Inferred or declared permissions.** Wing infers operations from call sites; Alchemy declares them by which `Binding.Service` a function yields. An option is to infer from effect rows (operations in types, see [design.md §11.2](../../design.md#112-iam-from-effect-rows)), which survives parameters and interfaces where Wing's syntactic analysis does not.
2. **Where does a resource's permission table live?** Wing: `onLift` per resource per platform, hand-written. An option is to derive it from the operation's type or from SDK metadata so it cannot drift.
3. **Phase polymorphism.** Wing never shipped `unphased`. Is a third, phase-independent stage (pure code usable in both) required from day one? ([open question 13](../../design.md#open-question-13-implicit-or-explicit-stages))
4. **Capture by copy vs by reference.** Wing copies data into the bundle as source literals and turns resources into env-var-backed clients. Unison ships a hash plus values ([unison/runtime.md](../unison/runtime.md#cloud-deploy-artifact)). Which identity does a captured value keep across deploys?
5. **Simulator as a permission oracle.** Should local runs enforce derived policies as Wing's simulator does, so a too-narrow policy fails before deploy?

---

## Pages

- [assessment.md](assessment.md): this page; [overview.md](overview.md) is the code-first tour and [syntax.md](syntax.md) the syntax reference
- [phases.md](phases.md): preflight and inflight, phase modifiers and errors, lifting and lift qualification, generated JavaScript, bundling, simulator, tests, side-by-side with Alchemy and with staged languages, pain points
- [type-system.md](type-system.md): primitives, collections, `Json`, structs/classes/interfaces/enums, optionality, immutability, generics, phases in types, JSII mapping, gaps
- [metaprogramming.md](metaprogramming.md): the five axes; phases as two-stage programming, struct ↔ JSON schema, `@type` reflection, intrinsics, `extern`, JSII, platforms
- [effects.md](effects.md): exceptions, implicit async, phases as a colour, concurrency, resource lifecycle, permissions as an inferred effect
- [runtime.md](runtime.md): compiler pipeline, WASM, preflight execution, synthesis, platforms, SDK, simulator, Console
- [tooling.md](tooling.md): CLI, Console, LSP, test runner, winglibs, packaging, docs
- [memory.md](memory.md): Node/V8 GC, immutability, what a closure captures and how it is copied, no shared memory between phases

Related: [concepts.md](../../concepts.md), [design.md](../../design.md), [typescript-effect/overview.md](../typescript-effect/overview.md).

---

## Sources

Read 2026-12-20 from a shallow clone of `https://github.com/winglang/wing` (`main`, commit `bedcb175ec26`, 2026-10-07).

- Docs (all read in full): `docs/docs/00-what-is-wing.md`, `01-start-here/*`, `02-concepts/01-preflight-and-inflight.md`, `02-application-tree.md`, `03-platforms.md`, `04-tests.md`, `05-simulator.md`, `03-platforms/*` (understanding platforms, awscdk, tf-aws, tf-gcp, tf-azure, sim), `04-winglibs/*`, `06-tools/*`, `999-faq/*` (all), `docs/typescript/*`, `docs/api/05-language-reference.md`, `docs/api/02-cli-user-manual.md`, `docs/by-example/*` (all 43), `docs/contributing/04-roadmap.md`, `01-start-here/03-status.md`, `07-wingsdk.md`
- RFCs: `docs/contributing/999-rfcs/2022-05-28-winglang-reqs.md` (phases sections), `2023-06-12-language-spec.md` (diffed against the reference), `2024-03-14-explicit-lift-qualification.md`, `2024-05-07-intrinsics.md`, `2023-01-21-wing-plugins.md` (headings), `2022-06-14-polycons.md` (headings)
- Blog: [Saying Goodbye (2025-04-09)](https://winglang.io/blog/2025/04/09/shutdown/), [blog index](https://winglang.io/blog/), [Community Fix Sprint 1](https://winglang.io/blog/2026/08/31/fix-sprint-1), [The Great Divide: Preflight vs Inflight Resource Creation](https://winglang.io/blog/2023/02/17/preflight-vs-inflight)
- GitHub API: repository metadata, releases, last 100 commits; npm registry `winglang` (dist-tags, publish times)
- Press: [Calcalist: Wing Cloud shuts down](https://www.calcalistech.com/ctechnews/article/bj90wnmrjl) (funding figure; not independently verified)

Not verified: the $20M figure (press only); whether any fork is active (none found by search); the playground at play.winglang.io (not opened).
