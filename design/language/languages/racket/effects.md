# Racket: effects, control and concurrency

Racket has no effect types, but it has the most complete set of *control* primitives of any production language in this study: delimited, composable, multi-shot continuations with multiple prompt tags; continuation marks for dynamic context; `dynamic-wind`; continuation barriers. Exceptions, parameters (dynamic binding), generators and even the REPL are defined in terms of them. Concurrency is Concurrent ML: threads plus first-class *events* combined with `sync`. *Custodians* give hierarchical, kill-everything-below-me resource management. Parallelism comes in three forms: futures, places, and since Racket 9.0 parallel threads. Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not run.

---

## 1. The model: continuations, frames, marks

The Reference defines evaluation in terms of a *continuation* (the rest of the computation) partitioned into *frames*, each annotated with *continuation marks* (key/value pairs). A *prompt* is a frame annotated with a *prompt tag*; a *delimited continuation* is the frames from the current point out to the nearest prompt with a given tag; a *continuation barrier* is a frame that forbids jumping back into the region it protects (Reference §1.1.10–1.1.11). Everything in this page is defined on that model:

| Feature | Defined as |
| --- | --- |
| Exceptions | A handler chain stored in continuation marks; uncaught exceptions abort to the default prompt (Reference §1.1.14) |
| Parameters | A *parameterization* stored in a continuation mark, mapping each parameter to a thread cell (§1.1.13) |
| Stack traces | Continuation marks recorded by the compiler (`errortrace` adds more) |
| The REPL surviving an error | A prompt around each interaction (Guide §10.2) |
| `with-handlers`, `raise` | "Implemented in terms of prompts and aborts" (Guide §10.2) |

---

## 2. Prompts and aborts

`call-with-continuation-prompt` installs a prompt with a tag; `abort-current-continuation` jumps to the nearest prompt with that tag, passing values to its handler. **(real, Guide §10.2)**

```racket
> (define (escape v)
    (abort-current-continuation
     (default-continuation-prompt-tag)
     (lambda () v)))
> (+ 1 (+ 1 (+ 1 (+ 1 (+ 1 (+ 1 (escape 0)))))))
0
> (+ 1
     (call-with-continuation-prompt
      (lambda ()
        (+ 1 (+ 1 (+ 1 (+ 1 (+ 1 (+ 1 (escape 0))))))))
      (default-continuation-prompt-tag)))
1
```

`make-continuation-prompt-tag` creates a fresh tag that is `equal?` to nothing else, so independent libraries never catch each other's control effects. This is the role an effect label plays in a handler-based language.

---

## 3. Continuations: composable, full, escape

### 3.1 Composable continuations behave like functions

`call-with-composable-continuation` captures the frames up to the nearest prompt; applying the result *extends* the current continuation with them. **(real, Guide §10.3)**

```racket
> (define saved-k #f)
> (define (save-comp!)
    (call-with-composable-continuation
     (lambda (k) (set! saved-k k) 0)))
> (+ 1 (+ 1 (+ 1 (save-comp!))))
3
> (saved-k 0)
3
> (saved-k 10)
13
> (saved-k (saved-k 0))
6
```

`saved-k` is called three times: continuations are *multi-shot*. The continuation is dynamic, not syntactic: captured inside a recursive `sum`, it becomes `(lambda (x) (+ 5 (+ 4 (+ 3 (+ 2 (+ 1 x))))))`.

### 3.2 `call/cc` aborts first

`call/cc` captures the same frames, but applying it first removes the current continuation up to the prompt (running `dynamic-wind` post-thunks) and then reinstates the captured one. **(real, Guide §10.3)**

```racket
> (+ 1 (+ 1 (+ 1 (save-comp!))))
3
> (+ 1 (saved-k 0))     ; composable: 1 + 3
4
> (+ 1 (+ 1 (+ 1 (save-cc!))))
3
> (+ 1 (saved-k 0))     ; full: the outer (+ 1 _) is discarded
3
```

`call/ec` (escape continuation) only aborts and is valid only during its dynamic extent. `call-in-continuation` runs a thunk *in* a continuation (Racket 7.6+), so the thunk sees the target's marks and handlers.

### 3.3 The classical operators as a library

