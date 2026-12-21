# OxCaml (with OCaml 5)

> Jane Street's extended OCaml: an ordinary garbage-collected, type-inferred ML with a second layer of static information beside types, **modes**, that lets the same code stack-allocate, reject data races, track sole ownership and prove a function never touches the GC, all opt-in and inferred.

Made by Jane Street (OxCaml) on top of OCaml (Inria, OCaml Labs/Tarides) · OCaml since 1996, OCaml 5.0 (effects, multicore) December 2022, upstream current 5.5.2 (2026-10-23); OxCaml open source since June 2025, current release `5.4.0-ox9` (November 2026, based on OCaml 5.4) · native x86-64/ARM64 Linux and ARM64 macOS, bytecode, JavaScript and WasmGC via js_of_ocaml/wasm_of_ocaml · Jane Street's production compiler, "a fast-moving set of extensions" with no stability promise; every extension carries a maturity label (Stable / Beta / Alpha).

Snippets are labelled **(real)** (copied or lightly abridged from the cited source) or **(sketch)** (written for this page, not compiled). Features carry **[OCaml 5]** or **[OxCaml · Stable / Beta / Alpha]**, the maturity the compiler itself assigns.

## The pitch in one program

A data-parallel average over a tree, checked race-free by the type system. **(real, abridged: OxCaml parallelism tutorial part 1)**

```ocaml
(* thing.ml: a record with one immutable and one mutable field *)
type t = { price : float; mutable mood : Mood.t }
let price { price; _ } = price
let cheer_up t = t.mood <- Happy

(* thing.mli: the interface states what may cross threads *)
val price : t @ contended -> float @@ portable   (* safe from any domain, even if t is shared *)
val cheer_up : t -> unit                          (* writes: needs exclusive (uncontended) access *)

(* main.ml *)
let average_par (par : Parallel.t) tree =
  let rec total par tree : total:float * count:int =     (* a labelled tuple type *)
    match tree with
    | Tree.Leaf x -> ~total:(Thing.price x), ~count:1
    | Tree.Node (l, r) ->
      let #( (~total:total_l, ~count:count_l),            (* #( ) : an unboxed tuple, no allocation *)
             (~total:total_r, ~count:count_r) ) =
        Parallel.fork_join2 par                           (* run both halves in parallel *)
          (fun par -> total par l)                        (* each task must be [portable] *)
          (fun par -> total par r)
      in
      ( ~total:(total_l +. total_r), ~count:(count_l + count_r) )
  in
  let ~total, ~count = total par tree in
  total /. (count |> Float.of_int)
```

Swap `Thing.price x` for `Thing.cheer_up x` and the program no longer compiles: *"This value is contended but expected to be uncontended."* Drop the `.mli` annotation on `price` and it fails with *"The value Thing.price is nonportable, so cannot be used inside a function that is portable."* Nothing in `average_par` mentions modes; the compiler infers them inside the file and checks them against the interface. Data-race freedom here is a type-checking result for a garbage-collected language with shared mutable records, proved sound for the core calculus in Rocq/Iris (POPL 2025), with no runtime cost.

## What makes it different

### Modes say how a value may be used, beside what it is

A **mode** is a compile-time property of a *use* of a value: may it escape (locality), is it the only reference (uniqueness), may it be used twice (linearity), may it cross threads (portability), may others write it (contention), may it perform effects handled further up (yielding). Defaults equal plain OCaml, so old code compiles unchanged. **(real, stack allocation reference)**

```ocaml
# let f1 (x : int list @ local) = [1; 2; 3]
val f1 : int list @ local -> int list
# let f2 (x : int list @ local) = x
val f2 : int list @ local -> int list @ local
# let f3 (x : int list @ local) = (42 :: x)
                                         ^
Error: This value escapes its region
```

The compiler inferred `f2`'s result mode and rejected `f3`; modes are erased before code generation. [OxCaml · Stable]

### Values can live on a stack, checked by regions

A **region** is a stretch of code (a function body, a loop body) whose `local` allocations are freed together by resetting a pointer. `stack_` forces stack allocation; `exclave_` ends the current region early so a function can return a stack value into its caller's region. **(real, stack allocation reference)**

