# P

> P is a language for writing a distributed system's design as communicating state machines, together with the specifications it must meet and the test worlds it must survive. Its one idea is that a design is a program, so a checker can run every interleaving, drop, crash and timeout of it before any production code exists.

Made by Ankush Desai and colleagues (Microsoft Research 2013, AWS since 2019) · first paper PLDI 2013; current release **P 3.1.0** (NuGet, 2026-06-03), with `scenario` coverage monitors on `master` only · compiler on .NET 8, checkers in C# and Java, proofs via UCLID5 and Z3 · active, used inside AWS as a modelling language; it no longer generates production code.

Snippets are **(real)** when copied or lightly abridged from the cited source, and **(sketch)** when written for this page. No snippet was compiled for this page; sketches use only syntax checked against the grammar (`PParser.g4`), see [syntax](syntax.md).

## The pitch in one program

A server answers requests over a network that may lose the reply. A liveness specification says every request is eventually answered. The test closes the world. **(sketch)**

```p
event eReq: (client: machine, id: int);
event eResp: (id: int);

machine Server {
  start state Serve {
    on eReq do (r: (client: machine, id: int)) {
      if ($) send r.client, eResp, (id = r.id,);   // `$`: the checker explores both branches
    }                                               // false = the reply was lost
  }
}

machine Client {
  start state Init {
    entry (server: machine) {
      send server, eReq, (client = this, id = 1);  // asynchronous: enqueue and carry on
      goto Waiting;
    }
  }
  state Waiting { on eResp goto Done; }
  state Done { }
}

// Liveness without temporal logic: a run must not end in a `hot` state.
spec EveryRequestAnswered observes eReq, eResp {
  start state Idle { on eReq goto Pending; }
  hot state Pending { on eResp goto Idle; }
}

machine Main { start state Init { entry { new Client(new Server()); } } }

test tcOneRequest [main=Main]:
  assert EveryRequestAnswered in { Main, Client, Server };
```

```shell
p compile && p check -tc tcOneRequest -s 100
```

The checker runs schedules, picks `false` for `$` on some of them, and reports a liveness bug in the shape **(real, message template, `ControlledRuntime.cs`)** `"{0} detected liveness bug in hot state '{1}' at the end of program execution."`, plus a `.schedule` file that replays the exact run. Three things happened that are hard elsewhere: the network fault is one character of ordinary code, not a mock; the property is a small state machine rather than an LTL formula; and the search over interleavings and choices is the language's job, not a test framework's. The usual fix (a timer machine and a retry) is itself more P code that the same test then checks.

## What makes it different

### A system is machines that exchange events

Each machine has local variables, states with `entry`/`exit` code, per-state handlers, and an unbounded FIFO queue. Sends are asynchronous; there is no shared memory. `defer` keeps an event queued until a later state; `ignore` drops it. **(real, `Tutorial/2_TwoPhaseCommit/PSrc/Coordinator.p`, abridged)**

```p
state WaitForTransactions {
  on eWriteTransReq do (wTrans : tWriteTransReq) {
    currentWriteTransReq = wTrans;
    BroadcastToAllParticipants(ePrepareReq, wTrans.trans);
    StartTimer(timer);
    goto WaitForPrepareResponses;
  }
  on eReadTransReq do (rTrans : tReadTransReq) {
    // non-deterministically pick a participant to read from.
    send choose(participants), eReadTransReq, rTrans;
  }
  // when in this state it is fine to drop these messages as they are from the previous transaction
  ignore ePrepareResp, eTimeOut;
}

state WaitForPrepareResponses {
  defer eWriteTransReq;              // serialise transactions: leave new ones queued
  on ePrepareResp do (resp : tPrepareResp) { /* count votes */ }
  on eTimeOut goto WaitForTransactions with { DoGlobalAbort(TIMEOUT); }
}
```

What the runtime does: a machine runs uninterrupted between **scheduling points** (`send`, `new`, dequeue/`receive`, halt), so the checker interleaves machines only there.

### Every event must be handled, deferred or ignored

An event that arrives in a state with no handler, `defer` or `ignore` is a bug the checker reports. The 2013 paper calls this **responsiveness**. **(real, PLDI 2013 §6)**

> A majority of the bugs were due to unhandled events that we did not anticipate arriving.

