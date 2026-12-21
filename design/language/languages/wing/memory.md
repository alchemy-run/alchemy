# Wing: memory model

Back to [overview](overview.md).

Wing has no memory model of its own: both phases run as JavaScript on Node.js, so every value lives on V8's garbage-collected heap and nothing is freed by the programmer. "There is no implicit memory de-allocation function, dynamic memory is managed by Wing and is garbage collected (relying on JSII target GC for the meantime)" (language reference §1.11). The interesting parts are elsewhere: **immutability by default** (checked by the compiler, not enforced at run time), and the **phase boundary**, which is a copy, not a share. Preflight and inflight never run in the same process, so a preflight value reaches inflight code only by being serialized into the inflight bundle as JavaScript source (data) or replaced by a freshly constructed client (resources). There is no shared memory between preflight and inflight, between two hosts, or between two machines running the same host.

| | |
| --- | --- |
| Mechanism | V8 tracing garbage collector (generational, in Node 20); Wing adds nothing |
| Decided at | Run time (GC). The compiler decides only what may be *captured* across phases and what is *immutable* |
| GC? RC? | GC; no reference counting |
| Annotations the programmer writes | `let var` / `var` for reassignable bindings and fields; `MutArray`/`MutMap`/`MutSet`/`MutJson`/`mutbytes` for mutable containers; `inflight` for phase. No ownership, lifetime or region annotations |
| What can go wrong at run time | Leaks through module-level state in warm hosts, out-of-memory (Lambda default 1 024 MB), stack overflow, GC pauses; mutation of "immutable" values by `extern` JS (nothing is frozen) |

Snippets are **(real)** (copied or abridged from the Wing repository at `bedcb17` or its docs, path given) or **(sketch)** (written here, not compiled).

---

## 1. The model in one example

**(sketch)**, using documented features:

```wing
bring cloud;

let names = MutArray<str>["a", "b"];     // (1) preflight heap, in the `wing compile` Node process
let bucket = new cloud.Bucket();         // (2) a construct object, same process

let f = new cloud.Function(inflight () => {
  let local = [1, 2, 3];                 // (5) inflight heap, per invocation
  for n in names {                       // (3) a copy, embedded in the bundle
    bucket.put(n, "x");                  // (4) a client object, built once per Lambda instance
  }
});

names.push("c");                         // (1') still preflight: the copy in (3) will include "c"
```

| Value | Lives in | Who frees it, when |
| --- | --- | --- |
| (1) `names` | Heap of the preflight Node process (a forked child of `wing compile`) | The process exits after synthesis |
| (2) `bucket` (construct) | Same heap, as a node of the construct tree | Same; what survives is Terraform JSON |
| (3) `names` inflight | A JS array literal `["a","b","c"]` written into the function's entrypoint at synthesis (`liftObject`), then allocated by V8 each time the module loads | GC of each Lambda instance; one copy per bundle that captures it |
| (4) `$bucket` client | Heap of each Lambda instance; built lazily from `process.env["BUCKET_NAME_…"]` and cached in module scope (`$handler`) | Never freed while the instance is warm; dropped when the platform kills the instance |
| (5) `local` | Heap of the Lambda instance, per call | GC after the call returns |

---

## 2. Where values live

Everything is a V8 value. Wing types map one-to-one onto JavaScript representations; there is no layout control, no value types, no stack allocation the programmer can request.

| Wing type | JavaScript value (from the compiler snapshots) |
| --- | --- |
| `num` | `number` (V8 small integer or boxed double) |
| `str` | `string` (UTF-16) |
| `bool`, `nil`, `void` | `boolean`, `null`, `undefined` |
| `Array<T>` / `MutArray<T>` | `Array` (same representation; immutability is a type-checker fact) |
| `Map<T>` / `MutMap<T>` | Plain object: `({["hello"]: 123, ["world"]: 999})`, methods via `$macros.__Map_has(…)` |
| `Set<T>` / `MutSet<T>` | `Set` |
| struct, `Json` | Plain object literal |
| `bytes` | `Uint8Array` |
| class instance | Instance of a JS class; a preflight class is a `constructs.Construct` subclass |
| inflight closure | A callable object: the generated class's constructor returns `(...args) => this.handle(...args)` with the instance as prototype |

**(real)** emitted preflight code, `capture_containers.test.w_compile_tf-aws.md`:

```js
const arr = ["hello", "world"];
const mySet = new Set(["my", "my", "set"]);
const myMap = ({["hello"]: 123, ["world"]: 999});
const arrOfMap = [({["bang"]: 123})];
const j = ({"a": "hello", "b": "world"});
```