```ocaml
let make () = exclave_ ref 0                    (* allocated in the caller's region *)

let rec maybe_length p l =
  match l with
  | [] -> Some 0
  | x :: xs ->
      if p x then None
      else match maybe_length p xs with
        | None -> None
        | Some count -> exclave_ Some (count + 1)   (* no heap allocation for the Some *)
```

The compiler refuses any escape (*"This local value escapes its region"*, with the hint *"This argument cannot be local, because this is a tail call"*). [OxCaml · Stable]

### Data races are type errors

Two axes do it: **portable** (a function may run on another domain) and **contended** (another domain may be writing this, so its mutable fields are off limits). Immutable data crosses both for free. **(real, parallelism tutorial 1)**

```ocaml
let beat_the_system par =
  let t = { price = 42.0; mood = Neutral } in
  let #((), ()) =
    Parallel.fork_join2 par
      (fun _par -> cheer_up t)
      (fun _par -> bum_out t)
  in
  ()
(* Error: This value is contended but expected to be uncontended. *)
```

Shared mutable state stays possible through atomics and **capsules** (library-level branded data reachable only through a unique key, a mutex or a password). [OxCaml · Stable]

### Types carry their machine representation

Every type has a **kind** that includes a **layout**: `value` for ordinary boxed or tagged words, `float64`, `bits32`, products `l1 & l2`, SIMD `vec128`. Unboxed types live in registers and inline in other blocks. **(real, unboxed types intro)**

```ocaml
type t = #{ f : float# ; s : string }             (* unboxed record: two registers, no box *)
let inc #{ f ; s } = #{ f = Float_u.add f #1.0 ; s }

let flip #(x, y, ~lbl:z) = #(~lbl:z, y, x)        (* unboxed labelled tuple *)

type mixed = { w : float#; x : string; y : int64_u; z : int }
(* a "mixed block": the compiler stores x, z first (GC-scanned), then w, y raw *)
```

Kinds also record which mode axes a type ignores: `type 'a list : immutable_data with 'a`. A function over `('a : any)` cannot be compiled, so layout polymorphism is the open problem (Alpha). [OxCaml · Stable]

### "This function never touches the GC" is a checked attribute

**(real, `zero_alloc` page)**

```ocaml
let[@zero_alloc] local_pair x y = stack_ (x, y)   (* passes: stack allocation is allowed *)
let[@zero_alloc] pair x y = (x, y)                (* fails *)
```

```
Error: Annotation check for zero_alloc failed on function Test.pair (...)
Error: allocation of 24 bytes
```

The check runs after inlining and unboxing, so it proves the machine code, at the price of depending on optimisation level; indirect calls count as allocating. [OxCaml · Stable]

### Sole ownership and use-once closures

`unique` means "the only reference"; `once` means "may be called at most once". Together they type APIs such as `free`. **(real, uniqueness intro and `typing-unique/unique.ml`)**

```ocaml
val free : t @ unique -> unit
let delay_free : t @ unique -> (unit -> unit) @ once = fun t -> fun () -> free t

let dup (x @ once) = (x, x)
(* Error: This value is used here,
          but it is defined as once and is also being used at: *)
```

Uniqueness is checked today, but the in-place reuse it was designed for (`overwrite_`) type-checks and then fails in the compiler with *"Overwrite not implemented"*. [OxCaml · Stable analysis; overwriting Alpha]

### Typed code that generates and compiles code at run time

A quotation `<[ e ]>` has type `<[t]> expr`; `$e` splices code into code; `Eval.eval` compiles the result in-process with the compiler as a library. **(real, Jane Street blog, 2026-11-06)**

```ocaml
# let rec power_expr n xq =
    if n = 0 then <[1]>
    else <[$xq * $(power_expr (n - 1) xq)]>;;
val power_expr : int -> <[int]> expr -> <[int]> expr @ once = <fun>

# <[ fun x -> $(power_expr 5 <[x]>) ]>;;
- : <[int -> int]> expr =
<[fun x -> Base.( * ) x (Base.( * ) x (Base.( * ) x (Base.( * ) x (Base.( * ) x 1))))]>
```