`racket/control` provides every published delimited-control operator on top of prompts: Felleisen's `prompt`/`control`, Danvy and Filinski's `reset`/`shift`, Shan's `shift0`/`control0`, Sitaram's `%`/`fcontrol`, Hieb and Dybvig's `spawn`, Queinnec's `splitter`, Gunter et al.'s `cupto`, each with a tag-taking variant (Reference §10.4.1). The reduction rules are documented. **(real, Reference §10.4.1)**

```text
(reset val) => val
(reset E[(shift k expr)]) => (reset ((lambda (k) expr)
                                     (lambda (v) (reset E[v]))))
  ; where E has no reset
```

### 3.4 `dynamic-wind`

`dynamic-wind` runs a pre-thunk every time control enters its body and a post-thunk every time control leaves it, including by continuation jumps in both directions. **(real, Reference §10.4)**

```racket
> (let ([v (let/ec out
             (dynamic-wind
              (lambda () (display "in "))
              (lambda ()
                (display "pre ")
                (display (call/cc out))
                #f)
              (lambda () (display "out "))))])
    (when v (v "post ")))
in pre out in post out
```

The output shows re-entry: the body is left, then re-entered by invoking a saved continuation, and the pre-thunk runs again. This is why multi-shot continuations and resource cleanup interact badly: a `dynamic-wind` that closes a file on exit would have to reopen it on re-entry.

### 3.5 Barriers

Racket installs a continuation barrier around exception handlers, macro transformers, compile-time evaluation, custom port procedures, parameter guards, will procedures and more; a full-continuation jump into a barrier-protected region raises `exn:fail:contract:continuation` (Reference §10.4). Barriers are how the runtime keeps re-entry out of code that cannot tolerate it.

### 3.6 Continuation marks

`with-continuation-mark` attaches a key/value to the current frame *without* breaking tail position, and `continuation-mark-set-first` reads the nearest. The ICFP 2019 paper explains why this needed a Chez Scheme patch: "body remains in tail position ... which is why continuation marks cannot be implemented simply by wrapping body with push and pop operations"; the native implementation is "3-4 times as fast as a library-based implementation". **(sketch)**

```racket
(define (current-request-id) (continuation-mark-set-first #f 'request-id))
(define (handle req)
  (with-continuation-mark 'request-id (request-id req)
    (process req)))            ; still a tail call
```

---

## 4. Effect handlers as a library

### 4.1 Generators

`racket/generator` is built on continuations: `yield` captures the generator's continuation and returns to the caller. **(sketch, API from `racket/generator`)**

```racket
(require racket/generator)
(define g (generator ()
            (let loop ([i 0])
              (yield i)
              (loop (add1 i)))))
(g) ; 0
(g) ; 1
```

### 4.2 A deep handler in a dozen lines

An algebraic effect handler is a prompt whose handler receives the operation and the captured continuation. With a private tag per effect, Racket's prompts give exactly that. **(sketch)**

```racket
(define state-tag (make-continuation-prompt-tag 'state))

(define (get)   ((call-with-composable-continuation
                   (λ (k) (abort-current-continuation state-tag 'get #f k))
                   state-tag)))
(define (put v) ((call-with-composable-continuation
                   (λ (k) (abort-current-continuation state-tag 'put v k))
                   state-tag)))

(define (run-state s thunk)
  (call-with-continuation-prompt
   thunk
   state-tag
   (λ (op arg k)
     (case op
       [(get) (run-state s   (λ () (k (λ () s))))]
       [(put) (run-state arg (λ () (k (λ () (void)))))]))))

(run-state 1 (λ () (put (+ 1 (get))) (get)))   ; => 2
```

`k` is multi-shot, so the same skeleton implements backtracking (call `k` once per choice) and search. This is the pattern behind effect libraries on Racket (for example the `effect-racket` package; not read for this page). What it does not give is a *type* for the set of effects a function may perform: that is the gap between Racket and Koka/Unison/effect.

### 4.3 What this means for multi-shot handlers

