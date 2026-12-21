# P: effects, concurrency and the environment

P has no effect system in the type-theory sense. No type records what a function does. Instead it has a fixed set of effectful *statements*, each with an exact meaning in the actor model: `send`, `new`, `raise`, `goto`, `receive`, `announce`, `halt`, plus the nondeterministic choices `$`, `$$` and `choose`. The compiler restricts where each may appear (in a spec monitor, in a value-returning function, in a handler). The checker treats sends, creates and receives as the only points where other machines may run, and treats every nondeterministic choice as a branch to explore. Errors are assertions and "unhandled event" failures, and there are no exceptions. Foreign code is reachable through foreign functions, which must stay deterministic except through checker-controlled random calls. This page covers each construct, then failures and timers, then a comparison with effect handlers and effect-ts.

Back to [overview](overview.md).

Snippets are **(real)** when copied from the cited source and **(sketch)** when written for this page.

## The machine model

A P program is a set of machines running concurrently. Each machine has a store, a current state and an unbounded FIFO queue. **(real, `manual/statemachines.md`)**

> - Each P state machine has an **unbounded FIFO buffer** associated with it.
> - Sends are **asynchronous**, i.e., executing a send operation `send t,e,v;` adds event `e` with payload value `v` into the FIFO buffer of the target machine `t`.
> - Variables and functions declared within a machine are **local** …
> - After executing the entry function, a machine tries to **dequeue an event** from its input buffer or **blocks** if the buffer is empty.

There is no shared memory. The docs state it directly: "P is a purely message-passing based language and does not support primitives for shared memory concurrency. However, shared memory concurrency can always be modeled using message passing" (`tutorial/common.md`).

Delivery is reliable and FIFO *per sender*. **(real, `advanced/psemantics.md`)**

> Sends are **reliable, buffered, non-blocking, and directed** (not broadcast). … events are dequeued in the **causal order** in which they were sent. Events from two different concurrent machines will be interleaved by the checker, but events from the same machine always appear in the same order. … arbitrary message re-ordering must be explicitly modeled in P.

The difference from Agha's actors: "Each state machine in P has an **unbounded FIFO buffer** associated with it instead of an unbounded bag in actors".

## The effectful statements

| Statement | Effect | Allowed in a `spec`? |
| --- | --- | --- |
| `send t, e, v;` | Enqueue `(e, v)` on `t`; a scheduling point | No |
| `new M(v)` | Create a machine; its start state's `entry` receives `v`; a scheduling point | No |
| `raise e, v;` | Abort the current handler and handle `e` *now*, before the queue | Yes, but not in a value-returning function |
| `goto S, v;` | Run `exit`, change state, run `S`'s `entry(v)` | Yes |
| `receive { case e: … }` | Block inside a handler until one of the listed events arrives; all others are implicitly deferred | No |
| `announce e, v;` | Deliver `(e, v)` to monitors only | No |
| `raise halt;` / `send t, halt;` | Stop a machine; later sends to it are dropped | (`halt` is an event) |
| `$`, `$$`, `choose(…)` | Nondeterministic choice explored by the checker | No |
| `print`, `assert` | Log; fail the schedule | Yes |

The compiler enforces the spec column. **(real, template, `DefaultTranslationErrorHandler.cs`)**

```
'$', '$$', 'this', 'new', 'send', 'announce', 'receive', and 'pop' are not allowed in spec monitor '{monitor}'
function '{f}' is non-deterministic or has side effects (new/send/receive/announce); cannot be called from spec monitor '{monitor}'
```

Functions that return values may not change control state. **(real, templates)**

```
'raise' is only allowed in functions that do not return a value
state changes are only allowed in functions that do not return a value
```

That is the whole "effect discipline": a static distinction between handlers (may `goto`/`raise`), value functions (may `send` but not change state) and monitor code (may do none of the outward effects).

## `raise` is a local exception that becomes an event

`raise` ends the function stack and makes the current state handle the event immediately. The manual's analogy is an exception. **(real, `manual/statements.md`)**

```p
state DoAddOrRemove {
    entry
    {
        if($)
            raise eAddOperation, transaction; // terminates function
        else
            raise eRemoveOperation, transaction; // terminates function

        assert false; // valid, as this is unreachable
    }

    on eAddOperation do (trans: tTransaction) { ... }
    on eRemoveOperation do (trans: tTransaction) { ... }
}
```

Unlike an exception, `raise` cannot be caught by a caller: the handler is looked up in the *state's* table, not up the call stack.

## `defer` and `ignore`: the queue as part of the state

`defer E` leaves `E` in the queue while the machine is in this state. Dequeue scans from the front for the first non-deferred event. `ignore E` drops it. **(real, `manual/statemachines.md`)**

> Whenever a machine encounters a dequeue event, the machine goes over its unbounded FIFO buffer from the front and removes the first event that is not deferred in its current state, keeping rest of the buffer unchanged.