The type checker rejects ill-typed generated code before it runs; native only. [OxCaml · Beta]

### Effect handlers, with a capability token

OCaml 5 has untyped **effect handlers**: `perform` suspends to the nearest handler, which receives a one-shot **continuation** (the rest of the computation) to resume. OxCaml adds a zero-byte `Handler.t @ local` token proving the code runs inside *some* handler. **(real, OCaml 5.5 manual; OxCaml ox9 notes)**

```ocaml
type _ Effect.t += Xchg : int -> int Effect.t
let comp1 () = Effect.perform (Xchg 0) + Effect.perform (Xchg 1)

let three = try comp1 () with effect (Xchg n), k -> Effect.Deep.continue k (n + 1)   (* 3 *)

(* OxCaml *)
let body (h : Effect.Handler.t @ local) () = Effect.Safe.perform h Ask + 1
```

Effects do not appear in function types, so an unhandled one is a run-time `Effect.Unhandled`; resuming a continuation twice raises `Continuation_already_resumed`. [OCaml 5; OxCaml token API in 5.4.0+ox9]

## OCaml 5 underneath

Everything above sits on standard OCaml, and "all valid OCaml programs are also valid OxCaml programs". The daily texture is Hindley–Milner inference (no annotations needed inside a module), variants, exhaustive matching, and modules as the unit of abstraction. **(sketch)**

```ocaml
type _ expr =                                        (* a GADT: constructors refine the type *)
  | Int : int -> int expr
  | Eq : int expr * int expr -> bool expr
  | If : bool expr * 'a expr * 'a expr -> 'a expr

let rec eval : type a. a expr -> a = function
  | Int n -> n
  | Eq (a, b) -> eval a = eval b
  | If (c, t, e) -> if eval c then eval t else eval e

let verb = function `Get -> "GET" | `Post -> "POST"  (* polymorphic variants: no declaration *)
(* val verb : [< `Get | `Post ] -> string *)

module type STORE = sig type t val get : t -> string -> string option end
module Cached (S : STORE) : STORE = struct ... end    (* a functor: module -> module *)
```

There are no type classes: ad-hoc polymorphism is passing modules, functors (`Comparable.Make`) or ppx-derived functions (`[@@deriving sexp, compare]`).

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| Stack allocation and heap-free hot paths in a GC language | `local` mode + regions + `[@zero_alloc]` | Interfaces spell out modes; tail calls end regions (`[@nontail]`) |
| Race-free parallelism with shared mutable data | `portable` / `contended` + capsules, proved for the calculus | Annotated libraries (`Base`/`Core` made portable); nine mode axes to learn |
| Flat, unboxed data and SIMD | Layouts in kinds | No layout polymorphism yet; deriving and generic compare break on unboxed fields |
| Old OCaml code unchanged | Legacy modes are the defaults, inference within a file | Silent heap fallback unless you write `stack_` |
| Typed run-time code generation | Quotations + compiler as a library | Beta; native only; the compiler ships with the program |
| A mature ML: inference, GADTs, modules, native + JS | OCaml 5 itself | No type classes, untyped effects, exceptions not in types |
| Production use at scale | Jane Street's compiler | No stability promise for extensions; a separate opam switch and patched tools |

## Where it falls short

