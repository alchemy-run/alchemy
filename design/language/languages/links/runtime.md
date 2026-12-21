# Links: runtime

Links is implemented in OCaml as one executable (`linx`) that parses, desugars, type-checks and lowers a program to an A-normal-form IR, then uses that IR three ways: an interpreter runs server code, a compiler emits continuation-passing-style JavaScript for the browser, and a query compiler turns comprehensions into SQL at run time. A WebAssembly backend targeting the WasmFX stack-switching proposal was written on a branch in 2025 and is unmerged. There is no native-code compiler for Links programs: "native" means the OCaml interpreter itself. Strict, call-by-value, left-to-right evaluation; co-operative processes on both tiers; values cross tiers as JSON or OCaml `Marshal` output. Back to [overview](overview.md).

Version read: Links `master` at `7100e28` (2025-06-20); `eio` branch (last commit 2026-12-13); `wasm` branch described by its author's report (last commit 2025-08-21). Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not compiled.

---

## 1. Pipeline

**(sketch, from `core/` file names, the wiki page "Links Desugaring Pipeline" and Chevalier 2025 §2.1)**

```
source ─lexer.mll/parser.mly→ Sugartypes AST
  ─desugar (pre-typing): alien blocks, modules, handlers, l: attributes, datatypes, …
  ─TypeSugar.Check (HM + rows + kinds + linearity + effects)
  ─desugar (post-typing, type-preserving since 0.9): CP sugar, inner functions, session exceptions,
     processes, databases, comprehensions (Fors), regexes, formlets, pages
  ─sugartoir → IR (A-normal form, "mostly follows the CoreLinks terms"), closure conversion, IrCheck
  ├─ evalir.ml       interpreter (server, REPL)
  ├─ irtojs.ml       CPS JavaScript (client)
  ├─ query/*.ml      SQL, at run time
  └─ wasm branch     WasmIR → WasmFX (2025, unmerged)
```

The wiki documents each desugaring pass with its "invariants before" and "invariants after"; for example after the processes pass "`Spawn` phrasenodes are replaced with calls to builtin" functions, and after the comprehension pass "`Iteration` phrasenode and all `iterpatt`" are gone (wiki "Links Desugaring Pipeline"). 0.9 made the passes after type checking type-preserving and added a re-checking mode (`tests/recheck_frontend_transformations.tests`, `tests/typed_ir`).

The IR distinguishes pure from effectful application. **(real, Chevalier 2025, §2.2)**

> addition and subtraction, being operations that cannot fail or raise an effect, are considered values (pure function application); while the call to g is not (impure function application).

## 2. Targets

| Target | Status | Notes |
| --- | --- | --- |
| OCaml interpreter (server, REPL, scripts) | Main path | `core/evalir.ml`; OCaml 5.1.1+ on `master`, 5.3.0+ on `eio` |
| JavaScript (browser) | Main path | CPS, whole program plus prelude; `--compile`/`-c` writes the JS, "may not be directly runnable without linking the runtime system first" (CHANGES.md 0.9.6) |
| SQL (PostgreSQL, MySQL 8, SQLite 3) | Main path | Separate opam packages `links-postgresql`, `links-mysql`, `links-sqlite3` |
| SPARQL | Library functions since 0.9.8 | Not a compile target; the `eio` branch moved its HTTP client to Eio |
| WebAssembly (WasmFX) | Branch `wasm`, 2025 internship | Subset: core, effects, actors; no HTML/database primitives; multishot "by an other M1 student" |
| Native code for Links programs | None | |
| OCaml backend for handlers | 2016 ML Workshop paper "Compiling Links Effect Handlers to the OCaml Backend" | Listed on the project site; no trace on `master` (not checked further) |

The project site's description, "generates JavaScript for the browser, bytecode for the server and SQL for the database", does not match the source: server code is IR walked by an interpreter.

## 3. The server interpreter: a CEK machine with generalised continuations

