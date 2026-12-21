# OxCaml: effects

Back to [overview](overview.md). OCaml 5 added **effect handlers** (a construct that catches an operation performed deep in a computation and receives the rest of that computation as a **continuation**, a value it can resume later) as an untyped runtime feature: any function may `perform` any effect, an unhandled one raises `Effect.Unhandled` at run time, and continuations are one-shot, enforced by a run-time check. OxCaml keeps that runtime and adds a capability-passing **safe interface** (`Effect.Safe.perform` takes a zero-size `Handler.t @ local` token), a `yielding` mode axis that tracks which closures may perform effects handled further up, **preemptible** fibers, fiber-local `Dynamic` variables, and data-race-free parallelism through modes. Typed effects (effect rows in types) exist only as research: "Modal Effect Types" (OOPSLA 2025) by Edinburgh and Jane Street authors, not implemented in OxCaml as of 2026-12-20. Exceptions remain the main error mechanism, and the older libraries (Lwt, Async) encode concurrency as monads.

## Effects in OCaml 5 **[OCaml 5]**

Declare an effect by extending the open type `Effect.t`, perform it, handle it with `try … with effect` (syntax since 5.3) **(real, OCaml manual 5.5, "Effect handlers")**:

```ocaml
open Effect
open Effect.Deep

type _ Effect.t += Xchg: int -> int t
let comp1 () = perform (Xchg 0) + perform (Xchg 1)

try comp1 () with
| effect (Xchg n), k -> continue k (n+1)
(* - : int = 3 *)
```

`effect P, k` patterns mix with value and `exception` cases in one `match`, which is enough for a scheduler **(real, manual)**:

```ocaml
match f () with
| () -> dequeue ()
| exception e -> print_endline (Printexc.to_string e); dequeue ()
| effect Yield, k -> enqueue k (); dequeue ()
| effect (Fork f), k -> enqueue k (); spawn f
```

| Construct | Meaning |
| --- | --- |
| `perform : 'a Effect.t -> 'a` | Suspend, transfer to nearest handler for this effect |
| `continue k v` / `discontinue k exn` | Resume with a value / raise an exception at the `perform` site |
| Deep handler (`Effect.Deep`, `try … with effect`) | Handles every effect of the computation; the handler is reinstalled on resume |
| Shallow handler (`Effect.Shallow.fiber`, `continue_with k v h`) | Handles the first effect only; caller supplies the next handler. "OCaml does not provide syntax support for shallow handlers" |
| `Effect.Unhandled e` | Raised "at the point of the corresponding perform" when no handler matches: "There is no static effect safety" |

### One-shot continuations

**(real, manual)**:

```ocaml
try perform (Xchg 0) with
| effect Xchg n, k -> continue k 21 + continue k 21
(* Exception: Stdlib.Effect.Continuation_already_resumed. *)
```

"Every captured continuation must be resumed either with a continue or discontinue exactly once"; at-most-once is a dynamic check, at-least-once is unchecked, and "Not resuming continuations will leak the memory allocated for the fibers" plus any resources held. The manual's reasons for refusing multi-shot: one-shot covers concurrency, needs no stack copying, and multi-shot "would easily break linearity of resources such as sockets and file descriptors". A finaliser can discontinue an abandoned continuation (`Gc.finalise (fun k -> try ignore (discontinue k Unwind) with _ -> ()) k`), but PLDI 2021 measured that attaching one to every continuation slows the generator benchmark 4.1×.

### Limits

