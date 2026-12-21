# Links: effects

Links has one row-polymorphic effect system that grew by accretion. It began with two built-in effects on function arrows: `wild` (this code cannot be translated to SQL) and `hear:A` (this code may receive messages of type `A` from its mailbox). Effect handlers were added in 2016 as user-defined operations in the same row, with deep, shallow and parameterised handlers whose continuations may be resumed many times. Session-typed channels, which are linear, were added alongside, and the combination turned out to be unsound until control-flow linearity was added in 2023–2024; that fix is behind a flag. There is no `IO` effect, no exceptions in the type system outside sessions, and no resource-safety construct. Back to [overview](overview.md).

Version read: Links `master` at `7100e28` (2025-06-20) and the `eio` branch (2026-12-13). Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not compiled.

---

## 1. Effects in one example

A handler gives meaning to an abstract operation; the type records which operations a computation may still perform. `do Choose` performs an operation, `case <Choose => k>` handles it with `k` the continuation. **(real, `examples/handlers/choose.links`)**

```links
fun choice() {
  var x = if (do Choose()) { 2 } else { 4 };
  var y = if (do Choose()) { 8 } else { 16 };
  x + y
}

sig positive : (Comp(a, {Choose:Bool |e})) -> Comp(a, {Choose{_} |e})
fun positive(m)() {
  handle(m()) {
    case <Choose => k> -> k(true)
    case x   -> x
  }
}

sig enumerate : (Comp(a, {Choose:Bool |e})) -> Comp([a], {Choose{_} |e})
fun enumerate(m)() {
  handle(m()) {
    case <Choose => k> -> k(true) ++ k(false)
    case x -> [x]
  }
}
```

`enumerate(choice)()` resumes `k` twice per `Choose`, giving `[10, 18, 12, 20]` (worked out by hand, not run). Handlers need the `--enable-handlers` flag (every handler test in `tests/handlers.tests` passes `args : --enable-handlers`).

## 2. Effect rows on arrows