What the checker does for free on every test: no unhandled events, no failed `assert`, no deadlock (a machine blocked in `receive` with nothing enabled), and all attached specs hold (`manual/testcases.md`).

### Nondeterminism is a language construct

`$` is a nondeterministic boolean, `choose(n)` an integer below `n`, `choose(xs)` an element of a collection. Timers, crashes and lossy networks are ordinary machines built from them; P has no clock. **(real, `Tutorial/Common/Timer/PSrc/Timer.p`)**

```p
state TimerStarted {
  entry {
    // Only fire the timer with a chance of 1/10 to avoid livelocks
    if(choose(10) == 0) {
      send client, eTimeOut;
      goto WaitForTimerRequests;
    } else {
      send this, eDelayedTimeOut;
    }
  }
  on eDelayedTimeOut goto TimerStarted;
  on eCancelTimer goto WaitForTimerRequests;
  defer eStartTimer;
}
```

What the compiler rejects: `choose(10001)` ("the maximum number of choices allowed in a `choose(expr)` is 10,000", `manual/expressions.md`).

### Specifications are observer machines

A `spec` observes events synchronously, at the moment they are sent, and cannot send, create or receive. Safety is an `assert`; liveness is a `hot` state the run must eventually leave. **(real, `manual/monitors.md`)**

```p
spec ReqIdsAreMonotonicallyIncreasing observes eRequest {
    // keep track of the Id in the previous request
    var previousId : int;
    start state Init {
        on eRequest do (req: tRequest) {
            assert req.rId > previousId,
            format ("Request Ids not monotonically increasing, got {0},
            previously seen Id was {1}", req.rId, previousId);
            previousId = req.rId;
        }
    }
}
```

What the compiler rejects inside a spec: **(real, template, `DefaultTranslationErrorHandler.cs`)** `'$', '$$', 'this', 'new', 'send', 'announce', 'receive', and 'pop' are not allowed in spec monitor '{monitor}'`.

### Tests close the world, and modules swap components

A test names a driver machine, a set of machines (a **module**), and the specs to assert. A binding `{ Abstract -> Real }` makes every `new Real(...)` create the abstraction instead, which is how P checks components compositionally. Parameterised tests expand at compile time. **(real, `Tutorial/1_ClientServer/PTst/Testscript.p`, `PSrc/ClientServerModules.p`)**

```p
module Client = { Client };
module Bank = { BankServer, Database };
module AbstractBank = { AbstractBankServer -> BankServer };

test tcAbstractServer [main=TestWithSingleClient]:
  assert BankBalanceIsAlwaysCorrect, GuaranteedWithDrawProgress in
  (union Client, AbstractBank, { TestWithSingleClient });

test param (nClients in [2, 3, 4]) tcParameterizedMultipleClients [main=TestWithConfig]:
  assert BankBalanceIsAlwaysCorrect, GuaranteedWithDrawProgress in
  (union Client, Bank, { TestWithConfig });
```

What the compiler checks: the module is closed (every machine created is in it), and every observed event is sent by some machine in it.

### Every bug replays

PChecker samples schedules (random, PCT, POS, and since July 2026 on `master`, feedback-guided). A bug yields a readable trace, a JSON trace, a graph, and a schedule file. **(real, `advanced/debuggingerror.md`)**

```shell
p check -tc tcAbstractServer -s 100
p check --replay PCheckerOutput/BugFinding/ClientServer_0_0.schedule -tc tcAbstractServer -v
```

```
<ErrorLog> Assertion Failed: PSpec/BankBalanceCorrect.p:76:9 Bank must accept
the withdraw request for 1, bank balance is 11!
```

Replay is exact only while every source of nondeterminism goes through the checker; a foreign C# function that calls `System.Random` breaks it silently ([effects](effects.md#foreign-functions-and-determinism)).

### Values are copied, so machines share nothing

Every assignment, argument and send payload is a deep copy; the only references are to machines. That is what makes interleaving only at sends sound. **(real, `manual/statements.md`)**

```p
var a: seq[string];
var b: seq[string];
b += (0, "b");
a = b; // copy value
a += (1, "a");
print a; // will print ["b", "a"]
print b; // will print ["b"]
```