---

## 3. Who frees, and when

V8 frees unreachable objects; Wing's compiler inserts no frees, no reference counts and no ownership transfers. What Wing controls is the *lifetime of a process*, and that decides most memory behaviour.

| Process | Lifetime | Memory consequence |
| --- | --- | --- |
| Compiler (`wingc.wasm` in the CLI) | One compile | WASM linear memory, freed on exit |
| Preflight (`preflight.cjs` in a forked Node child) | One synthesis | The whole construct tree and every preflight value die with it |
| Inflight host on Lambda | Platform-managed: reused while warm, frozen between events, killed at will | Module-level state (cached handler client, inflight fields set in `inflight new`) persists across events in one instance |
| Inflight host on `sim` | Simulator run (forked Node per host) | Same as Lambda but local; stopped with the simulator |
| Simulated resource (`sim.Resource` backend) | Simulator run | Its fields are the resource's state ("Each `CounterBackend` object that's created will have its own state") |

The cost per operation is V8's: allocation in a nursery, minor and major collections, no per-assignment bookkeeping. Wing publishes no measurements.

---

## 4. Static vs runtime: what is checked when

| Property | Compile time | Run time | Not at all |
| --- | --- | --- | --- |
| Reassigning a `let` binding | ✓ `Variable is not reassignable` | | |
| Mutating an `Array`/`Map`/`Set`/`Json` | ✓ `Member "push" does not exist in "Array"` | | ✗ through `extern` JS or `unsafeCast` |
| Reassigning or mutating a captured preflight value from inflight | ✓ `Variable cannot be reassigned from inflight`, `Mut*` viewed as immutable | | |
| Capturing a value that cannot be serialized | Partly (literals, classes, resources are known) | ✓ at synthesis: `Cannot lift object of type 'Node' into an inflight scope.` | |
| Null dereference | ✓ for ordinary types (`nil` only in `T?`) | `x!` throws | `Json` field access fails at run time |
| Index out of bounds | | ✓ throws | |
| Memory safety (use-after-free, double free) | | | Not applicable: GC |
| Data races | | | Not applicable: no shared memory, single-threaded hosts |
| Leaks | | | ✗ |

---

## 5. Aliasing, sharing and mutation

Within one phase, values are JavaScript references: assigning a `MutArray` to another variable aliases it, and mutation through one name is visible through the other. Immutable types make aliasing harmless only as far as the checker sees.

**(real)** `docs/api/05-language-reference.md` §1.1.7 (indexing):

```wing
let arr = MutArray<num>[3, 5];
arr[0] = 42;          // in-place update of a mutable array
arr[1] += 3.5;
```

Across the phase boundary there is no aliasing at all: the inflight side gets a *copy* made at synthesis. The compiler presents the copy as immutable, and the copy is taken after all preflight code has run, so late preflight mutations are included.

**(real)** `packages/@winglang/sdk/src/std/resource.ts` (`IInflight._id` doc comment):

```wing
let arr = MutArray<str>["hello"];

new cloud.Function(inflight () => {
  for x in arr {
    log(x);
  }
});

arr.push("world");    // the function will log "hello" and "world"
```

Immutable views are not frozen: the emitted code contains no `Object.freeze` (checked in `capture_containers.test.w_compile_tf-aws.md`), even though the 2023 spec's "Equivalent TypeScript Code" showed `Object.freeze([1, 2, 3])`. There is no in-place update of immutable values (no uniqueness analysis); `copyMut()` and `copy()` convert by copying.

---

## 6. Linearity, affinity, uniqueness in the types

