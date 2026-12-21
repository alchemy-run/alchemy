# P: memory model

P's memory model is **value semantics by eager deep copy**. Every assignment, argument, return value, `goto`/`raise` payload and `send` payload is a copy. The compiler inserts the copies (a `CloneExpr` in its IR), and its only optimisation is to *move* compiler-made temporaries instead of copying them. Programs hold no references to data, only to **machines**, and a machine is never freed: it is halted, after which sends to it are dropped. Below the language, the current backends run on the .NET and JVM garbage collectors. The 2013 kernel-mode C runtime used explicit `new`/`delete` of machines. P is a modelling language, so these choices are made for *checking* (copies make machines independent, so interleaving only at sends is sound), not for speed.

Back to [overview](overview.md).

| | |
| --- | --- |
| Mechanism | Deep copy on every value transfer (mutable value semantics, implemented without copy-on-write); host GC (.NET for PChecker, JVM for PEx and PObserve) frees the copies |
| Decided when | Copies: compile time (the IR transformer inserts them). Freeing: run time (host GC). Machine lifetime: run time (`halt`) |
| GC? | Yes, the host's. Not part of P's semantics |
| RC? | No |
| Annotations the programmer writes | None. Old `move`/`swap` annotations were removed |
| What can go wrong at run time | Unbounded queues growing (OOM or state explosion); sends to halted machines silently dropped; `send` to a `null` machine; mutation of a frozen map key or set element (`PFrozenMutationException`); a foreign `Clone` that is not deep, which breaks isolation; quadratic copying of large collections |

Every snippet is **(real)** (copied or lightly abridged from a cited source) or **(sketch)** (written for this page, never compiled). P was not installed or run for this page.

## 1. The model in one example

A participant's key-value store is a local `map`. A request's payload arrives as a copy, is stored, and later copied again into the store. **(real, `Tutorial/2_TwoPhaseCommit/PSrc/Participant.p`, abridged; comments added)**

```p
machine Participant {
  var kvStore: map[string, tTrans];            // owned by this machine; no one else can reach it
  var pendingWriteTrans: map[int, tTrans];

  state WaitForRequests {
    on ePrepareReq do (prepareReq :tPrepareReq) {      // payload: this machine's own copy
      pendingWriteTrans[prepareReq.transId] = prepareReq;   // copied again into the map
      send coordinator, ePrepareResp,                       // a fresh tuple, copied into the queue
        (participant = this, transId = prepareReq.transId, status = SUCCESS);
    }
    on eCommitTrans do (transId:int) {
      kvStore[pendingWriteTrans[transId].key] = pendingWriteTrans[transId];  // copy
      pendingWriteTrans -= (transId);          // the old entry becomes garbage for the host GC
    }
  }
}
```

| Value | Lives | Freed by, when |
| --- | --- | --- |
| `kvStore`, `pendingWriteTrans` | Fields of the machine object on the host heap | Host GC, once the machine object is unreachable (when that happens after `halt` is unverified) |
| `prepareReq` (handler parameter) | Host heap; a private copy made at send time | Host GC after the handler, unless copied into a map |
| `(participant = this, …)` tuple | Built in a temporary, moved into the send, then sitting in the coordinator's queue | Host GC after the coordinator dequeues it and its handler is done |
| `this` | A machine reference: an id plus a permission list | Never freed by P |

What the compiler checked: types, and that spec monitors do not send. What the runtime does: clone, enqueue, collect.

## 2. Where values live

P exposes no placement: no stack/heap distinction, no boxes, no layout control. Values are one of the following.