What you pay: no closures, no recursive types, and "mutating" helpers must return the new value (`queue = AddElement(queue, "Hello", 1);`) ([memory](memory.md)).

### Since 3.0, the same language proves invariants

PVerifier proves inductive invariants for all system sizes via UCLID5 and Z3. Invariants quantify over machines and over messages `inflight`; proofs are named steps whose results are cached. **(real, `Tutorial/Advanced/8_LockServer/PSrc/System.p`, abridged)**

```p
Theorem safety {
    invariant unique_lock_holder:
        forall (n1: Node, n2: Node) :: n1.has_lock && n2.has_lock ==> n1 == n2;
    invariant unique_grant:
        forall (e1: eGrant, e2: eGrant) :: inflight e1 && inflight e2 ==> e1 == e2;
    invariant node_server_mutex:
        forall (n: Node, s: Server) :: !(n.has_lock && s.has_lock);
}
Proof {
    prove safety using system_config;
    prove default using system_config;   // P's built-in obligations: every event handled
}
```

A missing invariant is reported by name: **(real, `twophasecommitverification.md`)** `❓ Failed to verify invariant kondo: a6 at PSrc/System.p:27:12`. The catch: PVerifier accepts a restricted P (no `new`, `receive`, `while`, `seq`, `float`, and `choose` only as `x = choose(...)`), so the proved model is in practice a different program from the checked one ([verification](verification.md#what-pverifier-accepts)).

### The same specs check production logs

PObserve compiles the `spec` monitors to Java and runs them over service logs, through a hand-written parser that turns log lines into P events. **(real, `pobserve/example/lockserverwithpobservecli.md`)**

```
PObserve Spec Violation::
Assertion failure: PSpec/LockServerCorrect.p:44:9 Lock 0 is already acquired, expects lock error but received lock success.
```

The monitors are shared between design and production; the model's machines are not, and nothing checks that the implementation behaves like them.

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| Concurrency bugs found in a design before code exists | The checker owns the schedule and every `$`/`choose` | A model that is a second artefact beside the implementation |
| Faults (loss, crash, timeout) as ordinary code | Failure injectors and timers are machines | Each fault model must be written and kept honest |
| Specs in the same language as the model | `spec` monitors with `assert` and `hot` states | Monitors see events only; extra `announce`s leak into models |
| Free checks for unhandled events and deadlock | Handler tables per state are part of the semantics | `defer`/`ignore` boilerplate in every state |
| Exact replay of every bug | Schedules and seeds are artefacts | Foreign code must stay deterministic, unenforced |
| Sampling, bounded exhaustive search and proof | PChecker, PEx, PVerifier share the front end | Proof needs a restricted dialect and hand-written invariants |
| No data races and a direct SMT encoding | Value semantics: no data references | Deep copies everywhere; no closures, generics, sum or recursive types |

## Where it falls short

- No generics, sum types or recursive types; `any` plus runtime `as` casts fill the gap ([type-system](type-system.md#generics-traits-type-classes-absent)).
- Type aliases are transparent, and a spec in P's own repository indexes a map by the wrong kind of id unnoticed ([type-system](type-system.md#aliases-are-transparent-and-that-hid-a-bug)).
- "Found 0 bugs" after N schedules is a sample, and liveness is judged by end-of-run and a step-count heuristic ([verification](verification.md#liveness-in-practice-hot-states-and-temperature)).
- The proved model and the checked model are different programs; issue #971 shows the tutorial model failing in PVerifier ([verification](verification.md#what-pverifier-accepts)).
- No backend generates deployable code any more; models and code can drift ([runtime](runtime.md#from-executable-language-to-modelling-language)).
- Sends to a halted machine are dropped silently, which models crashes and can hide use-after-stop bugs ([effects](effects.md#halt-termination-as-an-event)).
- No language server, formatter or package manager; dependencies are copied by path ([tooling](tooling.md)).

## Try reading this

A failure detector pings nodes over an unreliable network, retries three times, and reports nodes that stay silent. A failure-injector machine (not shown) crashes some nodes; the spec says every crashed node is eventually reported. **(real, `Tutorial/4_FailureDetector/PSrc/FailureDetector.p`, `PSrc/Node.p`, `PTst/TestScript.p`, abridged)**

```p
event ePing: (fd: FailureDetector, trial: int);
event ePong: (node: Node, trial: int);
event eNotifyNodesDown: set[Node];

machine FailureDetector {
  var nodes: set[Node];
  var clients: set[Client];
  var attempts: int;
  var alive: set[Node];
  var respInCurrRound: set[machine];
  var timer: Timer;

  start state Init {
    entry (config: (nodes: set[Node], clients: set[Client])) {
      nodes = config.nodes;
      alive = config.nodes;
      clients = config.clients;
      timer = CreateTimer(this);
      goto SendPingsToAllNodes;
    }
  }

  state SendPingsToAllNodes {
    entry {
      var notRespondedNodes: set[Node];
      if(sizeof(alive) == 0)
        raise halt; // stop myself, no work to do, there are no alive nodes!
      notRespondedNodes = PotentiallyDownNodes();
      UnReliableBroadCast(notRespondedNodes, ePing, (fd =  this, trial = attempts));
      StartTimer(timer);
    }

    on ePong do (pong: (node: Node, trial: int)) {
      if (pong.node in alive) {
        respInCurrRound += (pong.node);
        if (sizeof(respInCurrRound) == sizeof(alive)) {
          CancelTimer(timer);
          goto ResetAndStartAgain;
        }
      }
    }

    on eTimeOut do {
      var nodesDown: set[Node];
      attempts = attempts + 1;
      if (sizeof(respInCurrRound) < sizeof(alive) ) {
        if(attempts < 3) {
          goto SendPingsToAllNodes;
        } else {
          nodesDown = ComputeNodesDownAndUpdateAliveSet();
          ReliableBroadCast(clients, eNotifyNodesDown, nodesDown);
        }
      }
      goto ResetAndStartAgain;
    }
  }

  state ResetAndStartAgain {
    entry {
      attempts = 0;
      respInCurrRound = default(set[Node]);
      StartTimer(timer);
    }
    on eTimeOut goto SendPingsToAllNodes;
    // detection has finish, these are all delayed pongs and must be ignored
    ignore ePong;
  }
  // PotentiallyDownNodes and ComputeNodesDownAndUpdateAliveSet: while loops over `nodes`
}

machine Node {
  start state WaitForPing {
    on ePing do (req: (fd: FailureDetector, trial: int)) {
      UnReliableSend(req.fd, ePong, (node = this, trial = req.trial));
    }
    on eShutDown do { raise halt; }
  }
}

test param (numNodes in [3, 4, 5], numClients in [2, 3, 4]) assume (numClients <= numNodes) tcTest_BalancedLoad [main=TestWithConfig]:
  assert ReliableFailureDetector in
  union { TestWithConfig }, FailureDetector, FailureInjector;
```

The texture: C-style declarations first in every body, named tuples as messages, sets as the main data structure, `raise halt` to stop, and reusable `Timer`, `FailureInjector` and `UnReliableSend` pulled in from `Tutorial/Common` by the project file.

## Where to go next

| Page | What it answers |
| --- | --- |
| [syntax](syntax.md) | Every construct in P 3.1 (and `master`), from the grammar, with examples |
| [assessment](assessment.md) | Status and release history, what a new language could take or leave, open questions, all sources |
| [type-system](type-system.md) | Primitives, named tuples, collections, `any`/`data`, machine references as permissions, what is missing, soundness holes |
| [effects](effects.md) | The effectful statements (`send`, `raise`, `goto`, `defer`, `receive`, `halt`, `announce`), nondeterminism, failure modelling, foreign determinism |
| [verification](verification.md) | Monitors, built-in properties, PChecker strategies, PEx, PVerifier and message chains, PObserve, scenario coverage, bug-finding evidence |
| [runtime](runtime.md) | Compiler pipeline, the four current backends and the removed ones, scheduling points, the shift from executable to modelling language |
| [memory](memory.md) | Value semantics by deep copy, frozen map keys, unbounded queues, machines halted but never freed |
| [metaprogramming](metaprogramming.md) | Almost none: module expressions, parameterised tests, generated host types, PeasyAI |
| [tooling](tooling.md) | `p` CLI, `.pproj`, Peasy for VS Code, no LSP, PeasyAI over MCP, Docker, stability record |
