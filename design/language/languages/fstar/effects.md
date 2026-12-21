# F*: effects

F* tracks effects in types as a **lattice of monadic effect labels**: `Tot`, `GTot`, `Nd`, `Div`, exceptions, state, `Tac`, plus user-defined effects declared from a representation monad. Code is written in direct style; the type checker inserts the monadic binds and the lifts between labels. For ten years the specification of an effect was a **weakest-precondition (WP) transformer** carried in the type, an idea called a **Dijkstra monad**, developed through four papers (2013, 2016, 2017, 2019) and then generalized to **layered indexed effects** (2021). In August 2026 F* removed all of that from the core: effects lost their indices, pre- and postconditions became ordinary binders and refinements, and stateful reasoning moved into libraries, above all Pulse. F* effects are monads, not **algebraic effect handlers**: there is no `perform`/`handle` in the language. Handlers exist only as a free-monad library. Back to [overview](overview.md). The type-level rules (lattice, `Pure`, `Lemma`, `Div`, `Nd`) are on [type-system](type-system.md#4-computation-types); memory and concurrency in Pulse are on [memory](memory.md).

Snippets are **(real)** when copied or lightly abridged from a cited file (paths relative to the F* repository at tag `v2026.12.20` unless stated) or paper, **(sketch)** when written for this page.

---

## 1. The model: labels, lifts and direct style

A **computation type** `M t` says a term may have effect at most `M` and returns a `t`. `let x = e1 in e2` gets the least upper bound of the two labels, and a lower label is lifted silently. The book describes this as dependency tracking in the style of DCC (the Dependency Core Calculus): "a computation `M t` can only depend on `N t` when `lub M N = M`". **(real, `doc/book/PoP-in-FStar/book/part4/part4_background.rst`)**

```
**Typing Rules to Track Dependences**: ... Suppose ``e1 : M t1``, and suppose ``e2 : N t2``
assuming ``x:t1``, then the composition ``let x = e1 in e2`` has type ``L t2``, where
``L = lub M N``---if ``lub M N`` is not defined, then the ``let``-binding is rejected.
```

Arguments are values: `e1 e2` with effectful parts elaborates to "`bind f = e1 in bind x = e2 in f x`", i.e. "left-to-right, call-by-value", and "to pass a computation as an argument to another function, you must encapsulate the computation in a function, e.g. … `(unit -> C) -> C'`" (part4_computation_types_and_tot.rst). For an Effect-TS reader, F* is roughly what `Effect.gen` would be if every `yield*` were implicit and the checker chose the effect type from a fixed lattice. **(sketch)**

```fstar
let read_twice (r:ref int) : St int =   // St is the state label
  let a = !r in                          // a bind, inserted by the checker
  let b = !r in
  a + b                                  // a Tot expression, lifted into St
```

The lattice as of December 2026 is shown below (details on [type-system](type-system.md#the-lattice-in-december-2026)):

```
          GTot                     TAC (metaprograms)
           ↑                         ↑
Tot ──→ NDET (Nd) ──→ Div ──→ STATE (St) ──→ ALL (ML)
                        └──→ EXN (Ex) ──────────┘
```

---

## 2. A short history of how effects were specified

| Year | Design | What a computation type carried |
| --- | --- | --- |
| 2013 | "Verifying Higher-order Programs with the Dijkstra Monad" (PLDI) | A WP for state |
| 2016 | F* redesign (POPL, "Dependent Types and Multi-Monadic Effects") | A lattice `PURE → DIV → STATE → ALL`, `EXN`, `GHOST`; "each effect with a monadic, predicate transformer semantics" |
| 2017 | Dijkstra Monads for Free (POPL, "DM4F") | WP monads derived automatically by a CPS translation of an ordinary monad |
| 2019 | Dijkstra Monads for All (ICFP) | Any monad morphism from a computation monad to a specification monad gives a Dijkstra monad |
| 2021 | Layered indexed effects ("Programming and Proving with Indexed Effects") | Arbitrary indices: Hoare pre/post, graded labels, separation-logic pre/post (Steel) |
| Aug 2026 | Simplified effect system (PR #4378) | **Nothing**: "an effect is just a name"; `requires` → implicit `squash` binder, `ensures` → result refinement |

### The WP era

A **weakest precondition** `wp post` is the weakest condition on the input under which a computation is guaranteed to end in a state satisfying `post`. The 2016 paper put a WP in every computation type (`PURE a wp`) and composed them: "F* uses this to efficiently compute weakest preconditions and discharges the resulting proof obligations using a combination of SMT solving and manual proofs". The book still models the pure WP monad as user code. **(real, `doc/book/code/Pure.fst`)**

```fstar
let pre = prop
let post (a:Type) = a -> prop
let wp (a:Type) = post a -> pre
let return_wp (#a:Type) (x:a) : wp a = fun post -> post x
let bind_wp (#a #b:Type) (wp1:wp a) (wp2:a -> wp b) : wp b
  = fun post -> wp1 (fun x -> wp2 x post)
(* A monotonic WP maps stronger postconditions to stronger preconditions *)
let monotonic (#a:Type) (wp:wp a) =
  forall (p q:post a). (forall x. p x ==> q x) ==> (wp p ==> wp q)
```

The 2016 abstract summarizes what this bought: "Isolated from the effects, the core of F* is a language of pure functions used to write specifications and proof terms—its consistency is maintained by a semantic termination check based on a well-founded order." Dijkstra Monads for Free then derived such WP monads "for free" from an ordinary monad by a CPS translation, giving a "correct-by-construction and efficient way of reasoning about user-defined effects" (arXiv 1608.06499 abstract). Dijkstra Monads for All generalized this to any monad morphism into a "specification monad" (arXiv 1903.01237).

### Layered indexed effects (2021)

The indexed-effects report replaced "Dijkstra monad" with "any indexed monad". The user supplies a representation type and `return`/`bind`/`subcomp`/`if_then_else`, and "programs [are] developed in a direct, applicative syntax while automatically elaborating them into a core language of pure, total functions where the monadic structure is made explicit". It also states that the change "simplified the core language of F*, allowing us to derive basic Dijkstra monad constructions in F* that were previously primitive". Its algebraic-effects example tracks the operations a computation may perform as an index, using a graded monad. **(real, Rastogi et al., "Programming and Proving with Indexed Effects", §4.1–4.2)**

```fstar
let tree (a:Type) (labs:ops) = c:(tree0 a){abides labs c}
let bind a b labs1 labs2 (c : tree a labs1) (f : a → tree b labs2) : tree b (labs1 ∪ labs2) = (∗ elided ∗)
let subcomp a labs1 labs2 (_:squash (labs1 ⊆ labs2)) (f : tree a labs1) : tree a labs2 = f
effect { Alg (a:Type) (labs:ops) with { repr = tree; return; bind; subcomp; if_then_else = cond }}

let geneff (o : op) (i : op_inp o) : Alg (op_out o) [o] = Alg.reflect (Op o i Return)
let add_st x : Alg int [Read; Raise] = let s = get () in if s < 0 then raise (Failure "error") else x+s
```

Steel (2021) was built the same way: it was a layered effect whose indices were separation-logic pre- and postconditions, with frames solved by a tactic ([memory](memory.md#3-who-frees-and-when)).

### The 2026 simplification

PR #4378 ("Simplify effect system and SMT encoding", merged 2026-08-11, +15,501 −42,827 lines) summarizes its own effect: "Effects no longer have any indices. Propositional pre- and postconditions are handled directly by the type-checker. You can still define custom (reifiable/reflectable) effects by providing a representation though. More complicated effects (such as the state effect) now need to be written monadically (or preferably, in Pulse)." The reference document gives the reason. **(real, `doc/ref/simplified_effect_system.md` §1)**

```
Before this change, `PURE`, `GHOST` and `DIV` were the primitive effects, each
indexed by a weakest-precondition transformer; `Tot` and `GTot` were
abbreviations of them; *and* `comp'` had dedicated `Total`/`GTotal`
constructors. One concept had three representations, and roughly 140 hardwired
`lident` comparisons existed to keep them in step.
...
The point of the exercise is that arrow types can no longer be compared without
comparing their specifications, because the specification is part of the type in
the ordinary way: a binder and a refinement. A whole class of bugs — "this code
path forgot to look at the comp's pre/post" — becomes unstateable.
```

The CPS flag that DM4F used is gone ("The only flag it could produce was `CPS`, which went away with Dijkstra Monads for Free", §5). The fstar2 branch that merged into master in April 2026 had already removed "DM4F", "Low* and monotonic heap related modules" and "Reflection/Tactics V1" (PR #4161 description). `ST`, `Exn` and `ML` in `ulib` are now abstract assumed effects with "no heap model". **(real, `ulib/FStar.All.fsti`)**

```fstar
(** Abstract reference type — no heap model *)
new
val ref ([@@@ strictly_positive] a:Type0) : Type0
(** STATE effect: underspecified state *)
assume effect STATE
assume sub_effect Div ~> STATE
effect St (a:Type) = STATE a
val alloc : #a:Type0 -> a -> St (ref a)
assume effect ALL
assume sub_effect EXN ~> ALL
assume sub_effect STATE ~> ALL
effect ML (a:Type) = ALL a
```

So in December 2026 an F* program that needs to *prove* things about state uses Pulse (`stt`, section 6), and `St`/`ML` are for unverified, ML-style code that extracts to OCaml.

---

## 3. User-defined effects: representation, `reify` and `reflect`

A user effect is still declared from a representation monad. **`reflect`** turns a representation value into an effectful computation, and **`reify`** turns a computation back into its representation, which pure code can run and reason about. **(real, `examples/layeredeffects/extraction/ParametricST.fst`)**

```fstar
/// This used to test extraction of an effect indexed by the state type.
/// Effect indices no longer exist, so this is now the same state monad
/// specialized to int state and declared with the new reflectable syntax.
type repr (a:Type) = int -> a & int
let return (a:Type) (x:a) : repr a = fun s -> x, s
let bind (a b:Type) (f:repr a) (g:a -> repr b) : repr b =
  fun s -> let x, s = f s in g x s

reifiable
reflectable
effect { ST with {repr; return; bind} }

let lift_PURE_ST (a:Type) (f:unit -> PURE a) : repr a = fun s -> f (), s
sub_effect Tot ~> ST = lift_PURE_ST

let get () : ST int = ST?.reflect (fun s -> s, s)
let put (v:int) : ST unit = ST?.reflect (fun _ -> (), v)
let incr () : ST unit = let n = get () in put (n+1)          // direct style

let main =
  let _, n = reify (incr ()) 1 in                           // run it as a pure function
  ...
```

| Qualifier | Allows |
| --- | --- |
| `reflectable` | `M?.reflect`: build an `M` computation from its representation (defining primitive actions) |
| `reifiable` | `reify e`: expose the representation (running and proving things about effectful code) |
| `total` | the effect terminates, so recursion is termination-checked and the type lives in the representation's universe |
| (none) | an abstract effect: only the declared actions and lifts |

The Core checker types `reify e` "in `GTot` for a primitive extraction, in `Tot` for a total effect, and in `Div` otherwise" (`doc/ref/core_typechecking.md` §6.1). The only `reflectable` effect in `ulib` is the tactic effect `TAC`, a state-plus-exceptions monad over the proof state (`ulib/FStar.Tactics.Effect.fsti`).

A 2026 soundness fix shows that this machinery carries real risk. A total effect whose representation raises the universe (`repr (a:Type u#a) : Type u#(max a 1) = (t:Type u#0 & a)`) used to be classified in the universe of its result type, "i.e. it embeds `Type u#0` into `Type u#0`" (`tests/micro-benchmarks/SimpleEffects_ReprUniverse.fst`).

---

## 4. Handlers: a library, not a language feature

**Algebraic effects** describe a computation by the operations it may perform; a **handler** gives those operations meaning and receives the rest of the computation (the **continuation**) as a function it may call zero, one or many times. F* has no handler construct. Its algebraic-effects example is "now a plain free monad", a tree of operations interpreted by folding. **(real, `examples/layeredeffects/Alg.fst`)**

```fstar
(*** Algebraic effects, now as a plain free monad. *** )
noeq
type tree0 (a:Type) : Type =
  | Return : a -> tree0 a
  | Op     : op:op -> i:(op_inp op) -> k:(op_out op -> tree0 a) -> tree0 a

type tree (a:Type) (labs : ops) : Type = r:(tree0 a){abides labs r}    // operations used, as an index

let handle_with (#a #b:_) (#labs0 #labs1 : ops)
           (f : unit -> tree a labs0) (v : a -> tree b labs1) (h : handler labs0 b labs1)
   : tree b labs1
  = handle_tree (f ()) v h

let catchE #a #labs (f : unit -> tree a (Raise::labs)) : tree (option a) labs =
  handle_with f some_as_alg (function Raise -> fun _ _ -> return_l None
                                   | _     -> defh)
```

The continuation `k` is an ordinary total function inside an inductive tree, so it may be called any number of times (multi-shot), and termination comes from strict positivity, not from a runtime. The cost is that the user writes `let!` binds and `widen` coercions by hand, and every program runs as a tree interpreter.

Pulse added a richer version in December 2026: "graded, resource-indexed computation trees" (`Pulse.Lib.Effects.Core`) with `Perform` and `Abort` nodes. Each operation carries an ownership protocol, and "a tree is a description of code, not an owned live resumption. Constructing or duplicating it neither executes its actions nor duplicates the ownership needed to run them" (`pulse/lib/pulse/lib/effects/README.md`). **(real, same README)**

| Constructor | Ownership and control |
| --- | --- |
| `Return x` | Entry ownership already satisfies `post x`. |
| `Step action next` | Delay a Pulse action; its result and postcondition establish the next tree's precondition. |
| `Perform op arg next` | Give a returning operation `request arg`, retain a private frame, then resume with `reply arg y ** frame`. |
| `Abort op arg` | Give an aborting operation exactly `request arg`. There is no continuation and no private frame. |

---

## 5. Effect polymorphism

F* cannot abstract over an effect label: there is no `map : (a -> M b) -> list a -> M (list b)` for an arbitrary `M`. The book's workaround, in a code file no chapter includes, turns the label into data and dispatches on it. **(real, `doc/book/code/AdHocEffectPolymorphism.fst`)**

```fstar
type eff_tag = | G | T
let eff (t:eff_tag) (b:Type) =
  match t with
  | T -> unit -> Tot b
  | G -> unit -> GTot b

let (let!) #a #b #t (x:eff t a) (f: a -> eff t b) : eff t b =
  match t with
  | T -> (fun () -> elim_tot (f (elim_tot x)))
  | G -> (fun () -> elim_gtot (f (elim_gtot x)))

let rec map #a #t #b (f: (a -> eff t b)) (l:list a) : eff t (list b) =
  match l with
  | [] -> return []
  | hd::tl -> let! x = f hd in let! tl = map f tl in return (x::tl)
```

Pulse's native exceptions repeat the limitation: "There is no effect polymorphism over raising: a function parameter with a raising type must be written `fn ... raises ...`" (`doc/ref/pulse_exceptions.md`). The Custard PR (#4395) lists "Effect polymorphism (post-#4378)" among things the new whole-program extractor "will eventually allow".

| Need | F*'s answer |
| --- | --- |
| A function generic over pure vs ghost | The tag-and-thunk encoding above |
| Generic over any monad | Type classes over monads (`class monad (m:Type -> Type)`, book part 3) |
| Generic over which operations are used | An index on a free-monad tree (`tree a labs`) |
| Row-polymorphic effects in the Koka/Effect sense (`R` in `Effect<A, E, R>`) | None |

---

## 6. State, exceptions and resources in Pulse

Since stateful verification moved to Pulse, its computation types are where most effect structure now lives. **(real, `pulse/lib/common/Pulse.Lib.Core.fsti`)**

```fstar
//  stt a pre post: ... when run in a state satisfying `pre`
//  always terminates, returning `x:a` such that the final state satisfies `post x`.
[@@extract_as_impure_effect]
val stt ([@@@strictly_positive] a:Type u#a) (pre:slprop) ([@@@strictly_positive] post:a -> slprop) : Type u#(max 4 a)

//  stt_div a pre post: ... may loop forever but if it returns, it returns `x:a` ...
[@@extract_as_impure_effect]
val stt_div ([@@@strictly_positive] a:Type u#a) (pre:slprop) ([@@@strictly_positive] post:a -> slprop) : Type0
```

| Surface | Type | Meaning |
| --- | --- | --- |
| `ghost fn` | `stt_ghost a opens pre post` | Erased, terminating, may only touch ghost state |
| `unobservable fn` | `stt_atomic #Neutral` | No observable step |
| `atomic fn` | `stt_atomic #Observable opens pre post` | At most one physical atomic step; may open invariants in `opens` |
| `fn` | `stt a pre post` | Terminating (split from `stt_div` in July 2026, PR #4358; semantically total since December 2026, PR #4948; checked by `decreases`) |
| `divergent fn` | `stt_div a pre post` | May loop; the only kind storable in the heap (`Type0`) |

`pre` and `post` are separation-logic propositions (`slprop`). "Divergence is infectious": "any computation that sequences a divergent step is itself divergent". Locks, `par` and task pools are `divergent` (CHANGES.md "Pulse"). PulseCore's model makes the split semantic: `stt` is a well-founded "grade-false" action tree with a proved `run_total` theorem, and `stt_div` is "a grade-true action tree, lowered to Type0 by thunking it in Dv" (`pulse/lib/core/PulseCore.InstantiatedSemantics.fst`; PR #4948 "PulseCore: make stt semantically total").

### Exceptions

F* has an `Exn` effect ("BE WARNED, CODE IN THE [EXN] EFFECT IS ONLY CHECKED FOR PARTIAL CORRECTNESS", `ulib/FStar.Pervasives.fsti`) and extracts `raise` to the target's exceptions. Pulse added verified **native exceptions** in December 2026: `raises` clauses with an ownership protocol per payload, and `try … catch`. **(real, `doc/ref/pulse_exceptions.md`)**

```pulse
fn f (arg:t)
  requires p
  returns x:a
  ensures q x
  raises (fun (e:exn_ty) -> r e)
{ body }
```

```fstar
let stt_raises (exn a:Type0) (pre:slprop) (q:a -> slprop) (r:exn -> slprop) =
  stt (outcome exn a) pre (fun v -> exit_post q r v)
```

The design rules, quoted from that document:

- "An exceptional postcondition is an **ownership protocol indexed by the payload**, not merely an exception set."
- "A reachable unhandled raise is a verification failure, not a runtime escape or a silently discarded outcome."
- "This exact-transfer check applies to **all gotos**, including ordinary `return`, `break`, and `continue`. Otherwise an early return inside a `try` could abandon resources."

Status: "Extraction of native exceptions is not yet supported: the checker marks every function that uses them with `FStar.ExtractAs.extraction_error`" (same document; PR #4961, "Pulse effects (3/4): native exception checking (extraction refused)").

### Cleanup: `defer`

`defer` registers cleanup code, which "is checked from its precondition to `emp`" and "cannot raise, return, break, or jump to a destination outside the boundary" (`pulse_exceptions.md`). With exact ownership transfer at every jump, this gives Pulse the guarantees `Effect.acquireRelease` gives at run time, but as a static obligation.

---

## 7. Concurrency, async and cancellation

F* itself has no concurrency. Pulse provides fork-join parallelism, task pools, spin locks, mutexes, condition variables and sequentially consistent atomics, all specified in concurrent separation logic ([memory](memory.md#11-concurrency)). **(real, `pulse/lib/pulse/lib/Pulse.Lib.Par.fsti`)**

```pulse
divergent
fn par (#preL: slprop) #postL #preR #postR
  {| is_send preL, is_send postL, is_send preR, is_send postR |}
  (f:unit -> stt unit preL (fun _ -> postL))
  (g:unit -> stt unit preR (fun _ -> postR))
  requires preL
  requires preR
  ensures postL
  ensures postR
```

The semantics is interleaving. A `Par` node in the action tree runs two threads, and the scheduler is "an infinite input tape of randomness" (PulseCore paper, via the Pulse notes). There is no `async`/`await`, no fibers and no cancellation. The 2026 protocol libraries (`Pulse.Lib.Protocol.*`, TCP and buffered streams, PR #4656) are blocking.

| Effect-TS concept | F* / Pulse |
| --- | --- |
| `Effect<A, E, R>` | `stt a pre post` (`E` via `raises`; no `R`) |
| Layers / services | Type classes or record arguments; no environment effect |
| Fibers, `Effect.fork`, interruption | `par`, task pools; no interruption |
| `Scope`, `acquireRelease` | `defer` + exact ownership at exits (static) |
| Typed errors | Pulse `raises` with an ownership protocol (verification only) |
| Retries, schedules | None |

---

## 8. Monads versus handlers

| | F* (monadic effects) | Algebraic effects and handlers (Koka, Effect-TS's runtime, OCaml 5) |
| --- | --- | --- |
| Meaning of an operation | Fixed by the effect's `repr` and actions | Chosen by the nearest enclosing handler |
| Specifying behaviour | A spec per action, composed by the checker (WPs before 2026; refinements and `slprop`s now) | Usually untyped; research systems add specs per handler |
| Reasoning | `reify` gives a pure function the prover can unfold | Needs a semantics of handlers, continuations and their capture |
| Combining effects | A fixed lattice plus lifts written by the user | Rows of effects, handled in any order |
| Polymorphism over effects | None (section 5) | Row polymorphism (Koka) |
| Continuations | Only inside a free-monad library (section 4) | Native, one-shot (OCaml 5) or multi-shot (Koka) |
| Extraction | Monad inlined or mapped to target effects; no runtime support needed | Needs stack switching, CPS or a fiber runtime |
| Swapping implementations (Layers) | Pass a record or type-class instance | Provide a different handler |

The monadic choice suits verification. Each action has one meaning, a WP or Hoare spec composes by `bind`, and extraction needs no continuation runtime: `St` maps to OCaml references and `stt` to C. Its cost is everything handlers are good at: swapping an interpretation (a test handler versus production), effect rows inferred from code, and generic code over effects. F*'s answer to "interpret this abstract operation differently" is the free-monad tree, which costs an interpreter at run time.

---

## 9. Options this suggests

| Option | Gain | Cost |
| --- | --- | --- |
| Effects as a label lattice with checker-inserted binds and lifts | Direct-style code; termination, ghostness and divergence are separate axes | Fixed lattice; no effect polymorphism without encodings |
| Specs as ordinary types (binder + refinement), not WP indices | One representation; F*'s maintainers reported fixing a pre-existing unsoundness and deleting "190/222 rlimit settings" | Compositional WP reasoning must be rebuilt in libraries |
| Monadic user effects with `reify`/`reflect` | Effectful code reasoned about as pure functions; simple extraction | Handlers only as a library; interpretation fixed per effect |
| Handlers as a verified free-monad library (`tree a labs`) | Operation sets tracked as an index; multi-shot for free | Interpretive overhead; manual `let!`/`widen` |
| Separation-logic computation types (`stt pre post`) for state | Frame inference, exact ownership, concurrency | A second checker and language (Pulse) |
| Exceptions with per-payload ownership protocols | Error paths cannot leak resources | Extraction still refused (Dec 2026); no effect polymorphism over raising |
| Terminating vs divergent split in the computation type | Totality where it matters; divergence is infectious and visible | Spin locks, servers and `par` are all `divergent` |

---

## Sources

- F* repository, tag `v2026.12.20` (https://github.com/FStarLang/FStar):
  - `ulib/Prims.fst`, `ulib/FStar.Pervasives.fsti`, `ulib/FStar.All.fsti`, `ulib/FStar.Tactics.Effect.fsti` (current effect declarations)
  - `doc/ref/simplified_effect_system.md` (the 2026 change, read in full by a reading agent, sections quoted)
  - `doc/ref/core_typechecking.md` §6.1 (`reify`/`reflect` typing)
  - `doc/ref/pulse_exceptions.md` (native exceptions, `defer`, exact ownership)
  - `examples/layeredeffects/Alg.fst`, `examples/layeredeffects/extraction/ParametricST.fst`, `tests/micro-benchmarks/SimpleEffects_ReprUniverse.fst`
  - `pulse/lib/common/Pulse.Lib.Core.fsti`, `pulse/lib/core/PulseCore.InstantiatedSemantics.fst`, `pulse/lib/pulse/lib/Pulse.Lib.Par.fsti`, `pulse/lib/pulse/lib/effects/README.md`
  - `CHANGES.md` (Pulse, Effects, `Nd`)
- *Proof-Oriented Programming in F\**, part 4 (`part4_background.rst`, `part4_computation_types_and_tot.rst`, `part4_pure.rst`, `part4_div.rst`) and `doc/book/code/Pure.fst`, `AdHocEffectPolymorphism.fst`: https://fstar-lang.org/tutorial/
- GitHub PRs (descriptions read): #4378 (simplified effect system), #4161 (fstar2 merge: DM4F, Low* removal), #4395 (Custard), #4948 (PulseCore `stt` total), #4959/#4961 (Pulse effects)
- Swamy et al., *Dependent Types and Multi-Monadic Effects in F\**, POPL 2016: https://fstar-lang.org/papers/mumon/paper.pdf (abstract and §1 read)
- Ahman et al., *Dijkstra Monads for Free*, POPL 2017: https://arxiv.org/abs/1608.06499 (abstract)
- Maillard et al., *Dijkstra Monads for All*, ICFP 2019: https://arxiv.org/abs/1903.01237 (abstract)
- Rastogi, Martínez, Fromherz, Ramananandro, Swamy, *Programming and Proving with Indexed Effects* (tech report): https://fstar-lang.org/papers/indexedeffects/indexedeffects.pdf (abstract, §1, §4 read)
- Ebner et al., *PulseCore*, PLDI 2025: https://fstar-lang.org/papers/pulsecore-indirection-2025.pdf (via the Pulse reading notes)