| Value | Representation in PChecker (C#) | Copy cost |
| --- | --- | --- |
| `int`, `bool`, `float`, enum | `readonly struct` (`PInt` wraps `long`); `Clone()` returns `this` | Free |
| `string` | `PString` wrapping an immutable C# `string`; `Clone()` returns `this` | Free (shared, safe because immutable) |
| Tuple, named tuple | `PTuple`/`PNamedTuple` classes holding their fields | Deep |
| `seq`, `set`, `map` | `PSeq` (a `List<IPValue>`), `PSet`, `PMap`; mutable classes with a cached hash and a frozen flag | Deep: `new PSeq(values.Select(item => item?.Clone()))` |
| Machine reference | `PMachineValue`: `StateMachineId` + `List<string> Permissions` | The permission list is copied |
| Foreign | User class implementing `IPValue` | Whatever the user's `Clone` does |

A machine's store is the fields of its generated class; its queue is an unbounded FIFO of event objects. In PEx, values are Java objects (`Src/PEx/src/main/java/pex/values`), hashed for state caching. In PVerifier, values are mathematical (UCLID5 `integer`, arrays as sets and maps), so there is no memory at all.

## 3. Who frees, and when

Nobody, in P terms. The compiler inserts copies and the host GC reclaims them. The insertion happens in `IRTransformer.cs`: every assignment from a visible variable becomes `AssignStmt(lv, new CloneExpr(rv))`, while a compiler temporary is *moved*. **(real, `Src/PCompiler/CompilerCore/Backend/IRTransformer.cs`)**

```csharp
case AssignStmt assignStmt:
    (var assignLV, var assignLVDeps) = SimplifyLvalue(assignStmt.Location);
    (var assignRV, var assignRVDeps) = SimplifyRvalue(assignStmt.Value);
    IPStmt assignment;
    // If temporary returned, then automatically move.
    if (assignRV is VariableAccessExpr variableRef &&
        variableRef.Variable.Role.HasFlag(VariableRole.Temp))
    {
        assignment = new MoveAssignStmt(location, assignLV, variableRef.Variable);
    }
    else
    {
        assignment = new AssignStmt(location, assignLV, new CloneExpr(assignRV));
    }
```

Function arguments follow the same rule, and the compiler author's comment states the reasoning. **(real, same file)**

```csharp
// My thoughts: if SimplifyExpression returns a temporary, there's no way that came from user code, thus
// it must be either an intermediate expression, or an explicit clone of another value. In either case, the
// memory there is invisible to the rest of the program and so it can be moved safely. The first case below
// is therefore an optimization that assumes this holds. If things go wrong, comment it out and take the extra
// allocations as a hit.
switch (argExpr)
{
    // Move temporaries...
    case VariableAccessExpr variableAccessExpr
        when variableAccessExpr.Variable.Role.HasFlag(VariableRole.Temp):
        funArgs[i] = new VariableAccessExpr(variableAccessExpr.SourceLocation,
            variableAccessExpr.Variable);
        break;
    // ...but clone literals and visible variables/fields.
    default:
        (var temp, var tempDep) = SaveInTemporary(new CloneExpr(argExpr));
```

`CloneExpr` is also inserted for `send` targets and events, `goto` payloads, `raise` events, `return` values, the operands of `&&`/`||`, and cast operands. The cost per operation is O(size of the value) for every copy of a collection. There is no copy-on-write, no reference counting and no uniqueness analysis, so a large `map` passed through three function calls is copied three times.

Machines. The 2013 C runtime made the programmer free them. **(real, PLDI 2013 §3)**

> P programs manage memory manually by using the new and delete commands. The new command allocates a new instance of a machine and returns its reference, and the delete command terminates the machine which executes the command and frees its resources. It is the responsibility of the P programmer to perform cleanup and ensure absence of dangling references, or pending message exchanges before calling delete.

Today `delete` is gone and `halt` replaces it: the machine stops, and its id remains a valid value. Sends to it are dropped (`EnqueueStatus.Dropped` in `ControlledRuntime.cs`).

## 4. Static vs runtime: what is checked when

| Property | When | By what |
| --- | --- | --- |
| No data is shared between machines | By construction | Value semantics; no data references exist |
| A value is copied before it crosses a boundary | Compile time | IR transformer inserts `CloneExpr` |
| A map key or set element is not mutated after insertion | Run time | `Freeze()` on insertion; `PFrozenMutationException` on mutation |
| `send` target is not `null` | Check time | `Assert(target != null, …)` in the controlled runtime |
| Sending to a halted machine | Not at all | Silently dropped |
| Queue length bounded | Not at all | Unbounded FIFO; schedules are bounded by `max-steps` instead |
| Index in range, `choose` on a non-empty collection | Check time | Runtime errors during exploration |
| Payload type matches the event | Compile time when the event is a known constant; check time through `any` | Type checker / casts |
| Foreign `Clone` is deep | Not at all | Trusted |

## 5. Aliasing, sharing and mutation

There is no aliasing of data. Mutation is local and visible only through the variable mutated. The manual's example. **(real, `manual/statements.md`)**

```p
var a: seq[string];
var b: seq[string];
b += (0, "b");
a = b; // copy value
a += (1, "a");
print a; // will print ["b", "a"]
print b; // will print ["b"]
```

`foreach` iterates over a clone, so the body may mutate the collection: "the foreach statement enumerates over a clone of the collection". In-place update of a field or element (`kvStore[k] = v`, `t.x = 1`) mutates the variable's own value directly, with no copy of the container; only the right-hand side is cloned.

The only aliases are machine references. Many machines may hold the same id, and that is how communication topology changes at run time (ModP's "Dynamism").

## 6. Linearity, affinity, uniqueness in the types

None in the current language. The removed `move`/`swap` annotations were P's version of affine transfer (affine: usable at most once): `F(g_local swap, y move)` handed a value over without a copy. **(real, `Tst/RegressionTests/Feature2Stmts/StaticError/linear/linear.p`)**

```p
g = g_local swap;
F(g_local swap, y move);
g = g_local move;
```

Error templates for them survive in the compiler ("'print' is a pure statement and does not accept linear arguments"), as do the AST nodes `MoveAssignStmt`/`SwapAssignStmt`, now produced only by the compiler for temporaries. The lexer has no `move` or `swap` keyword, and when the user-facing forms were removed is undocumented (**unverified**). The permission types on machine references ([type-system](type-system.md#machine-references-interfaces-and-permissions)) are capabilities, not linearity: a reference with permission to send `E` can be duplicated freely.

## 7. Closures

P has no closures and no function values. Handlers and functions are named or anonymous *code attached to states*, not values: the grammar's `type` rule has no function type. Nothing can be captured, stored, called twice or sent. `receive` is the one place where a computation is suspended with its locals; it is a one-shot suspension inside a machine and cannot be stored.

## 8. Cyclic and shared data

Data cannot be cyclic: there are no references and no recursive types ("P does not support declaring recursive data types", `manual/foreigntypesfunctions.md`). Graphs go into maps keyed by ids, or into foreign types. *Machines* can form any graph of references, including cycles (a client holding a server that holds the client). Because machines are never collected by P, cycles cost nothing semantically. Shared immutable data does not exist in the language: two machines that need the same large value each get a copy, or ask a third machine that owns it.

## 9. Resources that are not memory

P has no files, sockets or locks; those are modelled. A lock is a machine whose state says who holds it. A "resource leak" is a protocol bug that a monitor can catch. The `LockServerCorrect.p` spec checks that "A lock is released only when the release request is made by the client that acquires the lock". There is no destructor, `defer`/`finally` or scope cleanup. `exit` handlers run on state transitions, not on failure. Real resources live in foreign code, which P does not track.

## 10. Effects, continuations and async

No effect handlers and no user continuations. `receive` is a one-shot, implicit continuation: the machine's task is parked with its stack, and resumed once by the matching event ([effects](effects.md#receive-blocking-inside-a-handler)). Nothing is multi-shot, so nothing captured is ever duplicated by resumption. Raising an event unwinds the function stack ("terminates the evaluation of the function"). `halt` drops the machine's pending work; its queue's contents are not delivered anywhere.

## 11. Concurrency

Isolation by copying. Each machine owns its store; the only cross-machine operation is an enqueue of a fresh copy. Data races are impossible by construction, which is also what lets the checker interleave only at sends, creates and receives ([runtime](runtime.md#how-execution-is-controlled-for-checking)). In the PChecker runtime only one machine runs at a time, so even the host objects are never touched concurrently.

ModP's C runtime ran machines in a container "concurrently using a thread pool" and skipped serialisation for sends within a container. That is sound only because each send already produced an unshared copy.

The cost of isolation is that every message is a copy of its payload. With large payloads (a replicated log, a snapshot), that is a full deep copy per send, which the ModP runtime then also serialised across nodes.

## 12. Escape hatches

| Hatch | Effect on the memory model |
| --- | --- |
| Foreign types (`type T;`) | Implemented by a host class; P calls its `Clone` and `Equals`. A `Clone` that returns `this` gives cheap sharing *and* a hidden alias |
| Foreign functions | Arbitrary host code with the calling `StateMachine` as an argument; can keep static state (PObserve's parser docs warn: "do NOT use static variables … as they can cause thread safety issues") |
| `any` | Type erasure, not memory erasure: values are still copied |

The `PriorityQueue` example's `AddElement` mutates its argument and returns it. That is safe only because the argument was cloned at the call boundary ([§3](#3-who-frees-and-when)). **(real, `Tutorial/PriorityQueue/PForeign/PriorityQueueFunctions.cs`)**

```csharp
public static tPriorityQueue AddElement(tPriorityQueue queue, IPValue elem, PInt priority, StateMachine machine)
{
    queue.Add(new ElementWithPriority(elem, priority));
    machine.LogLine("Adding Element in the Priority Queue!");
    return queue;
}
```

Its `Clone` copies the list but not the elements (`cloned.Add(elem)`). Shallow is safe only while elements are never mutated, which P values in the queue never are.

## 13. What can still go wrong

| Failure | Possible? | Why |
| --- | --- | --- |
| Use-after-free, double free, dangling pointer | No (data); no (machines) | No data references; machine ids outlive halting |
| Data race | No | Isolation by copying |
| Message to a dead machine | Yes, silently | Dropped by design to model crashes |
| Message to `null` | Yes, found by the checker | Runtime assertion |
| Unbounded queue growth | Yes | FIFO buffers are unbounded; the PLDI 2013 core semantics de-duplicated identical `(event, value)` pairs, but current P has no such rule (**unverified** that it was removed; not in the current manual) |
| OOM during checking | Yes | PEx example: 6.4 GB for 90,000 states |
| Quadratic copying | Yes | Collections are copied on every pass and send |
| Mutating a map key | Caught at run time | Frozen values |
| Stack overflow | Possible in deeply recursive functions (host stack) | Not documented |
| Leak | Yes, as a protocol bug | Machines never collected; state that is never cleared is a model bug |

## 14. Proofs and erasure

PVerifier encodes P values as SMT values: `map` as an array to an option type, `set` as an array to `boolean`, `int` as unbounded `integer` (`Uclid5CodeGenerator.cs`, `TypeToString`). Memory does not exist in the proof, and value semantics is what makes that encoding direct (no heap, no aliasing). The 2013 type system's one non-trivial job was erasure: ghost machines and variables had to be removable "without changing the semantics of the program", with "complete separation" for machine identifiers so that sends to ghost machines could be found and erased. That check went away with the executable backends.

## 15. Other targets

| Target | Memory |
| --- | --- |
| PChecker (C#) | .NET GC; value classes with deep `Clone`, frozen collections |
| PEx (Java) | JVM GC; state hashing and caching of visited states is the dominant memory cost |
| PObserve (Java) | JVM GC; one monitor instance per partition key, holding monitor state for as long as the log stream runs |
| PVerifier (UCLID5) | None; values are logical |
| C (2013, historical) | Manual `new`/`delete` of machines; statically allocated tables; a `void*` per machine for foreign memory |
| C (ModP 2018, historical) | Serialisation across containers; no copies within a container |

There is no JavaScript or Wasm target.

## 16. Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| P-generated driver: 4 ms average event processing, equal to hand-written KMDF | PLDI 2013 §4.1 | One small driver, 2013 |
| ModP C runtime: 72% to 80% of EPaxos peak throughput | ModP §8.3 | Authors' benchmark |
| PEx: 6.4 GB peak to explore 90,000 states of `tcSingleClient` | `advanced/pex.md` | Doc example |
| Zing (2013): 0.9 to 1.7 GB for 1.2 to 5.9 M states | PLDI 2013 Fig. 8 | Old engine |

No measurement of the cost of P's eager copying was found.

## 17. What it costs the programmer

Almost no annotation burden: there are no modes, lifetimes or ownership to write. The costs show up as restrictions on what can be expressed.

| Cost | Example |
| --- | --- |
| "Mutating" APIs must return the new value | `queue = AddElement(queue, "Hello", 1);` |
| No recursive data | Trees and lists go to foreign code |
| No sharing | A large read-mostly value is either copied into every machine or served by a machine |
| No closures | Callbacks are events; strategy objects are machines |
| Hidden copy costs | Nothing in the source shows which calls copy a large map |

Typical errors are type errors, not memory errors. **(real, PR #973 and issue #782)**

```
[Error:] [PSrc/Bad.p:20:13] got type: (int,int), expected: (no value)
[PSrc/Main.p:5:11] got type: any, expected: int
```

## 18. Rosetta: six small tasks

### 1. In-place map

**(sketch)** Mutating a local `seq` in place works, and the elements are scalars, so nothing is copied but the loop counter. Doing it in a function copies the argument on entry and the result on return, unless the argument is a temporary.

```p
machine M {
  var xs: seq[int];
  start state S {
    entry {
      var i: int;
      xs += (0, 1); xs += (1, 2); xs += (2, 3);
      while (i < sizeof(xs)) {
        xs[i] = xs[i] * 2;          // in place on this machine's own value
        i = i + 1;
      }
      xs = Doubled(xs);             // argument cloned in, result moved back
    }
  }
  fun Doubled(ys: seq[int]): seq[int] {
    var i: int;
    while (i < sizeof(ys)) { ys[i] = ys[i] * 2; i = i + 1; }
    return ys;
  }
}
```

### 2. Call a closure twice

Cannot be written. P has no function values (the `type` grammar has no function type, [type-system](type-system.md#values-and-data)). The nearest equivalents are a named function applied twice, `F(F(x))`, which captures nothing, or a machine that holds the "captured" value and is sent two request events. **(sketch)**

```p
machine Prefixer {
  var prefix: string;
  start state S {
    entry (p: string) { prefix = p; }
    on eApply do (req: (from: machine, s: string)) {
      send req.from, eApplied, prefix + req.s;       // `prefix` lives in the machine, not a closure
    }
  }
}
```

### 3. Tree with parent pointers

Data cannot point. **(sketch)** Use an arena: a `map` from node id to a record with the parent's id, freed by removing entries.

```p
type tNode = (label: string, parent: int, children: seq[int]);   // parent = -1 for the root
machine TreeOwner {
  var nodes: map[int, tNode];
  start state S {
    entry {
      nodes[0] = (label = "root", parent = -1, children = default(seq[int]));
      nodes[1] = (label = "leaf", parent = 0, children = default(seq[int]));
      nodes[0].children += (0, 1);
      nodes -= (1); nodes -= (0);       // "free": drop the entries; the host GC reclaims them
    }
  }
}
```

The alternative is machines as nodes holding each other's references. That gives real cycles, but a node can never be freed, only halted.

### 4. Open a file, use it, guarantee it is closed

There are no files and no cleanup construct, and a failed `assert` ends the whole schedule. **(sketch)** The idiomatic version models the file as a protocol and checks closure with a liveness monitor.

```p
event eOpen: machine; event eClosed: machine;
spec FileEventuallyClosed observes eOpen, eClosed {
  var open: set[machine];
  start state Closed { on eOpen goto Open with (m: machine) { open += (m); } }
  hot state Open {
    on eOpen do (m: machine) { open += (m); }
    on eClosed do (m: machine) { open -= (m); if (sizeof(open) == 0) goto Closed; }
  }
}
```

A real file handle would be a foreign type; P could not ensure its closure.

### 5. Share a large immutable value between two concurrent tasks without copying

Not possible within P's semantics: `send` deep-copies the payload into each receiver. **(sketch)** Option A keeps one copy in a server machine and sends queries. Option B wraps the value in a foreign type whose `Clone` returns `this`, which shares it at the host level; that is safe only if nothing mutates it, and P cannot check that.

```p
machine BigValueServer {
  var big: map[int, string];
  start state Serve {
    entry (v: map[int, string]) { big = v; }               // the only copy
    on eLookup do (q: (from: machine, k: int)) {
      send q.from, eLookupResp, big[q.k];                  // copies only the answer
    }
  }
}
```

### 6. Use after free / use after move

Nothing is ever moved by the user, and nothing is freed. Using a value after sending it works, because the receiver got a copy. Using a *machine* after it halted compiles and runs, and the message is dropped. **(sketch)**

```p
send server, eReq, payload;
payload.count = payload.count + 1;     // fine: the server holds its own copy
send worker, halt;
send worker, eWork, payload;           // compiles; dropped at run time once `worker` has halted
send nullMachine, eWork, payload;      // compiles; the checker reports an assertion failure on target == null
```

## 19. Takeaways as options

| Option | Gain | Cost |
| --- | --- | --- |
| Value semantics with no data references (P) | No aliasing, so data races are impossible, actors are trivially isolated, interleaving only at messages is sound, and the SMT encoding is direct | Copies are everywhere unless the compiler is clever |
| Eager deep copy plus "move temporaries" | Simple and obviously correct | O(n) per transfer; the costs are invisible in the source |
| The same semantics with RC-based copy-on-write (Swift, Hylo, Lean's FBIP) | Keeps P's meaning, removes most copies | Needs counts or uniqueness analysis; atomic counts across threads |
| Freeze values when they become map keys | Catches a class of bugs at run time | A runtime check that a pure language would not need |
| User-facing `move`/`swap` (P's removed annotations) | Explicit zero-copy transfer | P removed it; evidence that users did not want to write it, or that it was not worth maintaining (**reason unverified**) |
| Machines as the only identity-bearing things | Identity is explicit and rare; everything else is a value | Shared read-mostly data needs a server actor |
| Silent drop on send to a stopped actor | Models crashes for free | Hides use-after-stop bugs; P's 2013 semantics made it an error |
| Unbounded queues | Simple semantics | No back-pressure; memory growth is unbounded |

## Corrections applied to other pages

Applied on 2026-12-20, except those aimed at `perspectives/`, which are handled in the perspective documents.

No existing page in this research set discusses P, so there is nothing to contradict directly. One nuance for [memory-concepts.md §8](../../memory-concepts.md#8-mutable-value-semantics): it says that under mutable value semantics "Passing to a function means a temporary, exclusive loan that ends when the call returns" and that "Implementations avoid real copies with copy-on-write and by passing in place". P is a working mutable-value-semantics language that does neither: it clones each argument eagerly (moving only compiler temporaries) and has no copy-on-write. The section describes Hylo and Swift accurately; it should not be read as true of every MVS implementation.

## Sources

- Compiler: `Src/PCompiler/CompilerCore/Backend/IRTransformer.cs` (Clone and Move insertion, argument rule), `Backend/PVerifier/Uclid5CodeGenerator.cs` (value encoding), `TypeChecker/AST/Statements/{MoveAssignStmt,SwapAssignStmt}.cs`, `DefaultTranslationErrorHandler.cs` ("linear arguments"), `Parser/PLexer.g4`; read 2026-12-20
- Runtime: `Src/PChecker/CheckerCore/Runtime/Values/{PInt,PSeq,PMap,PSet,PMachineValue,MutabilityHelper,IPMutableValue}.cs`, `Exceptions/PFrozenMutationException.cs`, `SystematicTesting/ControlledRuntime.cs` (null target assertion, dropped sends, scheduling points)
- Docs: `manual/{datatypes,statements,expressions,foreigntypesfunctions}.md`, `tutorial/common.md`, `advanced/pex.md`, `advanced/pobserve/logparser.md`
- Tests and tutorials: `Tst/RegressionTests/Feature2Stmts/StaticError/linear/linear.p`, `Tutorial/2_TwoPhaseCommit/PSrc/Participant.p`, `Tutorial/PriorityQueue/*`, `Src/PObserve/Examples/LockServerPObserve/src/main/PSpec/LockServerCorrect.p`
- Papers: Desai et al., PLDI 2013, §3 (memory management, SEND semantics with de-duplicated queues), §3.3 (erasure), §4 (C runtime), Fig. 8; Desai et al., OOPSLA 2018, §7 (containers, serialisation), §8.3
- In this repo: [memory-concepts.md](../../memory-concepts.md), [overview](overview.md), [type-system](type-system.md), [effects](effects.md), [runtime](runtime.md)