A function type is `(A1, …, An) {E}-> B`, where `E` is a **row**: a set of labels with types plus an optional row variable standing for "whatever else". The same machinery types records and variants ([type-system](type-system.md#4-rows-records-variants-and-effects-share-one-mechanism)). **(real, quick-help, "Function types and effects")**

```
  -X->           {|X}->
  ->             {|_}->
  {E}~>          {wild,E}~>
  ~X~>           {|X}~>
  ~>             {|_}~>
  {:A}~>         {hear:A}~>
  {:A,E}~>       {hear:A,E}~>
```

A label can be **present** with a type, **absent** (`Op-`), or **presence-polymorphic** (`Op{p}`, written `Op{_}` when anonymous). A handler's output row marks the handled operation as `{_}`: it may or may not be there, depending on the caller. Absence is how a type says "this callback must not do X". **(real, `tests/handlers.tests`)**

```links
sig allChoices : (Comp(a, {Choose:Bool|e})) -> Comp([a], {Choose- |e})
fun allChoices(m)() {
  shallowhandle(m()) {
    case x -> [x]
    case <Choose -> k> -> allChoices(fun(){k(true)})() ++ allChoices(fun(){k(false)})()
  }
}
```

An operation's own signature uses `=>` (`Choose : () => Bool`); its effect row is always empty, "as any effects they might have are ultimately conferred by their handlers" (Hillerström & Lindley 2016 §2.1).

Rows are Rémy-style: unification, not subtyping. The Liberating Effects paper's claim is that "the abstraction required to implement extensible effects and their handlers is exactly row polymorphism" (TyDe 2016, abstract). Because rows unify across sequenced code, every computation in one **effect scope** (a function body, or a handled computation) shares one row (wiki "Control-flow linearity").

### Effect sugar

Raw rows are noisy, so 0.9 added sugar behind `effect_sugar`: higher-order functions share the caller's row implicitly, type aliases get an implicit row parameter, presence variables may be omitted. **(real, CHANGES.md, 0.9)**

```links
# map : ((a) -e-> b, [a]) -e-> [b]   can be written as
sig map : ((a) -> b, [a]) -> [b]

# typename Comp(a, e::Eff) = () ~e~> a   can be written as
typename Comp(a) = () ~> a
```

The wiki page "Effect Sugar" documents eight options (`presence_omit`, `alias_omit`, `contract_operation_arrows`, `open_default`, `arrows_show_implicit_effect_variable`, `arrows_curried_hide_fresh`, `all_implicit_arrows_share`, `final_arrow_shares_with_alias`). One of them exists because the obvious desugaring gave the wrong type for a structure carrying an effectful helper (`Map(a, b)` holding an ordering function); the fix inserts a flexible effect variable and lets inference decide. **(real, wiki "Effect Sugar")**

```links
sig upd_s : (a, S(a)) ~> S(a)
↦ (effect sugar)
sig upd_s : (a, S(a, { |e})) ~%f~> S(a, { |e})
↦ (inference)  e = f  if the helper is used, otherwise e ≠ f
```

0.9.7 added `effectname` aliases for rows. **(real, CHANGES.md, 0.9.7)**

```links
effectname State(s, e::Eff) = {Get:s, Put:(s) -> () |e};
sig f : () ~State(Int, {})~> ()
```

## 3. The built-in effects

| Label | Meaning | Who introduces it |
| --- | --- | --- |
| `wild` | Cannot run inside a database query: general recursion, I/O, most primitives | Recursive functions, primitives typed with `~>` |
| `hear:A` | May receive messages of type `A` from the current process's mailbox | `recv`, `receive`, and anything that calls them |
| `SessionFail` | A session endpoint failed (peer gone, cancelled) | Session primitives. 0.9.8 added `expose_session_fail`; turning it off folds `SessionFail` into `wild`, and commit #1202 (2024-10, after the last release) made hiding the default |

The Liberating Effects paper: "The wild effect captures all intrinsic effects such as I/O, randomness, divergence, etc. … though the wild effect is much stricter as without it general recursion is disallowed. In our current implementation intrinsic effects cannot be handled by a handler, instead they are given a predefined interpretation by the interpreter" (§2.1). So I/O is one coarse label, and its purpose is the database tier ([tiers §8](tiers.md#8-the-database-tier-translation-guaranteed-by-an-effect)), not effect tracking.

## 4. Handlers: deep, shallow, parameterised

A **deep** handler (`handle`) stays installed around the continuation, so the handler sees every later operation. A **shallow** handler (`shallowhandle`) handles one operation; the continuation runs unhandled unless re-wrapped, which suits state machines. A **parameterised** handler threads a value through resumptions. **(real, `tests/handlers.tests`)**

```links
# deep, parameterised: k takes the resumption value and the new parameter
handle({ var s = do Get; do Put(s + 1); var s = do Get; do Put(s + s); do Get })(s <- 2) {
  case <Get => k>    -> k(s, s)
  case <Put(p) => k> -> k((), p)
  case x -> x
}

# shallow: re-handle explicitly
fun state(m)(s) {
  shallowhandle(m()) {
    case <Get -> k>    -> state(fun(){k(s)})(s)
    case <Put(p) -> k> -> state(fun(){k(())})(p)
    case x -> x
  }
}
```

Clauses are written with `->` or `=>` before the continuation; the 0.9.8 changelog says the two currently mean the same thing, and deep vs shallow is chosen by the `handle` / `shallowhandle` form ([syntax](syntax.md)) (0.9.8 syntax; older papers write `case Op(p, k) ->` and `case Return(x) ->`). Without parameters, state is the classic function-returning handler. **(real, `examples/handlers/deep_state.links`)**

```links
sig evalState : (s) -> (Comp({Get:s,Put:(s) => () |e}, a)) -> Comp({Get{_},Put{_} |e}, a)
fun evalState(st)(m)() {
  (handle(m()) {
    case x -> fun(_)  { x }
    case <Get => k>    -> fun(st) { k(st)(st) }
    case <Put(p) => k>  -> fun(_)  { k(())(p) }
  })(st)
}
```

| Feature | Server (interpreter) | Client (JavaScript) |
| --- | --- | --- |
| Deep handlers | Yes | Yes, higher-order CPS backend when handlers are enabled |
| Shallow handlers | Yes | No: "CPS compilation of shallow handlers is currently not supported" (`irtojs.ml`) |
| Multi-shot resumption | Yes | Yes (deep) |
| Parameterised handlers | Yes | Not verified |

The client backend is selected in `irtojs.ml`: with handlers enabled, `Higher_Order_Continuation`, else `Default_Continuation`. The theory is "Continuation Passing Style for Effect Handlers" (FSCD 2017) and "Effect Handlers via Generalised Continuations" (JFP 2020), whose generalised continuation is a stack of (pure continuation, handler) pairs so that forwarding an unhandled operation is a walk down a list ([runtime](runtime.md#3-the-server-interpreter-a-cek-machine-with-generalised-continuations)). The last `master` commit (June 2025) is "Fix higher-order CPS (#1217)", closing issue #1097 "CPS compilation is broken for inlined handled computations".

Handlers cannot catch the built-in effects, so a handler cannot intercept I/O for testing.

## 5. Errors

There is no checked-exception or `Either` convention in the language. `error(msg)` aborts with a run-time error, list functions such as `hd` are partial, and failure as an operation is a user convention. **(real, `examples/handlers/exceptions.links`, abridged)**

```links
sig fail : (exn) {Fail:(exn) => b |_}-> b
fun fail(e) {do Fail(e)}

sig parseInt : (String) {Fail:(String) => Int|_}-> Int
fun parseInt(s) { if (isInt(s)) stringToInt(s) else fail(s) }

sig catchResume : (Comp(a, {Fail:(String) => Int |e})) -> Comp(a, {Fail{_} |e})
fun catchResume(m)() {
  handle(m()) {
    case x -> x
    case <Fail(s) => k> -> println("Conversion failure: " ^^ s); k(0)
  }
}
```

`escape k in { … }` binds an escape continuation (a one-shot `return` for the enclosing block). **(real, `tests/continuations.tests`)**

```links
escape return in {1+(escape e in {return(2+2)})}
# 4 : Int
```

### Exceptions over session channels

Session exceptions (`--session-exceptions`, built on handlers) add `raise`, `try L as x in M otherwise N` and `cancel`. Raising discards the continuation, so every linear channel the continuation held is cancelled, and a peer blocked on it raises in turn. **(real, wiki "Exceptions and Session Types")**

```links
fun go() {
  try {
    var t = fork (fun (s) { cancel(s) });
    var (res, _) = receive(t);
    res
  } as (x) in {
    "result: " ^^ intToString(x)
  } otherwise {
    "exception"
  }
}
```

The translation into handlers (Fowler et al. 2019 §5.4): **(real)**

```
⟦raise⟧                         = do raise
⟦try L as x in M otherwise N⟧   = handle ⟦L⟧ with
                                    return x ↦ ⟦M⟧
                                    raise r  ↦ cancel r; ⟦N⟧
```

"rather than invoking the resumption r we cancel it, assuming the natural extension of cancellation to arbitrary linear values, whereby all free names in the value are cancelled". On the client, which does not closure-convert continuations, the compiler emits a function per `raise` that "inspects all affected variables and cancels any affected endpoints in the continuation" (§5.4).

## 6. Concurrency: processes and mailboxes

Processes are Erlang-style: `spawn { e }` returns a process id, `pid ! msg` sends, `receive { case … }` takes the next message and pattern-matches it. "Unlike Erlang, it is an error if no case matches, which fits better with our discipline of static typing" (Cooper et al. 2006 §2.1). A process id is typed by its mailbox. **(real, `prelude.links` line 1333)**

```links
typename Pid(a::Type) = Process({hear: a});
```

**(real, `core/lib.ml` comments, abridged)**

```
spawn     : (() {wild{p},hear{q}:a|e}-> _) {hear{_}:_|e}~> Process({wild{p},hear{q}:a|e})
spawnWait : (() {wild{_},hear{_}:_|e}-> a) {hear{_}:_|e}~> a
```

The 2006 paper gives the core rule: a function type records the message type its body may receive, and application requires the caller's mailbox type to match. **(real, Cooper et al. 2006, Fig. 17, as text)**

```
Γ; C ⊢ s : A →C B    Γ; C ⊢ t : A          Γ; C ⊢ t : 1               Γ; C ⊢ receive : C
─────────────────────────────────          ──────────────────────
       Γ; C ⊢ s t : B                       Γ; D ⊢ spawn t : P(C)
```

The paper names the cost: simulating a synchronous call "has the unfortunate side-effect of polluting the type of process P's mailbox, to include a different constructor for each distinct type of reply message" (§6). Its proposed fixes were the join calculus or FRP; what Links actually added was session types (§7) and, in 0.9, MVU for client code ([tiers §11](tiers.md#11-model-view-update-on-the-client)).

| Primitive | Behaviour |
| --- | --- |
| `spawn { e }` | New process, here |
| `spawnClient { e }` | New process in the browser of the current request |
| `spawnAt(loc, { e })` | At `here()` or `there()` (the client) |
| `spawnWait { e }` | Run and wait for the result; a failure propagates to the waiter (`eio` branch) |
| `spawnAngel { e }` | A process the main program waits for before exiting |
| `self()`, `recv()`, `receive { … }` | Own pid; next message; next message with match |

Scheduling is co-operative on both tiers. On the server the interpreter checks for a context switch every 100 evaluation steps (as documented on the `eio` branch); that branch keeps "one OCaml domain, the shared 100-step budget, and Links' explicit continuations and resumptions. OCaml effects handle runtime suspension" (`HANDOVER.md`, "Decisions to preserve"). Mailbox delivery is FIFO; by default a send hands the next turn to a blocked receiver (`mailbox_receiver_first=true`).

## 7. Session types

A **session type** describes a protocol on a channel endpoint: `!A.S` sends an `A` then continues as `S`, `?A.S` receives, `[+| L: S, … |+]` selects a branch, `[&| L: S, … |&]` offers branches, `End` closes, and `~S` is the dual (the other end's view). Endpoints are linear: each must be used exactly once, which is what makes the protocol a static guarantee. **(real, `examples/sessions/calc.links`)**

```links
typename Calc = [&|Add:?Int.?Int.!Int.End, Mul:?Int.?Int.!Int.End|&];

sig calc : (Calc) ~> ()
fun calc(s) {
  offer (s) {
    case Add(s) -> var (x,s) = receive(s); var (y,s) = receive(s); var s = send(x+y,s); close(s)
    case Mul(s) -> var (x,s) = receive(s); var (y,s) = receive(s); var s = send(x*y,s); close(s)
  }
}

sig user : (~Calc) ~> Int
fun user(s) {
  var s = select Mul s;
  var (x, s) = receive(send(6,send(7,s)));
  close(s);
  x
}

user(fork (calc))
```

Each operation returns the endpoint at its next type, so the code rebinds `s` after every step. Rows apply to choices: a client that only selects `Add` gets `∀ρ.⊕{Add : !Int.!Int.?Int.End; ρ} → Int` (Lindley & Morris 2017 §1.2). `fork` creates a channel and a child process; `new()` creates an **access point** (a rendezvous where `accept` and `request` pair up endpoints), used for servers with many clients. With access points the system loses deadlock freedom: "Adding access points results in a system that is not deadlock-free, deterministic, or terminating, but that still satisfies subject reduction and a weak form of progress" (Lindley & Morris 2017 §1.1).

The prelude types `fork` with a control-flow-linear failure operation. **(real, `prelude.links` line 1340)**

```links
sig fork : forall s::Session,e::Row(Any).((s) {SessionFail:() =@ [||]}~> ()) ~e~> ~s
```

## 8. Linear values meet multi-shot continuations

A continuation that captured a linear channel and is resumed twice uses the channel twice. Links shipped this way for years; issue #544 ("Interaction between session-typed communication and effects is broken") shows a deadlock and a type-safety violation. The POPL 2024 paper's version sends an `Int` where a `String` is expected. **(real, Tang, Hillerström, Lindley, Morris 2024, §1)**

```links
sig outch : () ~> !Int.!String.End
fun outch() {
  fork(fun(ic) {
    var (i, ic) = receive(ic);   # receive the integer
    var (s, ic) = receive(ic);   # receive the string
    println(intToString(i) ^^ s);
    close(ic)
  })
}

handle({
  var oc = outch();
  var msg = if (do Choose) 42 else 84;
  var oc = send(msg, oc);
  do Fail;
  var oc = send("well-typed", oc);
  close(oc)
}) {
  case <Fail> -> ()
  case <Choose => resume> -> resume(true); resume(false)
}
```

"Running the program causes a segmentation fault when printing the received values, as it erroneously attempts to concatenate a string with an integer" (§1).

The fix is **control-flow linearity**: an operation is either control-flow-linear (its continuation must be resumed exactly once; `A =@ B`, invoked with `lindo`, handled with `case <Op =@ r>`) or control-flow-unlimited (`A => B`, `do`). An effect scope is unlimited by default; `xlin` switches it, irreversibly, to linear, after which linear variables may be used but only linear operations performed. **(real, wiki "Control-flow linearity")**

```links
links> fun g1() {xlin; if (lindo Choose) 42 else 84};
g1 = fun : () {Choose:() =@ Bool|_::Lin}-> Int

links> handle (g1()) {case <Choose =@ r> -> r(true) + r(false)};
<stdin>:1: Type error: Variable r has linear type
    `(Bool) {}~@ Int'
but is used 2 times.
In expression: handle (g1()) {case <Choose =@ r> -> r(true) + r(false)}.
```

Using a channel without `xlin` is rejected, because the channel's type is unlimited-kinded there. **(real, wiki "Control-flow linearity")**

```links
links> fun(ch) {xlin; var x = if (lindo Choose) 42 else 84; close(send(x,ch))};
fun : (!(Int).End) {Choose:() =@ Bool|_::Lin}~> ()

links> fun(ch) {var x = if (lindo Choose) 42 else 84; close(send(x,ch))};
<stdin>:1: Type error: The function
    `send'
has type
    `(Int, !(Int).a::Session) ~b~> a::Session'
while the arguments passed to it have types
    `Int'
and
    `c::(Unl,Mono)'
```

A multi-shot handler can still run inside linear code, provided its computation is fully handled first. **(real, wiki "Control-flow linearity")**

```links
links> fun(ch) { xlin;
                 var x = handle ({if (do Choose) 42 else 84})
                         {case <Choose => r> -> r(true) + r(false)};
                 close(send(x,ch)) };
fun : (!(Int).End) {Choose{_::Lin}|_::Lin}~> ()
```

Error messages from the test suite show the other rejections: "Variable .* of linear type .* is used in a non-linear continuation", "… is used in a deep handler", "Use of variable .* of linear type .* in unlimited function binding", and for the #544 programs "Effect row type .* can not be made linear" (`tests/handlers.tests`, `tests/control_flow_linearity.tests`).

| | Status |
| --- | --- |
| Flag | `--track-control-flow-linearity` (code, `basicsettings.ml`); CHANGES.md and the wiki write `--control-flow-linearity` |
| Default | Off, on `master` and `eio` as read |
| With the flag off | The pre-2024 rules apply; I did not find a check that rejects the #544 programs without it |
| Paper's ML-style variant (`Q°eff`, qualified types, no annotations, finer-grained) | Not in Links |

The design-choice note in the wiki explains why `xlin` is a separate construct: neither of `fun(x) {lindo L; x}` and `fun(x) {xlin; lindo L; x}` has a type more general than the other, the same reason `linfun` exists for functions.

## 9. Resources and cancellation

There is no `finally`, `bracket`, `defer` or destructor. Session endpoints are the one resource the type system tracks: `End` is linear since 0.9 ("must be eliminated using `close`. This solves a class of memory leaks with session-typed applications", CHANGES.md), and failure cancels endpoints transitively (§5). Database connections open on first use and are not scoped (quick-help: "a connection is automatically opened if one is not already open"). In the runtime, cancellation of a web request's evaluation releases its mailbox (`eio`: "A final result, error or Eio cancellation releases the active mailbox"), but there is no user-visible cancellation of a process.

## 10. Compared with Koka and effect-ts

| | Links | Koka ([effects](../koka/effects.md)) | effect-ts ([overview](../typescript-effect/overview.md)) |
| --- | --- | --- | --- |
| Rows | Rémy rows, labels unique, presence `{p}`/`-` | Ordered rows, duplicate labels allowed | Union types in `R` and `E` |
| I/O | One built-in `wild`, unhandleable | Built-in `io` family, some handleable | Services in `R` |
| Resumption | Many times, deep or shallow, parameterised | Many times; kinds (`fun`, `val`, `ctl`) | Fibers, no user continuations |
| Linear resources with multi-shot | Control-flow linearity, opt-in flag | Not tracked | Not applicable |
| Resources | Linear `End` only | `finally`, `initially` | `Scope`, `acquireRelease`, Layers |
| Concurrency | Processes, typed mailboxes, session types | Async effect library | Fibers, structured concurrency |

## 11. Options this suggests

| Option | Links' evidence | Cost |
| --- | --- | --- |
| One row mechanism for records, variants, effects and choices | Works; a single unifier and kind system (`Row`, `Presence`, subkinds) | Errors mention rows and presence variables; the wiki needed eight sugar options |
| An effect whose meaning is "cannot be moved to target T" (`wild`) | Gives a static guarantee of SQL translation | Coarse: all I/O and recursion collapse into one label |
| Absence (`Op-`) as a negative capability | "This callback may not do X" without subtyping | Users must reason about presence variables |
| Multi-shot handlers with linear resources | Unsound without control-flow linearity; sound with it (POPL 2024 proof) | An extra kind (`Lin`/`Any`) on effect rows, `xlin`, `lindo`, `=@`; still opt-in after two years |
| Exceptions as handlers that cancel the continuation's linear values | Gives failure semantics to linear protocols over the network | Requires tracking which values a continuation holds; done by a code-generation workaround on the client |
| Typed mailboxes | Simple | Type pollution for request/reply; session types were the escape |

## Sources

Source code (`github.com/links-lang/links`, `master` at `7100e28`; `eio` branch, 2026-12-13): `prelude.links` (session primitives, `Pid`, route handler types), `core/lib.ml` (process primitive types), `core/irtojs.ml` (CPS backends, shallow-handler refusal), `core/basicsettings.ml` (`track_control_flow_linearity`), `core/lexer.mll` (keywords), `tests/handlers.tests`, `tests/continuations.tests`, `tests/sessions.tests`, `tests/control_flow_linearity.tests` (error-message regexes), `examples/handlers/{choose,exceptions,deep_state}.links`, `examples/sessions/{calc,two-factor}.links`, `CHANGES.md` (0.7–0.9.8, `eio` unreleased), `HANDOVER.md` on `eio`.

Wiki: "Control-flow linearity" (read in full; all quoted REPL output is from here), "Effect Sugar" (read in full), "Exceptions and Session Types", "Distribution".

Issue #544 on GitHub: https://github.com/links-lang/links/issues/544 (the original unsound programs).

Papers:

- Hillerström & Lindley, "Liberating Effects with Rows and Handlers", TyDe 2016: https://homepages.inf.ed.ac.uk/slindley/papers/links-effect.pdf (§1–§2 read in full; §3–§4 calculus and abstract machine skimmed).
- Hillerström, Lindley, Atkey, Sivaramakrishnan, "Continuation Passing Style for Effect Handlers", FSCD 2017: https://homepages.inf.ed.ac.uk/slindley/papers/handlers-cps.pdf (abstract and introduction).
- Hillerström, Lindley, Atkey, "Effect Handlers via Generalised Continuations", JFP 2020 (draft of Feb 2019): https://homepages.inf.ed.ac.uk/slindley/papers/handlers-cps-draft-february2019.pdf (abstract, introduction, generalised continuation definition).
- Hillerström & Lindley, "Shallow Effect Handlers", APLAS 2018: https://homepages.inf.ed.ac.uk/slindley/papers/shallow-extended.pdf (abstract and introduction).
- Lindley & Morris, "Lightweight Functional Session Types", 2017: https://homepages.inf.ed.ac.uk/slindley/papers/fst.pdf (§1.1–§1.3 kinds, §1.5 Links implementation read in full).
- Fowler, Lindley, Morris, Decova, "Exceptional Asynchronous Session Types", POPL 2019: https://homepages.inf.ed.ac.uk/slindley/papers/zap.pdf (§5–§8).
- Tang, Hillerström, Lindley, Morris, "Soundly Handling Linearity", POPL 2024: https://arxiv.org/abs/2307.09383 (abstract, §1 read in full; §3–§5 skimmed).
- Cooper, Lindley, Wadler, Yallop, "Links: Web Programming Without Tiers", FMCO 2006: https://www.cl.cam.ac.uk/~jdy22/papers/links.pdf (§5 typed message passing, §6 issues).