None. Wing has no linear, affine or unique types, no modes and no quantities. The two type-level distinctions that touch memory are mutability (separate `Mut*` types, `var` bindings) and phase (which values may cross). Neither is polymorphic: there is no "mutable or immutable" type parameter and no `unphased` (#435).

---

## 7. Closures

Wing has three kinds of closure, and they capture differently.

| Closure | Captures | Representation | Copyable / callable twice / sendable |
| --- | --- | --- | --- |
| Preflight closure | By reference, JS semantics; may reassign `let var` | JS arrow function in the preflight process | Yes / yes / cannot be lifted to inflight |
| Inflight closure defined in preflight | Preflight values by **copy** (data) or **client** (resources); read-only | A generated preflight class `$ClosureN` (a construct) whose inflight side is a callable object in each host | Callable any number of times; "sent" only by being lifted (bundled) into a host |
| Inflight closure defined in inflight code | By reference, JS semantics | JS arrow function in the host process | Ordinary JS; not shippable to another host |

**(real)** `docs/by-example/16-closures.md`, a preflight closure mutating its environment:

```wing
let createCounter = (): (): num => {
  let var count = 0; // This variable is part of the closure
  return () => {
    count = count + 1;
    return count;
  };
};
let counter = createCounter();
log(counter());   // 1
log(counter());   // 2
```

**(real)** an inflight closure's captures become constructor arguments of its client class, `capture_resource_and_data.test.w_compile_tf-aws.md`:

```js
// preflight side
static _toInflightType() {
  return `
    require("${$helpers.normalPath(__dirname)}/inflight.$Closure1-1.cjs")({
      $data: ${$stdlib.core.liftObject(data)},
      $queue: ${$stdlib.core.liftObject(queue)},
      $res: ${$stdlib.core.liftObject(res)},
    })
  `;
}
// inflight side
module.exports = function({ $data, $queue, $res }) { class $Closure1 { /* … */ } return $Closure1; }
```

The same captured object lifted along two paths produces two clients (#3244, open): "the counter ends up with `2` instead of `1`" because `inflight new` ran twice.

---

## 8. Cyclic and shared data

The GC collects cycles, so parent pointers, doubly linked lists and graphs need no special treatment. Preflight classes already form a tree with parent links (the construct tree, `nodeof(x).scope`, `children`). Shared immutable data within a host is shared by reference. Across hosts it is duplicated: each bundle that captures a value embeds its own literal, so a large captured table is copied into every function that uses it, and the only shared copy is one stored in a resource (a bucket object, a `cloud.Counter`).

---

## 9. Resources that are not memory

There are no destructors, no `defer`, no `using` and no must-consume types. Files are read and written whole (`fs.readFile`, `fs.writeFile`, `fs.readBytes`), so there is no file handle to close. Cleanup is `try`/`finally`, or an SDK-specific hook.

| Mechanism | Where | On error |
| --- | --- | --- |
| `try { … } finally { … }` | Any phase | `finally` runs; the exception is a string message ([effects.md](effects.md#1-errors)) |
| `cloud.Service(inflight () => { …; return () => { cleanup } })` | Long-running services | Stop closure runs when the service is stopped |
| `sim.Resource` backend `onStop()` | Simulator only | Runs on simulator stop |
| `inflight new()` | Per client | Errors deferred to first call since #5948 |
| Lambda instance shutdown | — | No hook in the SDK; module state is lost without cleanup |

Cloud resources (buckets, queues) are not runtime objects: their lifetime is the deployment's, managed by Terraform/CloudFormation, and inflight code cannot create them ("Cannot create preflight class "Bucket" in inflight phase").

---

## 10. Effects, continuations and async

Inflight code is `async` JavaScript with an implicit `await` on every call ([effects.md](effects.md#2-inflight-is-implicitly-async)). Each `await` suspends the function; its live locals are kept in V8's heap-allocated generator/async frame until the promise settles. There are no first-class continuations, no multi-shot resumption, no fibers and no cancellation in the language; a Lambda timeout simply ends the process. `Promise`/`defer`/`await` are reserved and unimplemented (#116, #529).

---

## 11. Concurrency

Each host process is single-threaded (Node's event loop); Wing exposes no threads, workers or shared buffers. Within one inflight call, operations are sequential because every call is awaited. Parallelism exists only between processes: Lambda instances, simulator children, invocations started with `invokeAsync`, consumers of a queue. They share nothing in memory; coordination goes through resources (`cloud.Counter` for atomic increments, `cloud.Queue`, `cloud.Bucket`). Data races on memory are therefore impossible by construction; races on resources are the programmer's problem. A simulated resource serializes calls: "its `inc` and `peek` methods are always called serially, even if requests are made concurrently from other resources" (`target-sim/resource.md`).

---

## 12. Escape hatches

| Hatch | What it allows |
| --- | --- |
| `extern "./x.js" static [inflight] f(…)` | Arbitrary JS/TS: mutate "immutable" values, hold native handles, use workers; types are "assumed" |
| `unsafeCast(x)` | Reinterpret a value's type |
| `T.fromJson(j, unsafe: true)` | Skip validation |
| `bring "npm-pkg"` (JSII) | Any JSII library's objects, with their own memory behaviour |
| Custom platforms | Arbitrary JS during synthesis |

No raw pointers, custom allocators or arenas exist or are reachable except through JS itself.

---

## 13. What can still go wrong

| Failure | Possible? | Why |
| --- | --- | --- |
| Use-after-free, double free, dangling pointers | No | GC |
| Data races on memory | No | No shared memory; single-threaded hosts |
| Leaks | Yes | Module-level state in warm Lambda instances (cached clients, inflight fields, anything an `extern` stores globally) grows across events |
| Out of memory | Yes | Lambda memory limit (Wing's default `memory_size: 1024`); large captured literals are loaded into every instance |
| Stack overflow | Yes | Deep recursion (V8 stack); recursive inflight closures were fixed to call through `this.handle` in 2026-09 (#6513) |
| GC pauses | Yes | V8; unmeasured for Wing |
| Bundle bloat from captures | Yes | Captured data is inlined as source text in each host's entrypoint |
| Divergent copies | Yes, by design | Two hosts capturing the same `MutArray` each get a copy; there is no way to mutate it at runtime anyway |
| Duplicate clients / duplicate init | Yes | #3244 |

---

## 14. Proofs and erasure

Not applicable: Wing has no prover, no ghost values and no erasure beyond JavaScript's (types are erased in the emitted code).

---

## 15. Other targets

Wing targets only JavaScript, for both phases. The compiler itself runs as WebAssembly (`wasm32-wasi`, linear memory managed by Rust's allocator inside WASM), but no Wing program is compiled to WASM or native code. The simulator runs the same JS bundles locally.

---

## 16. Performance evidence

None published. The repository, docs and blog index contain no memory, GC, cold-start or bundle-size measurements; the only timings are example CLI outputs (`0m0.54s` for a simulator test file, `1m31.44s` for a `tf-aws` test with deploy and destroy, `docs/docs/02-concepts/04-tests.md`), which say nothing about memory.

---

## 17. What it costs the programmer

Almost nothing in annotations: one `var` or `Mut` prefix per mutable thing. The costs are in what cannot be written and in errors at the phase boundary.

**(real)** `tests/invalid/un_mut_lifted_objects.test.w` with snapshot errors:

```wing
let ar = MutArray<num>[];
ar.push(1);                // fine in preflight

inflight() => {
  ar.push(2);    // error: Member "push" does not exist in "Array"
  ar[0] = 1;     // error: Cannot update elements of an immutable Array
};
```

**(real)** `tests/invalid/inflight_reassign.test.w` (snapshot):

```text
error: Variable cannot be reassigned from inflight
  --> ../../../tests/invalid/inflight_reassign.test.w:5:3
  |
5 |   xvar = "hi";
  |   ^^^^
```

| Awkward or impossible | Why |
| --- | --- |
| Mutable state shared across invocations | Must live in a resource (`cloud.Counter`, a bucket) or in module state an `extern` manages |
| Passing a mutable preflight collection to inflight code for updates | It arrives as an immutable copy |
| Large reference data | Inlined into every bundle that captures it; put it in a bucket instead |
| Controlling allocation or layout | Not possible |

---

## 18. Rosetta: six small tasks

### 1. In-place map

A `MutArray` can be updated in place by index. **(sketch)**:

```wing
let xs = MutArray<num>[1, 2, 3];
for i in 0..xs.length {
  xs[i] = xs[i] * 2;        // same JS array, no new allocation
}
```

There is no `map` on `Array`/`MutArray` in the SDK (`std/array.ts` has `at`, `concat`, `contains`, `copy`, `copyMut`, `indexOf`, `join`, `slice`, `push`, `pop`, `set`, `insert`, …), and no uniqueness analysis, so an immutable `Array` cannot be updated in place; `copyMut()` copies.

### 2. Call a closure twice

No user generics, so the function is written at one type. **(sketch)**:

```wing
let applyTwice = (f: (Array<num>): Array<num>, x: Array<num>): Array<num> => {
  return f(f(x));
};
let extra = [10, 20];                        // heap value captured by the closure
let addExtra = (xs: Array<num>): Array<num> => { return xs.concat(extra); };
log("{applyTwice(addExtra, [1])}");          // [1,10,20,10,20]
```

Closures are GC'd objects and may be called any number of times. The inflight version is the same with `inflight` on each function type; an inflight closure defined in preflight is a construct and is "called twice" by every invocation of its host.

### 3. Tree with parent pointers

Cycles are fine under GC. **(sketch)**, an inflight class (preflight classes would be constructs):

```wing
inflight class TreeNode {
  pub value: num;
  pub var parent: TreeNode?;
  pub children: MutArray<TreeNode>;
  new(value: num) {
    this.value = value;
    this.parent = nil;
    this.children = MutArray<TreeNode>[];
  }
  pub add(child: TreeNode) {
    child.parent = this;
    this.children.push(child);
  }
}

test "tree" {
  let root = new TreeNode(1);
  root.add(new TreeNode(2));
  // freeing: drop `root`; V8 collects the cycle
}
```

### 4. Open a file, use it, guarantee it is closed

The `fs` module has no handles: `readFile`/`writeFile`/`appendFile` open and close internally, so there is nothing to close. For a temporary directory, `try`/`finally`. **(sketch)**:

```wing
bring fs;

let dir = fs.mkdtemp();
try {
  fs.writeFile(fs.join(dir, "a.txt"), "hello");
  throw "middle step failed";
} finally {
  fs.remove(dir, recursive: true);   // runs on success and on error
}
```

### 5. Share a large immutable value between two concurrent tasks

Not possible without copying. Two inflight hosts are separate processes; capturing the value in both copies it into both bundles. The only shared copy is one stored in a resource. **(sketch)**:

```wing
bring cloud;
let table = new cloud.Bucket();
table.addObject("big.json", Json.stringify(bigValue));   // preflight: uploaded at deploy

new cloud.Function(inflight () => { let t = table.getJson("big.json"); /* … */ }) as "a";
new cloud.Function(inflight () => { let t = table.getJson("big.json"); /* … */ }) as "b";
```

Each function still holds its own parsed copy in its heap. Within one host there is no concurrency construct to share it with.

### 6. Use after free / use after move

There is no move and no free, so the program works: the value stays alive as long as it is reachable. **(sketch)**:

```wing
let xs = MutArray<num>[1, 2];
let ys = xs;          // alias, not a move
xs.push(3);
log("{ys.length}");   // 3: the same object
```

The closest Wing analogue to "use after giving away" is mutating a value after capturing it: preflight mutations after capture are *included* in the inflight copy ([section 5](#5-aliasing-sharing-and-mutation)), and inflight mutation of a captured value is rejected at compile time.

---

## 19. Takeaways as options

| Option | Gain | Cost |
| --- | --- | --- |
| Treat the deploy/runtime boundary as serialization, never sharing (Wing) | No cross-stage aliasing bugs; each host's memory is independent | Every captured value is copied into every host; identity is lost |
| Capture by value at the *end* of the deploy stage (Wing's lazy lifting) | Late values and deploy-time tokens are included | Capture time is not the lexical capture point; surprising when mutation happens after the closure |
| Type the captured copy as immutable (Wing's `MutArray` → `Array`) | Prevents writes that would silently diverge between hosts | Needs separate mutable/immutable types or a mutability mode |
| Enforce immutability only in the checker (Wing) | Zero run-time cost | Foreign code can mutate; a target without a GC or with in-place updates would need a real guarantee |
| Large captures as content-addressed blobs rather than inline literals | One copy per deploy, shared by hash (Unison-style) | A loader at runtime |

---

## Corrections to other pages

None. This page is consistent with [phases.md](phases.md), [type-system.md](type-system.md), [effects.md](effects.md) and [runtime.md](runtime.md), which were written in the same pass.

## Sources

Repository `https://github.com/winglang/wing` at `bedcb175ec26`, read 2026-12-20:

- `docs/api/05-language-reference.md` §1.1.2, §1.1.7, §1.6, §1.11, §1.12, §1.13; `docs/by-example/16-closures.md`, `09-arrays.md`, `30-reading-writing-files.md`, `31-directories.md`; `packages/@winglang/sdk/src/target-sim/resource.md`; `docs/api/04-standard-library/cloud/service.md` (lifecycle and memory-relevant APIs)
- `docs/contributing/999-rfcs/2023-06-12-language-spec.md` (the `Object.freeze` equivalents)
- SDK: `packages/@winglang/sdk/src/core/lifting.ts` (`liftObject`), `core/inflight.ts` (`forV2`), `std/resource.ts`, `std/array.ts` (method list), `fs/fs.ts` (method list), `shared-aws/function-util.ts` (module-scope `$handler`), `shared/sandbox.ts`
- Snapshots: `tools/hangar/__snapshots__/test_corpus/valid/capture_containers.test.w_compile_tf-aws.md`, `capture_resource_and_data.test.w_compile_tf-aws.md`, `hello.test.w_compile_tf-aws.md` (Lambda `memory_size`); `tools/hangar/__snapshots__/invalid.ts.snap` (`un_mut_lifted_objects`, `inflight_reassign`)
- Issues: #3244, #435, #116, #529, #5948, #6513

Not verified: every **(sketch)** above (nothing was compiled or run; `fs.remove`'s `recursive` option, `fs.mkdtemp` and `Bucket.getJson` exist in the SDK source, but the sketches were not executed); V8 collector details for Node 20 are general knowledge, not from a Wing source.