- In-place reuse of unique values, the headline of the ICFP 2024 paper, is still not compiled ([memory](memory.md#5-aliasing-sharing-and-mutation)).
- Mode and layout polymorphism are Alpha; `ppx_template` duplicates code per mode instead ([modes](modes.md#polymorphism-over-modes-and-kinds)).
- Effects are untyped: `Handler.t` says "some handler", not which effects ([effects](effects.md#typed-effects-research-status)).
- The implementation has a documented soundness hole (exceptions in first-class modules crossing capsules) ([type system](type-system.md#soundness-and-known-holes)).
- `[@zero_alloc]` can pass at `-O3` and fail at `-O1` ([memory](memory.md#17-what-it-costs-the-programmer)).
- Linux (glibc) and macOS ARM only, no Windows, SIMD x86 only ([runtime](runtime.md#targets)).
- No promise of stability or backwards compatibility for extensions ([assessment](assessment.md#status-as-of-2026-12-20)).
- No in-language verification beyond the Alpha `law_?` syntax, which only parses ([verification](verification.md#laws-in-oxcaml)).

## Try reading this

A quote-feed module in the Jane Street style: `Core`, ppx deriving, a `Result` pipeline with binding operators, a heap-free accessor, a parallel sum over an immutable array, and an expect test. **(sketch, not compiled)**

```ocaml
open! Core

module Quote = struct
  type t =
    { symbol : string
    ; bid : float
    ; ask : float
    ; size : int
    }
  [@@deriving sexp_of, compare]                       (* generates sexp_of_t, compare *)

  let spread t = t.ask -. t.bid
  let[@zero_alloc] is_crossed t = Float.( > ) t.bid t.ask
end

type error =
  | Bad_field of { line : int; field : string }
  | Crossed of Quote.t
[@@deriving sexp_of]

let ( let* ) = Result.bind                            (* binding operator for Result *)

let parse_line ~line s : (Quote.t, error) Result.t =
  let num field conv raw =
    match conv raw with
    | v -> Ok v
    | exception _ -> Error (Bad_field { line; field })
  in
  match String.split s ~on:',' with
  | [ symbol; bid; ask; size ] ->
    let* bid = num "bid" Float.of_string bid in
    let* ask = num "ask" Float.of_string ask in
    let* size = num "size" Int.of_string size in
    let q = { Quote.symbol; bid; ask; size } in
    if Quote.is_crossed q then Error (Crossed q) else Ok q
  | _ -> Error (Bad_field { line; field = "row" })

(* Immutable records in an iarray cross [contended]: tasks read them freely. *)
let total_size par (quotes : Quote.t iarray) =
  let open Iarray.O in
  let rec go par lo hi =
    if hi - lo <= 1024 then begin
      let mutable n = 0 in                            (* a mutable local, no ref cell *)
      for i = lo to hi - 1 do n <- n + quotes.:(i).size done;
      n
    end else begin
      let mid = (lo + hi) / 2 in
      let #(a, b) =
        Parallel.fork_join2 par (fun par -> go par lo mid) (fun par -> go par mid hi)
      in
      a + b
    end
  in
  go par 0 (Iarray.length quotes)

let%expect_test "parse" =
  print_s [%sexp (parse_line ~line:1 "AAPL,189.10,189.12,300" : (Quote.t, error) Result.t)];
  [%expect {| (Ok ((symbol AAPL) (bid 189.1) (ask 189.12) (size 300))) |}]
```

## Where to go next

| Page | Answers |
| --- | --- |
| [syntax](syntax.md) | Every construct of OCaml 5 and every OxCaml extension, with maturity labels |
| [assessment](assessment.md) | Status, stability classification, what to take and leave, open questions, sources |
| [modes](modes.md) | All mode axes, implications, modalities, kinds, polymorphism status, real error messages, the comparison with Ship |
| [type-system](type-system.md) | ML core, polymorphic variants and objects, GADTs, modules, kinds and layouts, soundness holes |
| [memory](memory.md) | GC, value representation, regions, uniqueness, closures, concurrency, `[@zero_alloc]`, six Rosetta tasks |
| [effects](effects.md) | OCaml 5 handlers and fibers, `Effect.Safe`, `yielding`, preemption, typed-effects research, Lwt/Async/Eio |
| [metaprogramming](metaprogramming.md) | ppx and deriving, `ppx_template`, typed quotations and `Eval`, reflection |
| [runtime](runtime.md) | Compiler pipeline, Flambda 2, LLVM backend, JS/Wasm targets, FFI, marshalling, performance |
| [verification](verification.md) | Gospel/Ortac/Cameleer, proofs of the mode calculi, `law_?` |
| [tooling](tooling.md) | opam switch, dune flags, extension universes, patched editor tools |