The 2PC coordinator serialises transactions by deferring new ones while one is in flight, and drops stale votes after it. **(real, `Coordinator.p`)**

```p
state WaitForTransactions {
  // ...
  // when in this state it is fine to drop these messages as they are from the previous transaction
  ignore ePrepareResp, eTimeOut;
}

state WaitForPrepareResponses {
  // defer requests, we are going to process transactions sequentially
  defer eWriteTransReq;
  // ...
}
```

`defer` creates a liveness risk (an event deferred forever). The 2013 paper made it a default liveness check: "an event cannot be potentially deferred forever". Current P has no built-in "deferred forever" check that the docs describe; liveness is the user's `hot` monitors ([verification](verification.md#liveness-in-practice-hot-states-and-temperature)).

## `receive`: blocking inside a handler

`receive` is P's version of `await`. It suspends the handler with its local variables intact, and every other event is deferred until a listed one arrives. **(real, `Tutorial/1_ClientServer/PSrc/Server.p`)**

```p
fun ReadBankBalance(database: Database, accountId: int) : int {
    var currentBalance: int;
    send database, eReadQuery, (accountId = accountId,);
    receive {
      case eReadQueryResp: (resp: (accountId: int, balance: int)) {
        currentBalance = resp.balance;
      }
    }
    return currentBalance;
}
```

This is a one-shot continuation in disguise (a continuation captures the rest of the computation so it can resume later; one-shot means it resumes at most once). The checker's runtime implements it by parking the machine's task, and a `Receive` is a scheduling point (`ControlledRuntime.cs`: `ScheduleNextEnabledOperation(AsyncOperationType.Receive)`). There is no multi-shot resumption anywhere in P.

## Nondeterminism is explicit

All nondeterminism the checker explores comes from three sources: the schedule (which enabled machine runs next), `$`/`$$`, and `choose`. **(real, `manual/expressions.md`)**

```p
choose() // returns true or false, is equivalent to $
choose(10) // returns an integer x, 0 <= x < 10
choose(x) // if x is set or seq then returns a value from that collection
```

> Note that the maximum number of choices allowed in a `choose(expr)` is 10,000. … `choose(10001) // throws a compile-time error`

`$$` is a *fair* boolean choice (lexer token `FAIRNONDET : '$$'`). The manual does not document it; that fairness means the checker may not always pick the same branch is **unverified**. The 2013 paper allowed nondeterminism only in ghost (environment) machines; today any machine may use `choose`. The tutorials use it inside system models as well (the 2PC coordinator reads from a random participant).

### Failures, timers and networks are machines

A timer is a machine that may fire at any point. P has no clock, so "time" is just the possibility of an event. **(real, `Tutorial/Common/Timer/PSrc/Timer.p`)**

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

A node failure is a `halt` sent by a failure-injector machine. **(real, `Tutorial/Common/FailureInjector/PSrc/FailureInjector.p`)**

```p
state FailOneNode {
  entry {
    var fail: machine;
    if(nFailures == 0)
      raise halt; // done with all failures
    else
    {
      if($)
      {
        fail = choose(nodes);
        send fail, eShutDown, fail;
        nodes -= (fail);
        nFailures = nFailures - 1;
      }
      send this, eDelayNodeFailure;
    }
  }
  on eDelayNodeFailure goto FailOneNode;
}
```

Loss and duplication are send wrappers built from `$` and `choose(3)` (Paxos tutorial: `UnreliableBroadcast`, `UnreliableBroadcastMulti`). This is the same move Blood's standard library makes with fault-injection layers, and the same move [design.md §10](../../design.md#10-verification-engines) proposes with `S3Sim.failAt(fault)`. The difference: in P the fault model is a *machine* in the closed system, not a handler wrapped around code.

## `halt`: termination as an event

**(real, `manual/expressions.md`)**

> whenever a P machine throws an `unhandled event` exception because of a `halt` event then the machine is automatically destroyed or halted and all events sent to that machine instance there after are equivalent to being dropped to ether.

The C# runtime does exactly this: a send to a halted target returns `EnqueueStatus.Dropped` (`ControlledRuntime.cs`). In the 2013 core calculus, sending to a deleted machine was an error transition (SEND-FAIL2); today it is silent. This is a semantic change: it models crashed nodes, and it can also hide a bug where a machine is used after it stopped.

## Errors

There are no exceptions, no typed error channel and no `try`. Failure is one of these, all ending the schedule as a bug:

| Failure | Source |
| --- | --- |
| `assert e, msg` is false | User code or a monitor |
| Unhandled event in the current state | Default property |
| Deadlock: a machine blocked in `receive` with nothing else enabled | Default property ("Deadlock detected. Client(7) is waiting to receive an event, but no other controlled tasks are enabled." **(real, 2PC tutorial)**) |
| Monitor left in a `hot` state | Liveness |
| Dynamic cast failure, `send` to `null`, out-of-range index, `choose` on an empty collection | Runtime checks |