The interpreter is an abstract machine over the IR: Control (current expression), Environment, Kontinuation. Liberating Effects (2016) introduced "a novel generalisation of the CEK machine" for handlers, and the JFP paper names the data structure: a **generalised continuation** is a stack of pairs (pure continuation, handler), so performing an operation walks the stack to the nearest handler for it, and forwarding is just continuing the walk. Server-side continuations are values the language can capture, serialise and resume ([tiers §4.1](tiers.md#41-what-a-serialised-continuation-contains)).

Concurrency on the server: on `master`, processes are Lwt threads; the `eio` branch moves to Eio on OCaml 5 with OCaml effects for suspension, keeping one OCaml domain. **(real, `HANDOVER.md` on `eio`, "Decisions to preserve")**

> Keep one OCaml domain, the shared 100-step budget, and Links' explicit continuations and resumptions. OCaml effects handle runtime suspension.

The scheduler checks for preemption every 100 evaluation steps; the `eio` work found that a long loop inside pure builtins could starve other requests and changed it to "yield[] at the first non-atomic checkpoint after the budget expires" (`HANDOVER.md`, Step 5).

Evaluation order is left to right for arguments, with two documented oddities. **(real, `HANDOVER.md`, Step 3b)**

> Record extension evaluates the base first, then new fields in descending label order. XML evaluates children right to left, then attributes in ascending name order.

Deep recursion: with `OCAMLRUNPARAM=l=65536`, "both recursion checks returned `42 : Int` at one million tail calls and 100,000 handler resumptions" (`HANDOVER.md`, Step 5). **(real, `HANDOVER.md`, Step 3b)**

```sh
./links -e 'fun loop(n) { if (n == 0) 42 else loop(n-1) } loop(1000000)'
./links --enable-handlers -e 'fun loop(n) { if (n == 0) 42 else { do Tick(); loop(n-1) } } handle(loop(100000)) { case <Tick => k> -> k(()) case x -> x }'
```

## 4. The JavaScript backend

Client code is compiled to CPS JavaScript. With handlers disabled the continuation is a plain function (`Default_Continuation`); with handlers enabled it is a higher-order structure implementing generalised continuations (`Higher_Order_Continuation`), and shallow handlers are rejected. **(real, `core/irtojs.ml`)**

```ocaml
module Continuation =
  (val
      (match Settings.get backend with
      | Some "cps" when Settings.get Basicsettings.Handlers.enabled ->
         (module Higher_Order_Continuation : CONTINUATION)
      | Some "cps" ->
         (module Default_Continuation : CONTINUATION)
      | _ -> raise (Errors.runtime_error "Unrecognised JS backend.")) : CONTINUATION)
...
| Ir.Shallow -> raise (Errors.runtime_error "CPS compilation of shallow handlers is currently not supported")
```

Every application goes through a yield that may reschedule via `setTimeout` or throw to a trampoline ([tiers §9](tiers.md#9-concurrency-in-the-browser)). Fowler et al. (2019 §5.2): "While modern browsers are beginning to integrate tail-recursion, and we have updated the Links library to support it, adoption is not yet widespread. Thus, we periodically discard the call stack using a trampoline." Client closures carry an explicit environment field "that can be directly inspected" (to cancel channels), and "Links does not closure-convert continuations on the client" (§5.4).

Arithmetic maps to JavaScript operators; integer division is floored. **(real, `core/irtojs.ml`, lines 409–431, abridged)**

```ocaml
[ "+",   Some "+"  ;
  "+.",  Some "+"  ;
  "/",   None      ;
  "/.",  Some "/"  ; ...
| "/", [l; r] -> Aux.call Runtime.Math.floor [Binop (l, "/", r)]
```

The whole prelude is linked into every client: in Chevalier's measurements each JavaScript output was about 6,800 lines and 285 KiB, against 1–2 KiB of Wasm for the same programs, because "the Javascript backend includes the entirety of the prelude (which contains more than 300 functions), while the Wasm backend does dead code elimination from the prelude" (Chevalier 2025 §4).

### Foreign JavaScript

An `alien` block declares JavaScript functions and their Links types; direct-style JS must be wrapped for the CPS calling convention. **(real, wiki "JavaScript FFI")**

```javascript
function _setTitle(s) { document.title = s; }
var setTitle = LINKS.kify(_setTitle);
```

```links
module Test {
  alien javascript "/js/test.js" {
    setTitle : (String) ~%~> ();
  }
}
```

The declared type is trusted. An alien call evaluated on the server fails with "Cannot make alien call on the server" (`tests/alien.tests`). There is no C FFI; server primitives are OCaml functions registered in `core/lib.ml`.

## 5. The WebAssembly backend (branch)

A 2025 M1 internship added a backend from the Links IR through an intermediate "WasmIR" to WasmFX (typed continuations plus the GC proposal), run on the Wizard engine. **(real, Chevalier 2025, §4, seconds)**

| Program | Interpreted | Compiled to JavaScript | Compiled to WasmFX | Forced actor support |
| --- | --- | --- | --- | --- |
| Variation on sieve | 24.14 | 52.630 | 2.3369 | — |
| True sieve | 148.94 | 319.985 | 3.951 | 4.2496 |
| Digits of pi | 4.093 | 7.657 | 0.0884 | 0.1005 |

The author's summary: "My work can therefore execute Links programs about ten times faster than the interpreter, and about twenty times faster than the Javascript backend". (The table's ratios are larger, about 10–45× over the interpreter; the report does not reconcile the two.) Three small programs, one engine, one machine; trust accordingly. What is missing before it could replace either backend: "mostly HTML- and databases-related functions … and a support for multishot handlers" (§5). The branch's last commit is 2025-08-21; it is not on `master`.

## 6. Serialisation of values and closures

| Channel | Format | Code |
| --- | --- | --- |
| Server continuation to client and back | OCaml `Marshal`, base64 | `Serialisation.MarshalSerialiser` |
| Values server ↔ client | JSON with `_tag` fields; closures as `{func, location, environment}` | `json.ml`, `UnsafeJsonSerialiser` |
| WebSocket messages | JSON protocol (access points, session messages, cancellations) | `websocketMessages.ml` |
| Database values | SQL rows, decoded by the row type | `query/*`, drivers |

A closure is a code identifier (the IR variable of its function) plus its captured environment; the code is never shipped at run time because both tiers were compiled from the same program. Details, and why that breaks under redeploys and hostile clients, are in [tiers §4](tiers.md#4-a-call-from-server-to-client-resumption-passing).

## 7. Evaluation strategy

Strict, call-by-value. Lists are strict. There is no laziness construct. A comprehension is `concatMap` (Cooper et al. 2006 §2.1) unless it is a query.

## 8. Memory

Memory is the host's: OCaml's garbage collector on the server, the JavaScript engine's on the client, the WasmFX GC proposal on the `wasm` branch. Session endpoints are the only linearly tracked resource, and `End` became linear to fix leaks of channel buffers. See [memory](memory.md).

## 9. Performance evidence

| Claim | Source | How far to trust |
| --- | --- | --- |
| CPS JavaScript "within an order of magnitude of equivalent hand-written JavaScript" | Cooper et al. 2006 §3.1 | 2006 browsers, unspecified programs |
| GtoPdb: Links page build median 465 ms vs Java 86 ms (object page); disease list 2 queries vs 8,995; ligand list 2 vs 30,479 | Fowler et al. 2020 §4.2 | One real application, 150 ids × 20 requests, one laptop; the Links version also loaded more tabs per page |
| Eio vs Lwt: 300,000 tail calls 347 → 239 ms; 50,000 mailbox round trips 261 → 220 ms; startup +3–4% | `eio` branch `doc/lwt-eio-benchmarks.md` | Six rounds, one CPU, unreleased branch |
| Mailbox: about 225k round trips per CPU second with receiver priority | `HANDOVER.md`, Step 5 | Local check, different compiler from the paired comparison |
| Session length: "Tripling the length of a session cost roughly 11–12 times as much CPU on both builds" | `HANDOVER.md`, pre-Step 5 | Flagged by the authors as an unexplained scaling problem |
| WasmFX 10–45× faster than the interpreter on three programs | Chevalier 2025 §4 | Toy programs, research engine |

## 10. Options this suggests

| Option | Evidence | Cost |
| --- | --- | --- |
| One IR, several consumers (interpreter, JS, SQL, Wasm) | Each backend reuses the typed ANF IR | Feature skew: shallow handlers server-only, HTML/DB missing on Wasm |
| CPS JavaScript with yields and trampolines for concurrency and handlers | Works in any browser | About 2× slower than the interpreter on Chevalier's programs; whole-prelude bundles |
| WasmFX for effect handlers in the browser | 10× or more over CPS JS in one study | Proposal-stage feature; multishot needs extra work |
| Interpreter on the server | Same semantics as REPL; continuations are data | Page build 5× slower than Java in the case study |
| Explicit, documented evaluation order (including the odd ones) | Found by writing tests during the Eio port | Order becomes part of the semantics a backend must copy |

## Sources

- Source (`master` at `7100e28`): `core/irtojs.ml` (backends, operators, shallow refusal), `core/evalir.ml`, `core/lib.ml` (primitives), `core/serialisation.ml`, `core/json.ml`, `core/websocketMessages.ml`, `core/query/`, `dune-project`, `links.opam`, `CHANGES.md`.
- `eio` branch: `HANDOVER.md` (read in full), `doc/lwt-eio-benchmarks.md` (read in full), `doc/lwt-to-eio.md` (skimmed), `CHANGES.md`.
- Wiki: "Links Desugaring Pipeline" (pass list and invariants), "JavaScript FFI", "WebAssembly Target Strategy" (an older planning page listing LLVM, Binaryen, AssemblyScript and Jankyscripten as options).
- Chevalier, "A WebAssembly backend for Links", CS M1 internship report 2024–2025: https://links-lang.org/papers/interns/chevalier.pdf (read in full).
- Hillerström & Lindley, "Liberating Effects with Rows and Handlers", TyDe 2016 (abstract, §1).
- Hillerström, Lindley, Atkey, "Effect Handlers via Generalised Continuations", JFP 2020 draft (abstract, introduction).
- Fowler, Lindley, Morris, Decova, POPL 2019 (§5.2, §5.4).
- Fowler, Harding, Sharman, Cheney, "Cross-tier web programming for curated databases", 2020: https://arxiv.org/abs/2003.03845 (§4).
- Cooper, Lindley, Wadler, Yallop, FMCO 2006 (§3.1).
- Project site https://links-lang.org/ (target description, intern list).