Racket shows that a production runtime can support multi-shot delimited continuations everywhere, including through `dynamic-wind`, parameters and exceptions. The price is visible in three places: every resource protocol must decide what re-entry means (§3.4); continuation capture has a cost that depends on stack depth ([memory](memory.md#10-effects-continuations-and-async)); and serializing a continuation needs a whole-program transformation ([runtime](runtime.md#6-serializable-closures-and-continuations)). This is direct evidence for [design.md open question 11](../../design.md#open-question-11-continuations).

---

## 5. Exceptions

`raise` sends any value to the handler chain; `with-handlers` installs predicates and handlers; `exn` structs carry a message and continuation marks; `exn:fail:contract`, `exn:fail:syntax`, `exn:fail:out-of-memory`, `exn:break` are subtypes. Exception handlers run under a barrier and in the context of the `raise` (so a handler can return a value to the raise point for `raise ... #t` continuable exceptions). 9.1 added `exn-classify-errno` for portable errno symbols. **(sketch)**

```racket
(with-handlers ([exn:fail:filesystem? (λ (e) 'missing)])
  (file->string "/nope"))
```

*Breaks* are asynchronous exceptions (`exn:break`) delivered by `break-thread` (or Ctrl-C), enabled or disabled per dynamic extent (`parameterize-break`); `dynamic-wind` pre-thunks run with breaks disabled (Reference §10.4).

---

## 6. Parameters: dynamic binding as a reader effect

A parameter is a procedure that reads a value from the current *parameterization*; `parameterize` installs a new one for a dynamic extent. Parameters are "both thread-specific and continuation-specific" (Reference §1.1.13). **(sketch)**

```racket
(define current-region (make-parameter "us-east-1"))
(define (bucket-arn name) (format "arn:aws:s3:~a::~a" (current-region) name))
(parameterize ([current-region "eu-west-1"])
  (bucket-arn "photos"))
```

This is effect's `Context.Reference` (a service with a default) built into the language: `current-output-port`, `current-namespace`, `current-custodian`, `current-inspector` are all parameters. Two costs: parameter lookup walks continuation marks, so its cost "can depend (to a limited degree) on continuation size", and reading a parameter blocks a future, because the future has no continuation context until it is touched ([parallel threads post](https://blog.racket-lang.org/2025/11/parallel-threads.html)). Parameterizations are not serializable, so stateless web servlets cannot use `parameterize` ([runtime](runtime.md#6-serializable-closures-and-continuations)).

---

## 7. Custodians: hierarchical resource management

A custodian owns threads, file and TCP ports, listeners, sockets, places and GUI eventspaces created while it is `current-custodian`; custodians form a tree, and shutting one down "forcibly and immediately closes the ports, TCP connections, etc., that it manages, as well as terminating (or suspending) its threads", recursively (Reference §1.1.15). **(sketch)**

```racket
(define (run-untrusted-plugin thunk)
  (define cust (make-custodian))
  (custodian-limit-memory cust (* 64 1024 1024))      ; shut down if it holds > 64 MB
  (parameterize ([current-custodian cust])
    (thread-wait (thread thunk)))
  (custodian-shutdown-all cust))                       ; closes everything it opened
```

Memory accounting is per custodian: `current-memory-use` with a custodian argument reports bytes reachable from its threads, and `custodian-limit-memory` shuts a custodian down after a GC finds it over its limit. **(real, Reference §14.7)**

```racket
> (with-handlers ([exn:fail:out-of-memory? (λ (e) (error "Caught OOM exn"))])
    (call-in-nested-thread
     (λ ()
       (custodian-limit-memory cust (* 1024 1024))
       (make-bytes (* 4 1024 1024))
       "Not OK")
     cust))
Caught OOM exn
```

Custodians are dynamic, not lexical: they do not run user cleanup code (no finalizers, no `dynamic-wind`); they close OS resources and stop threads. `kill-thread` "terminates the specified thread immediately" without unwinding (Reference §11.1), so user-level cleanup needs breaks (`break-thread`) or will executors. `make-custodian-box` holds a value only until its custodian shuts down, and is itself a synchronizable event. DrRacket runs each user program under its own custodian, which is why "Stop" reliably kills everything a program started; `racket/sandbox` combines custodians, code inspectors and security guards.

| | Racket custodian | effect `Scope` | Unix process group |
| --- | --- | --- | --- |
| Owns | Threads, OS handles, places, sub-custodians | Finalizers registered with it | Processes |
| Shutdown runs user code | No | Yes (finalizers, in reverse) | No (signals) |
| Hierarchical | Yes | Yes (child scopes) | Partly |
| Memory accounting/limits | Yes | No | Via cgroups |

---

## 8. Threads and parallelism

### 8.1 Coroutine threads

`thread` creates a preemptively scheduled *coroutine thread*: concurrent, interleaved with others on one OS thread, with sequential consistency among them (Reference §1.1.12). Threads have mailboxes (`thread-send`, `thread-receive`), and `#:keep 'results` (9.0) lets `thread-wait` return the thunk's results.

### 8.2 Events and `sync` (Concurrent ML)

A *synchronizable event* is a first-class value representing something that may become ready: a channel get or put, a thread finishing, a port becoming readable, an alarm, a will executor with a ready will, a custodian box, a semaphore. `sync` waits for the first of several; `choice-evt`, `wrap-evt`, `handle-evt` (tail position), `guard-evt`, `nack-guard-evt` combine them without committing. This is John Reppy's Concurrent ML, which Racket "was an early adopter of" ([parallel threads post](https://blog.racket-lang.org/2025/11/parallel-threads.html)). A server loop is a recursive function over `sync`. **(sketch, after Guide §18.7)**

```racket
(define (serve items)
  (sync
   (handle-evt producer-chan (λ (i) (serve (append items (list i)))))
   (if (null? items)
       never-evt
       (handle-evt (channel-put-evt consumer-chan (car items))
                   (λ (_) (serve (cdr items)))))))
```

### 8.3 Futures

`future` runs a thunk in parallel until it reaches a *blocking* operation: "anything that inspects the full continuation or requires atomic execution relative to Racket threads" (parameter reads, exceptions, port writes, `equal?`-based hash tables). Then it waits until `touch` runs it sequentially (Guide §20.2). The futures visualizer shows where.

### 8.4 Places

A place is "effectively a new Racket instance that can run in parallel to other places" in the same process; places communicate only by place channels, whose messages are immutable data (mutable strings, vectors, boxes and hashes are copied to immutable ones), ports (whose OS handles are duplicated), and explicitly shared flvectors, fxvectors and byte strings (Reference §11.5). Places are the closest Racket gets to isolates.

### 8.5 Parallel threads (Racket 9.0)

Since 9.0, `(thread thunk #:pool 'own)` or a `make-parallel-thread-pool` pool runs a thread on another OS thread. Internally "a parallel thread is backed by combination of a future and a coroutine thread": when a future would block, a parallel thread "synchronizes enough with other threads to continue". Measured on an 8-core M2 (4 performance cores) in the announcement: `fib 40` in 4 parallel threads ran ×3.7 faster than sequential; a string-heavy variant ×3.7 at 4 threads and ×3.9 at 8; a variant reading parameters 14 million times ran ×4 in parallel threads but ×0.8 in futures. The lock overhead on purely sequential programs is "up to 6-8%" on fine-grained hash and port benchmarks ([parallel threads post](https://blog.racket-lang.org/2025/11/parallel-threads.html)). Coroutine threads remain the default for backward compatibility.

Parallel threads give up sequential consistency: they "expose the underlying machine's memory-consistency model", but Chez Scheme's fences guarantee that "Racket code might observe out-of-order writes, but it never observes ill-formed Racket objects". Atomic mode no longer excludes other parallel threads, only coroutine threads (same post).

| | Coroutine thread | Parallel thread | Future | Place |
| --- | --- | --- | --- | --- |
| Parallel | No | Yes | Yes, until blocked | Yes |
| Shared heap | Yes | Yes | Yes | No (messages; explicit shared vectors) |
| Full language (parameters, exceptions, I/O) | Yes | Yes, with synchronization | No, blocks | Yes |
| Memory model | Sequentially consistent | Machine model, no ill-formed objects | Machine model | Per place |
| Managed by custodians | Yes | Yes (pools too) | No | Yes |

### 8.6 Engines

`racket/engine` runs a computation for a bounded amount of time and suspends it, which is how a scheduler or a time-limited evaluator (`racket/sandbox`, `call-with-deep-time-limit` in Rosette) is built.

---

## 9. Will executors

A *will* is a procedure registered for a value; when the GC proves the value unreachable, the will becomes ready, and a program runs it explicitly with `will-execute` (wills "are not executed automatically, because certain programs need control to avoid race conditions"). A will executor is an event, so a dedicated thread can `sync` on it (Reference §16.3). Details and examples are in [memory](memory.md#9-resources-that-are-not-memory).

---

## 10. What Racket has and lacks, against effect

| effect (TypeScript) | Racket |
| --- | --- |
| `E` channel in the type | None in Racket; contracts can say what a function raises only at run time |
| `R` channel (requirements) | Parameters (dynamic, with defaults, not in types); units for static linking of components |
| Layers | Units (first-class, linkable components with signatures, checked at link time) or plain modules |
| Fibers and structured concurrency | Coroutine/parallel threads with custodians; no automatic parent-child join |
| Interruption | `kill-thread` (immediate, no unwinding) or breaks (`exn:break`, unwinds) |
| `Scope` finalizers | `dynamic-wind`, custodians (no user code), will executors |
| Schedules, retries | Libraries |
| `Effect.gen` | Direct style: effects are ordinary calls; generators via continuations |
| Durable workflows | Serializable continuations in the stateless web server ([runtime](runtime.md#6-serializable-closures-and-continuations)) |

## Options this suggests

| Option | From | Cost |
| --- | --- | --- |
| Multi-shot delimited continuations with tags as the single control primitive; exceptions, generators, parameters and handlers as libraries | §2–§4 | Re-entry semantics for every resource protocol; capture cost; a typed layer still needed for effect rows |
| Continuation marks as the mechanism for dynamic context (request IDs, tracing, handlers), keeping tail calls | §3.6 | Needs runtime support for good performance |
| Custodian trees as the unit of resource ownership and memory accounting, separate from lexical cleanup | §7 | Two cleanup mechanisms to explain |
| Concurrent ML events as the concurrency algebra | §8.2 | Unfamiliar to most programmers |
| Several parallelism primitives with different sharing guarantees (futures, places, parallel threads) | §8 | Users must choose; places' message rules differ from threads' |

## Sources

All fetched 2026-12-20.

- Racket Guide: [10 Exceptions and Control](https://docs.racket-lang.org/guide/control.html) (exceptions, prompts, continuations), [18 Concurrency and Synchronization](https://docs.racket-lang.org/guide/concurrency.html), [20 Parallelism](https://docs.racket-lang.org/guide/parallelism.html), read in full (code in 18 and 20 skimmed).
- Racket Reference: [1.1 Evaluation Model](https://docs.racket-lang.org/reference/eval-model.html) §1.1.10–1.1.15 read in full; [10.4 Continuations](https://docs.racket-lang.org/reference/cont.html) read in full incl. `racket/control`; [Continuation Marks](https://docs.racket-lang.org/reference/contmarks.html), [Parameters](https://docs.racket-lang.org/reference/parameters.html), [Breaks](https://docs.racket-lang.org/reference/breakhandler.html), [Exceptions](https://docs.racket-lang.org/reference/exns.html) (skimmed); [11.1 Threads](https://docs.racket-lang.org/reference/threads.html), [Synchronization](https://docs.racket-lang.org/reference/sync.html), [11.4 Futures](https://docs.racket-lang.org/reference/futures.html), [11.5 Places](https://docs.racket-lang.org/reference/places.html), [Engines](https://docs.racket-lang.org/reference/engine.html); [14.7 Custodians](https://docs.racket-lang.org/reference/custodians.html) read in full; [16.3 Wills and Executors](https://docs.racket-lang.org/reference/willexecutor.html).
- [Parallel Threads in Racket v9.0](https://blog.racket-lang.org/2025/11/parallel-threads.html) (Flatt, Culpepper, Findler, Massaccesi, Tobin-Hochstadt, 2025-11-23), read in full.
- Flatt et al., *Rebuilding Racket on Chez Scheme*, ICFP 2019, [PDF](https://www.cs.utah.edu/plt/publications/icfp19-fddkmstz.pdf): §4 (continuations, marks) read.

Not verified: the `run-state` handler and generator sketches were not run; `effect-racket` was not read.