A protocol-level error (a rejected request) is ordinary data: an enum status in the response payload (`WITHDRAW_ERROR`, `TIMEOUT`).

## Foreign functions and determinism

A function declared without a body is implemented in C# (for PChecker) or Java (for PEx and PObserve). It receives the calling `StateMachine` as an extra argument, and nondeterminism must go through it so that the checker controls and replays it. **(real, `Tutorial/PriorityQueue/PForeign/PriorityQueueFunctions.cs`)**

```csharp
/*
 * Modeling Nondeterminism or Randomness in Foreign Functions
 */
public static IPValue ChooseElement(tPriorityQueue queue, StateMachine machine)
{
    // one can write a nondeterministic foreign function using the machine.*Random functions.
    // all machine.TryRandom*() functions are controlled by the P checker during exploration.
    var index = (PInt)machine.TryRandom((PInt)queue.Size());
    machine.LogLine("Choosing element at location: " + index);
    return queue.GetElementAt(index);
}
```

PEx forbids even that. **(real, `Tutorial/2_TwoPhaseCommit/PForeign/PExForeignCode.java`)**

```java
/* Not allowed to use data non-determinism in PEx foreign code. So we cannot do the following:
    public static PNamedTuple ChooseRandomTransaction(PInt uniqueId) {
        ...
        Random rand = new Random();
```

Nothing enforces these rules: a foreign function that calls `System.Random` or reads a clock breaks replay without any error. The 2013 paper made the same assumption for C: "The foreign functions are assumed to terminate and to limit any side effect to the provided memory."

The docs and code have drifted. The 2PC tutorial page says `ChooseRandomTransaction` is a foreign function "just to demonstrate that P supports this functionality"; the current `PTst/Client.p` implements it in P with `choose(10)`.

## Monitors observe synchronously

A `spec` runs *inside* the `send` or `announce` that produces an event it observes. **(real, `manual/monitors.md`)**

> each time there is a `send` or `announce` of an event during the execution of a system, all the monitors or specifications that are observing that event are executed synchronously at that point.

So a monitor sees sends, not receives. A property such as "the response arrived before X" can only be stated over send order, or with an extra `announce`. `announce` exists to give monitors information that is not on the wire (the initial balances in ClientServer; state changes in the espresso machine).

## Comparison with effect handlers and effect-ts

| Concern | P | effect-ts (`Effect<A, E, R>`) | Algebraic effects and handlers |
| --- | --- | --- | --- |
| What code may do | Fixed statements; the compiler restricts them by context | `R` lists required services | Effect rows |
| Swapping implementations | Module binding `{ Abstract -> Real }` at test-declaration time | `Layer` provision | Handlers |
| Concurrency | Actors with FIFO queues; no shared memory | Fibers sharing a heap, `Queue`, `Ref` | Usually user-defined |
| Waiting | `receive` (one-shot, inside a handler) | `yield*` on an Effect | `resume` (one- or multi-shot) |
| Errors | `assert` and unhandled events end the run | Typed `E`, defects, `Cause` | Effects or exceptions |
| Nondeterminism | `$`, `choose`, schedule; all owned by the checker | `Random`, `Clock` services, `TestClock` | A `choose` effect with a handler |
| Cancellation | `halt` (kills a machine; later sends dropped) | Interruption with finalizers | Handler discards the continuation |
| Resources | None in P; foreign code only | `Scope`, `acquireRelease` | Handlers with finalisation |

The closest analogy for an effect-ts user: a P machine is a fiber whose only operations are `Queue.offer` on other fibers' queues and `Queue.take` on its own with a filter (`defer`). Its whole environment comes from a `Layer` chosen by the test (the module binding), and every `Random` call is a branch point.

## Sources

- P manual (`Docs/docs/manual/`): `statemachines`, `statements`, `expressions`, `monitors`, `functions`, `foreigntypesfunctions`, `modulesystem`; `advanced/psemantics.md`; tutorials `clientserver`, `twophasecommit`, `failuredetector`, `paxos`, `common`; all read 2026-12-20
- Source: `Tutorial/Common/Timer/PSrc/Timer.p`, `Tutorial/Common/FailureInjector/PSrc/{FailureInjector,NetworkFunctions}.p`, `Tutorial/2_TwoPhaseCommit/{PSrc/Coordinator.p,PTst/Client.p,PForeign/PExForeignCode.java}`, `Tutorial/PriorityQueue/PForeign/*.cs`, `Src/PCompiler/CompilerCore/DefaultTranslationErrorHandler.cs`, `Src/PCompiler/CompilerCore/Parser/PLexer.g4` (`$$`), `Src/PChecker/CheckerCore/SystematicTesting/ControlledRuntime.cs` (scheduling points, dropped sends)
- Desai et al., PLDI 2013, §2 to §4 (ghost machines, `delete`, SEND-FAIL rules, foreign C functions, call transitions)