"OCaml's effects are synchronous": they cannot be performed from signal handlers, finalisers, memprof callbacks or GC alarms, and "It is not possible for an effect to cross a call to `caml_callback`" (C calling back into OCaml). Both give `Effect.Unhandled`. The same holds across JavaScript frames under js_of_ocaml ([runtime.md](runtime.md#javascript-and-wasm)).

### How fibers work (PLDI 2021)

Each handler runs its computation on a **fiber**, a heap-allocated stack segment: "In order to keep fibers small, this area is initially 16 words in length… On stack overflow, we copy the whole fiber to a new area with double the size." Every OCaml function prologue gets a stack-overflow check; leaf functions with frames under a 16-word "red zone" skip it. Switching fibers saves and loads two words (stack pointer, exception pointer), possible because "OCaml does not generate pointers into the stack". C calls run on the system stack. Continuations are pointers to suspended fibers, which is why one-shot is cheap and multi-shot would need copying.

| Cost (PLDI 2021, one Intel machine) | Value |
| --- | --- |
| Overhead on code that does not use effects | "mean 1% overhead on a comprehensive macro benchmark suite" |
| Allocate fiber and switch | 23 ns |
| `perform` to handler | 5 ns |
| `continue` | 11 ns |
| Return from fiber | 7 ns |
| Generator over a depth-25 tree vs hand-CPS / monad | 2.76× slower than hand CPS; monad 8.69× slower than CPS |
| Chameneos (context switches) | effects fastest; monad 1.67×, Lwt 4.29× slower |
| Web server tail latency vs Lwt and Go (single core) | "MC performs best in terms of tail latency" |

## Effects in OxCaml **[OxCaml]**

### The safe interface: a handler token

OxCaml's `stdlib/effect.mli` marks the upstream `perform` with an alert and adds a token-passing API **(real, OxCaml `stdlib/effect.mli`, 2026-12-19)**:

```ocaml
external perform : 'a t -> 'a = "%perform"
[@@alert unsafe_effects "Use [Effect.Safe.perform]. [Effect.perform] may not \
                         function correctly on Js_of_ocaml"]

module Handler : sig
  (** A value of type [Effect.Handler.t] at mode [local] is proof that the
      current function is running within an effect handler, and hence may
      perform effects. *)
  type t : void mod external_ many stateless immutable
end

module Safe : sig
  val perform : Handler.t @ local -> 'a t -> 'a
end

module Deep : sig
  ...
  module Safe : sig
    val try_with
      :  (Handler.t @ local -> 'b -> 'a) @ unyielding
      -> 'b
      -> 'a effect_handler
      -> 'a
  end
end
```

`void` means the token occupies zero bytes at run time; `local` means it cannot escape the handler's dynamic extent; the computation must be `unyielding` (it cannot itself perform effects handled outside without a token for them). Usage **(real, from the ox9 notes)**:

```ocaml
type _ Effect.t += Ask : int Effect.t

let body (h : Effect.Handler.t @ local) () = Effect.Safe.perform h Ask + 1

let answer =                                (* 42 *)
  Effect.Deep.Safe.try_with body ()
    { effc = fun (type a) (e : a Effect.t) ->
        match e with
        | Ask -> Some (fun (k : (a, _) Effect.Deep.continuation) ->
                   Effect.Deep.continue k 41)
        | _ -> None }
```

This is a **capability** (an unforgeable value whose possession grants an operation) style, like Effekt's or Scala's capture-checked capabilities, but it says nothing about *which* effects a token may perform: `Ask` and any other effect go through the same `Handler.t`, so `Unhandled` is still possible at run time. What the token and the `yielding` axis do guarantee is that a `perform` happens inside *some* handler on the current stack, which the js_of_ocaml OxCaml branch uses to decide which functions need CPS translation ([runtime.md](runtime.md#javascript-and-wasm)). The `With_handler` variants thread an outer handler's token into the handler callbacks.

### The `yielding` mode **[OxCaml · Stable]**

Yielding "tracks whether a function is permitted to perform effects that will be handled in its parent stack". Globals default to `unyielding`, locals to `yielding`; a closure capturing a yielding value is yielding **(real, `testsuite/tests/typing-modes/yielding.ml`)**:

```ocaml
let my_effect : (unit -> unit) @ yielding = print_endline "Hello, world!"
(* Error: This value is "yielding" but is expected to be "unyielding". *)

let () = with_effect (fun k ->
  let closure @ local unyielding = fun () -> k () in
  run_unyielding k)
(* Error: The value "k" is "yielding"
       but is expected to be "unyielding" *)
```

### Preemptible fibers **[OxCaml, experimental]**

`Effect.Deep.Preemptible.match_with` takes a fourth handler field, `tickc`, called on a runtime timer tick (`Domain.Tick.with_ ~interval_usec`); returning `Preempt` performs the built-in `Effect.Preemption` effect at the next allocation or poll point. "Like `Thread.create`, creating a preemptable fiber splits the active TLS state." The ox9 notes say preemption is native-only.

### Fiber-local dynamic variables **[OxCaml]**

`Stdlib.Dynamic` (PR #6412): a variable bound for the extent of a call, inherited by child fibers, safe to read in parallel **(real, ox9 notes)**:

```ocaml
let depth : int Dynamic.t = Dynamic.make ()
let current () = match Dynamic.get depth with Null -> 0 | This d -> d
let nested () = Dynamic.with_temporarily depth 1 ~f:current     (* 1 *)
```

This is the closest built-in to Effect-TS's `FiberRef` / a `Layer`-provided service.

## Typed effects: research status

| Work | What | Status 2026-12-20 |
| --- | --- | --- |
| Tang, White, Dolan, Hillerström, Lindley, Lorenzen, "Modal Effect Types", OOPSLA 2025 | Effect types as *modes* on the context rather than rows on every arrow, so `map : (a → b) → List a → List b` needs no effect variable; masking, a prototype language Metl | The paper sketches "an extension to OCaml, building on … modal types for OCaml"; future work: "implementing our system as an extension to OCaml". Not in OxCaml |
| `yielding` axis + `Handler.t` | Tracks *whether* a function may perform outward effects, not *which* | In OxCaml (Stable axis, new stdlib API in 5.4.0+ox9) |
| Yarrow (Aarhus, arXiv 2607.15876) | Program logic for regions + one-shot/multi-shot handlers, Iris/Rocq | Research language "inspired by the runtime of OCaml" |
| Upstream OCaml typed effects | No proposal merged; 5.5 adds no effect features | — |

The modal-effects paper's central example is that a traditional effect system (Koka) would read `map`'s unannotated type as total; the modal approach lets an unannotated higher-order function be effect-polymorphic by default. That is the same problem the [TypeScript/Effect](../typescript-effect/overview.md) `R` channel solves by inference.

## Exceptions **[OCaml 5]**

Exceptions are the primary error channel: extensible variant `exn`, raised with `raise` (with backtrace) or `raise_notrace` (control flow, very cheap), caught by `try … with` or `match … with exception`. They are not in function types. `Result`/`Or_error` (Base) are the typed alternative. OxCaml interactions:

| Rule | Status |
| --- | --- |
| `exn` crosses portability and contention; an exception constructor "belongs to the capsule it originally was defined in", and arguments are required portable when raised from a portable function | [OxCaml · Stable] |
| Only global exceptions may be raised (exceptions cannot be stack-allocated) | [OxCaml · Stable] |
| `[@zero_alloc]` (relaxed) ignores allocation on paths that raise with a backtrace | [OxCaml · Stable] |
| Known soundness hole: exceptions defined inside first-class modules can smuggle uncontended data across capsules | Documented in the modes reference |

## Concurrency libraries

| Library | Model | Built on | Notes |
| --- | --- | --- | --- |
| Lwt | Promises as a monad (`let*`) | Callbacks | Prior approach; "applications using these libraries end up being in monadic form" (PLDI 2021) |
| Async (Jane Street) | Deferreds as a monad, single-threaded scheduler | Callbacks | Jane Street's production style; the OxCaml parallelism intro mentions "Integration to existing concurrency frameworks such as Async" |
| Eio | Direct-style structured concurrency, capability-passing I/O (`env#net`), switches for cancellation and resource lifetimes | Effects | Patched builds in the OxCaml opam repository (`oxcaml-eio*`) |
| Domainslib | Task pool, `parallel_for` over domains | Effects + domains | Upstream OCaml 5 |
| Picos | Interoperability layer: one effect-based interface schedulers implement | Effects | — |
| Miou | Scheduler for system software, explicit domain placement | Effects | — |
| `parallel` (Jane Street) | Fork/join (`Parallel.fork_join2`), parallel sequences and arrays, work-stealing scheduler | Domains + modes | OxCaml-only: needs `portable`/`contended` ([memory.md](memory.md#11-concurrency)) |

Library facts other than the `parallel` and Eio rows come from the libraries' public descriptions (not re-read in full for this page).

### Cancellation and resources

There is no built-in cancellation. Eio cancels a fiber by raising `Eio.Cancel.Cancelled` at its next suspension point, and a switch (`Switch.run`) waits for children and releases resources attached with `Switch.on_release`. `discontinue k exn` is the primitive that lets a scheduler run a suspended fiber's cleanup (`Fun.protect ~finally` blocks execute as the exception unwinds). Resources held by a fiber that is simply dropped are released only by a finaliser, if any.

## What a designer could take (options)

| Option | Gain | Cost |
| --- | --- | --- |
| Fibers as growable heap stack segments, one-shot continuations | Cheap `perform` (ns), direct-style async, exceptions and backtraces keep working | No multi-shot; at-least-once unchecked; C/JS frames block effects |
| Token (capability) per handler, `local` so it cannot escape | Statically "inside some handler"; zero bytes at run time; helps JS selective CPS | Does not track *which* effects; extra parameter everywhere |
| A `yielding` mode instead of effect rows | Backwards compatible, no effect variables | Coarse (one bit) |
| Modal effect types | Effect polymorphism without annotations on `map` | Research; complex (multimodal type theory) |
| Preemption as an effect | User-level schedulers get time slicing | Signal-safety constraints, native-only |
| Fiber-local `Dynamic` | Service lookup without threading | Dynamic scoping |

## Sources

- OCaml manual 5.5, ["Effect handlers"](https://ocaml.org/manual/5.5/effects.html): syntax, one-shot rules, shallow handlers, limitations (fetched 2026-12-20).
- OxCaml `stdlib/effect.mli` and `testsuite/tests/effects-safe/*.ml`, `typing-modes/yielding.ml` at `87bed6c` (2026-12-19).
- [OxCaml modes intro](https://oxcaml.org/documentation/modes/intro/) (yielding, forkable) and [modes reference](https://oxcaml.org/documentation/modes/reference/) (exceptions, capsules, soundness hole).
- Sivaramakrishnan et al., "Retrofitting Effect Handlers onto OCaml", PLDI 2021, [arXiv 2104.00250](https://arxiv.org/abs/2104.00250): fibers, costs, benchmarks.
- Tang et al., "Modal Effect Types", OOPSLA 2025, [arXiv 2407.11816](https://arxiv.org/abs/2407.11816): abstract, OCaml plan, future work.
- Mathiasen, Timany, Birkedal, ["Yarrow"](https://arxiv.org/abs/2607.15876) (2026).
- Madhavapeddy, ["OxCaml 5.4.0+ox9"](https://anil.recoil.org/notes/oxcaml-ox9-improvements): `Handler.t` (#6281), `Dynamic` (#6412), preemption (#5913).
- [OCaml 5.5.0 release notes](https://ocaml.org/releases/5.5.0): no new effect features.
- OxCaml opam repository (`oxcaml/opam-repository`, 2026-12-08): patched Eio packages.
